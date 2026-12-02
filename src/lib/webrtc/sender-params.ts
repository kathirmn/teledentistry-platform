/**
 * RTCRtpSender tuning per bandwidth tier (report 5.1 #3). Uses sender.setParameters() instead of
 * track.applyConstraints()/track.enabled so USB UVC hardware is never reset.
 */
import type { LowBandwidthTier, VideoFeedType } from '@/lib/webrtc-types';

export interface EncodingProfile {
  active: boolean;
  maxBitrate?: number;
  maxFramerate?: number;
  scaleResolutionDownBy?: number;
}

type FeedProfiles = Record<LowBandwidthTier, EncodingProfile>;

export const ENCODING_PROFILES: Record<VideoFeedType, FeedProfiles> = {
  intraoral: {
    optimal: { active: true, maxBitrate: 2_500_000, maxFramerate: 24, scaleResolutionDownBy: 1 },
    moderate: { active: true, maxBitrate: 1_000_000, maxFramerate: 15, scaleResolutionDownBy: 1 },
    critical: { active: true, maxBitrate: 450_000, maxFramerate: 8, scaleResolutionDownBy: 1 },
  },
  webcam: {
    optimal: { active: true, maxBitrate: 900_000, maxFramerate: 24, scaleResolutionDownBy: 1 },
    moderate: { active: true, maxBitrate: 300_000, maxFramerate: 15, scaleResolutionDownBy: 2 },
    critical: { active: false },
  },
  'senior-cam': {
    optimal: { active: true, maxBitrate: 900_000, maxFramerate: 24, scaleResolutionDownBy: 1 },
    moderate: { active: true, maxBitrate: 300_000, maxFramerate: 15, scaleResolutionDownBy: 2 },
    critical: { active: false },
  },
  mobile: {
    optimal: { active: true, maxBitrate: 1_500_000, maxFramerate: 24, scaleResolutionDownBy: 1 },
    moderate: { active: true, maxBitrate: 600_000, maxFramerate: 15, scaleResolutionDownBy: 1.5 },
    critical: { active: false },
  },
};

export function getEncodingProfile(feed: VideoFeedType, tier: LowBandwidthTier): EncodingProfile {
  return ENCODING_PROFILES[feed][tier];
}

// ---------------------------------------------------------------------------
// CPU-adaptive quality. step 0 = none, 1 = webcam/mobile/senior stepped down, 2 = + intraoral framerate.
// The effective profile is the per-field minimum of the bandwidth tier and the CPU step (they compose, never fight).
// ---------------------------------------------------------------------------
export type CpuStep = 0 | 1 | 2;
export const CPU_STEP_MAX: CpuStep = 2;
export const CPU_SAMPLES_TO_STEP_DOWN = 3;
export const CPU_RECOVERY_MS = 10_000;
const CPU_FRAMERATE = 15;
const CPU_SCALE_DOWN = 2;

/** Bandwidth-tier profile further reduced by the CPU step. Intraoral resolution is never reduced by the CPU step. */
export function composeProfile(feed: VideoFeedType, tier: LowBandwidthTier, cpuStep: CpuStep = 0): EncodingProfile {
  const base = getEncodingProfile(feed, tier);
  if (!base.active || cpuStep === 0) return base;
  const out: EncodingProfile = { ...base };
  if (feed === 'intraoral') {
    if (cpuStep >= 2) out.maxFramerate = Math.min(base.maxFramerate ?? CPU_FRAMERATE, CPU_FRAMERATE);
  } else {
    out.maxFramerate = Math.min(base.maxFramerate ?? CPU_FRAMERATE, CPU_FRAMERATE);
    out.scaleResolutionDownBy = Math.max(base.scaleResolutionDownBy ?? 1, CPU_SCALE_DOWN);
  }
  return out;
}

export interface CpuState {
  step: CpuStep;
  /** consecutive samples reporting 'cpu' */
  cpuSamples: number;
  /** timestamp of the first sample of the current uninterrupted 'none' streak */
  noneSince: number | null;
}
export const INITIAL_CPU_STATE: CpuState = { step: 0, cpuSamples: 0, noneSince: null };

/**
 * Feeds one stats sample into the CPU state machine.
 * - 3 consecutive 'cpu' samples: one step down (counter restarts, so the next step needs 3 more).
 * - 'none' for >= 10 s: recover one step (timer restarts for the next one).
 * - anything else ('bandwidth', 'other') resets both streaks without changing the step.
 */
export function nextCpuState(state: CpuState, reason: 'cpu' | 'none' | 'other', nowMs: number): CpuState {
  if (reason === 'cpu') {
    const cpuSamples = state.cpuSamples + 1;
    if (cpuSamples >= CPU_SAMPLES_TO_STEP_DOWN && state.step < CPU_STEP_MAX) {
      return { step: (state.step + 1) as CpuStep, cpuSamples: 0, noneSince: null };
    }
    return { step: state.step, cpuSamples: Math.min(cpuSamples, CPU_SAMPLES_TO_STEP_DOWN), noneSince: null };
  }
  if (reason === 'none') {
    const noneSince = state.noneSince ?? nowMs;
    if (state.step > 0 && nowMs - noneSince >= CPU_RECOVERY_MS) {
      return { step: (state.step - 1) as CpuStep, cpuSamples: 0, noneSince: nowMs };
    }
    return { step: state.step, cpuSamples: 0, noneSince };
  }
  return { step: state.step, cpuSamples: 0, noneSince: null };
}

// ---------------------------------------------------------------------------
// Temporal scalability + audio bitrate
// ---------------------------------------------------------------------------
export const TEMPORAL_SCALABILITY_MODE = 'L1T3';

/** True when the (negotiated) codec advertises the scalability mode. mimeType compare is case-insensitive. */
export function codecSupportsScalability(
  codecs: ReadonlyArray<{ mimeType: string; scalabilityModes?: readonly string[] }> | undefined,
  mimeType: string | undefined,
  mode: string = TEMPORAL_SCALABILITY_MODE
): boolean {
  if (!codecs || !mimeType) return false;
  const m = mimeType.toLowerCase();
  return codecs.some((c) => c.mimeType.toLowerCase() === m && !!c.scalabilityModes?.includes(mode));
}

const NON_MEDIA_CODECS = /(rtx|red|ulpfec|flexfec)/i;
/** First real media codec of a sender's negotiated codec list (skips rtx/red/fec). */
export function negotiatedVideoMime(codecs: ReadonlyArray<{ mimeType: string }> | undefined): string | undefined {
  return codecs?.find((c) => !NON_MEDIA_CODECS.test(c.mimeType))?.mimeType;
}

/** Opus target bitrate per tier: voice clarity when healthy, leaner when the link is critical (FEC+DTX stay on). */
export function audioMaxBitrateForTier(tier: LowBandwidthTier): number {
  return tier === 'critical' ? 24_000 : 40_000;
}

/** Feeds whose RTP emission is halted (encodings[].active=false) at a tier. */
export function isFeedPausedAtTier(feed: VideoFeedType, tier: LowBandwidthTier): boolean {
  return !getEncodingProfile(feed, tier).active;
}

export function emptyPausedFeeds(): Record<VideoFeedType, boolean> {
  return { intraoral: false, webcam: false, 'senior-cam': false, mobile: false };
}

export function pausedFeedsForTier(tier: LowBandwidthTier): Record<VideoFeedType, boolean> {
  return {
    intraoral: isFeedPausedAtTier('intraoral', tier),
    webcam: isFeedPausedAtTier('webcam', tier),
    'senior-cam': isFeedPausedAtTier('senior-cam', tier),
    mobile: isFeedPausedAtTier('mobile', tier),
  };
}

const TIER_RANK: Record<LowBandwidthTier, number> = { optimal: 0, moderate: 1, critical: 2 };
export const tierRank = (t: LowBandwidthTier) => TIER_RANK[t];
export const worseTier = (a: LowBandwidthTier, b: LowBandwidthTier): LowBandwidthTier =>
  TIER_RANK[a] >= TIER_RANK[b] ? a : b;

/** contentHint: 'detail' keeps fine clinical detail sharp; 'motion' favours smoothness for faces. */
export function setContentHintForFeed(track: MediaStreamTrack | null | undefined, feed: VideoFeedType): void {
  if (!track || track.kind !== 'video') return;
  try {
    (track as MediaStreamTrack & { contentHint: string }).contentHint = feed === 'intraoral' ? 'detail' : 'motion';
  } catch {
    /* unsupported browser */
  }
}

type SenderWithDegradation = RTCRtpSendParameters & { degradationPreference?: string };
type EncodingWithScalability = RTCRtpEncodingParameters & { scalabilityMode?: string };

const lastApplied = new WeakMap<RTCRtpSender, string>();
const scalabilityRejected = new WeakSet<RTCRtpSender>();

function wantsTemporalLayers(sender: RTCRtpSender, params: RTCRtpSendParameters): boolean {
  try {
    if (scalabilityRejected.has(sender) || typeof RTCRtpSender === 'undefined' || typeof RTCRtpSender.getCapabilities !== 'function') return false;
    const caps = RTCRtpSender.getCapabilities('video')?.codecs as Array<{ mimeType: string; scalabilityModes?: string[] }> | undefined;
    return codecSupportsScalability(caps, negotiatedVideoMime(params.codecs));
  } catch {
    return false;
  }
}

/**
 * Applies the effective profile (bandwidth tier composed with the CPU step) to every encoding of a video sender.
 * Resolves true when parameters were (re)applied, false when skipped/unsupported.
 */
export async function applyTierToSender(
  sender: RTCRtpSender | null | undefined,
  feed: VideoFeedType,
  tier: LowBandwidthTier,
  options: { force?: boolean; cpuStep?: CpuStep } = {}
): Promise<boolean> {
  if (!sender || sender.track?.kind === 'audio') return false;
  const cpuStep = options.cpuStep ?? 0;
  const key = `${feed}:${tier}:${cpuStep}`;
  if (!options.force && lastApplied.get(sender) === key) return false;
  try {
    const params = sender.getParameters() as SenderWithDegradation;
    if (!params.encodings || params.encodings.length === 0) {
      // Not negotiated yet: retried by the caller after negotiation
      return false;
    }
    const profile = composeProfile(feed, tier, cpuStep);
    const tryScalability = profile.active && wantsTemporalLayers(sender, params);
    params.encodings.forEach((enc) => {
      enc.active = profile.active;
      if (!profile.active) return;
      if (profile.maxBitrate !== undefined) enc.maxBitrate = profile.maxBitrate;
      if (profile.maxFramerate !== undefined) enc.maxFramerate = profile.maxFramerate;
      if (profile.scaleResolutionDownBy !== undefined) enc.scaleResolutionDownBy = profile.scaleResolutionDownBy;
      if (tryScalability && !(enc as EncodingWithScalability).scalabilityMode) (enc as EncodingWithScalability).scalabilityMode = TEMPORAL_SCALABILITY_MODE;
    });
    if (feed === 'intraoral') params.degradationPreference = 'maintain-resolution';
    try {
      await sender.setParameters(params);
    } catch (err) {
      if (!tryScalability || (err instanceof DOMException && err.name === 'InvalidStateError')) throw err;
      // scalabilityMode may not be changeable after negotiation in this browser: retry without it
      scalabilityRejected.add(sender);
      const fresh = sender.getParameters() as SenderWithDegradation;
      fresh.encodings?.forEach((enc) => {
        enc.active = profile.active;
        if (profile.maxBitrate !== undefined) enc.maxBitrate = profile.maxBitrate;
        if (profile.maxFramerate !== undefined) enc.maxFramerate = profile.maxFramerate;
        if (profile.scaleResolutionDownBy !== undefined) enc.scaleResolutionDownBy = profile.scaleResolutionDownBy;
      });
      if (feed === 'intraoral') fresh.degradationPreference = 'maintain-resolution';
      await sender.setParameters(fresh);
    }
    lastApplied.set(sender, key);
    return true;
  } catch (err) {
    // InvalidStateError = the sender's media channel is not up yet (pre-negotiation); the caller retries later.
    if (err instanceof DOMException && err.name === 'InvalidStateError') return false;
    console.warn(`[SenderParams] setParameters(${feed}/${tier}) failed:`, err);
    return false;
  }
}

const lastAudioApplied = new WeakMap<RTCRtpSender, number>();

/** Caps the Opus encoder bitrate for the tier (24 kbps critical, 40 kbps otherwise). */
export async function applyAudioTierToSender(sender: RTCRtpSender | null | undefined, tier: LowBandwidthTier, force = false): Promise<boolean> {
  if (!sender || sender.track?.kind === 'video') return false;
  const target = audioMaxBitrateForTier(tier);
  if (!force && lastAudioApplied.get(sender) === target) return false;
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) return false;
    params.encodings.forEach((enc) => {
      enc.maxBitrate = target;
    });
    await sender.setParameters(params);
    lastAudioApplied.set(sender, target);
    return true;
  } catch {
    return false;
  }
}
