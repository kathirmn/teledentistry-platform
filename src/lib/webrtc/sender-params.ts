/**
 * RTCRtpSender tuning per 5-stage clinical network profile.
 * Uses sender.setParameters() instead of track.applyConstraints()/track.enabled so USB UVC hardware is never reset.
 */
import type { CoreFeedType, LowBandwidthTier, NetworkStage, VideoFeedType } from '@/lib/webrtc-types';

export interface EncodingProfile {
  active: boolean;
  maxBitrate?: number;
  maxFramerate?: number;
  scaleResolutionDownBy?: number;
}

export const NETWORK_STAGES: readonly NetworkStage[] = ['lan-ultra', 'optimal', 'balanced', 'shed-1', 'shed-2', 'survival'];

const STAGE_RANK: Record<NetworkStage, number> = {
  'lan-ultra': -1,
  optimal: 0,
  balanced: 1,
  'shed-1': 2,
  'shed-2': 3,
  survival: 4,
};

export const stageRank = (s: NetworkStage): number => STAGE_RANK[s];

export const worseStage = (a: NetworkStage, b: NetworkStage): NetworkStage => (STAGE_RANK[a] >= STAGE_RANK[b] ? a : b);

export function stageToLegacyTier(stage: NetworkStage): LowBandwidthTier {
  if (stage === 'lan-ultra' || stage === 'optimal') return 'optimal';
  if (stage === 'balanced') return 'moderate';
  return 'critical';
}

export function legacyTierToStage(tier: LowBandwidthTier): NetworkStage {
  if (tier === 'optimal') return 'optimal';
  if (tier === 'moderate') return 'balanced';
  return 'survival';
}

export function normalizeStage(stageOrTier: NetworkStage | LowBandwidthTier): NetworkStage {
  if (stageOrTier === 'moderate') return 'balanced';
  if (stageOrTier === 'critical') return 'survival';
  return stageOrTier;
}

export function resolveCoreFeed({ hasIntraoral, hasMobile }: { hasIntraoral: boolean; hasMobile: boolean }): CoreFeedType {
  if (!hasIntraoral && hasMobile) return 'mobile';
  return 'intraoral';
}

type StageProfiles = Record<NetworkStage, EncodingProfile>;

export const STAGE_PROFILES: Record<VideoFeedType, StageProfiles> = {
  intraoral: {
    'lan-ultra': { active: true, maxBitrate: 3_000_000, maxFramerate: 24, scaleResolutionDownBy: 1 },
    optimal: { active: true, maxBitrate: 1_600_000, maxFramerate: 15, scaleResolutionDownBy: 1 },
    balanced: { active: true, maxBitrate: 1_100_000, maxFramerate: 12, scaleResolutionDownBy: 1 },
    'shed-1': { active: true, maxBitrate: 850_000, maxFramerate: 10, scaleResolutionDownBy: 1 },
    'shed-2': { active: true, maxBitrate: 650_000, maxFramerate: 8, scaleResolutionDownBy: 1 },
    survival: { active: true, maxBitrate: 420_000, maxFramerate: 6, scaleResolutionDownBy: 1 },
  },
  mobile: {
    'lan-ultra': { active: true, maxBitrate: 900_000, maxFramerate: 24, scaleResolutionDownBy: 1 },
    optimal: { active: true, maxBitrate: 800_000, maxFramerate: 15, scaleResolutionDownBy: 1 },
    balanced: { active: true, maxBitrate: 450_000, maxFramerate: 12, scaleResolutionDownBy: 1.5 },
    'shed-1': { active: true, maxBitrate: 300_000, maxFramerate: 10, scaleResolutionDownBy: 1.5 },
    'shed-2': { active: true, maxBitrate: 220_000, maxFramerate: 8, scaleResolutionDownBy: 2 },
    survival: { active: false },
  },
  'senior-cam': {
    'lan-ultra': { active: true, maxBitrate: 900_000, maxFramerate: 24, scaleResolutionDownBy: 1 },
    optimal: { active: true, maxBitrate: 450_000, maxFramerate: 15, scaleResolutionDownBy: 1 },
    balanced: { active: true, maxBitrate: 180_000, maxFramerate: 10, scaleResolutionDownBy: 2 },
    'shed-1': { active: true, maxBitrate: 150_000, maxFramerate: 8, scaleResolutionDownBy: 2 },
    'shed-2': { active: false },
    survival: { active: false },
  },
  webcam: {
    'lan-ultra': { active: true, maxBitrate: 900_000, maxFramerate: 24, scaleResolutionDownBy: 1 },
    optimal: { active: true, maxBitrate: 450_000, maxFramerate: 15, scaleResolutionDownBy: 1 },
    balanced: { active: true, maxBitrate: 180_000, maxFramerate: 10, scaleResolutionDownBy: 2 },
    'shed-1': { active: false },
    'shed-2': { active: false },
    survival: { active: false },
  },
};

const MANUAL_RESUME_FALLBACK: Record<VideoFeedType, EncodingProfile> = {
  intraoral: { active: true, maxBitrate: 420_000, maxFramerate: 6, scaleResolutionDownBy: 1 },
  mobile: { active: true, maxBitrate: 300_000, maxFramerate: 10, scaleResolutionDownBy: 1.5 },
  'senior-cam': { active: true, maxBitrate: 180_000, maxFramerate: 10, scaleResolutionDownBy: 2 },
  webcam: { active: true, maxBitrate: 180_000, maxFramerate: 10, scaleResolutionDownBy: 2 },
};

const SINGLE_CAM_WEBCAM_FALLBACK: EncodingProfile = {
  active: true,
  maxBitrate: 150_000,
  maxFramerate: 8,
  scaleResolutionDownBy: 2,
};

export interface ProfileOptions {
  coreFeed?: CoreFeedType;
  hasDedicatedExamCam?: boolean;
  manuallyResumed?: boolean;
  forcePaused?: boolean;
}

export function getEncodingProfile(
  feed: VideoFeedType,
  stageOrTier: NetworkStage | LowBandwidthTier,
  options: ProfileOptions = {}
): EncodingProfile {
  const stage = normalizeStage(stageOrTier);
  const coreFeed = options.coreFeed ?? 'intraoral';
  const hasDedicatedExamCam = options.hasDedicatedExamCam ?? true;

  if (feed === coreFeed) {
    return STAGE_PROFILES.intraoral[stage];
  }
  if (options.forcePaused && !options.manuallyResumed) {
    return { active: false };
  }
  // Single-camera clinic guard: keep webcam live through Stages 1-3 if no intraoral or mobile exam cam is active
  if (feed === 'webcam' && !hasDedicatedExamCam && (stage === 'shed-1' || stage === 'shed-2')) {
    return SINGLE_CAM_WEBCAM_FALLBACK;
  }
  const base = STAGE_PROFILES[feed][stage];
  if (!base.active && options.manuallyResumed) {
    return MANUAL_RESUME_FALLBACK[feed];
  }
  return base;
}

// ---------------------------------------------------------------------------
// CPU-adaptive quality. step 0 = none, 1 = webcam/mobile/senior stepped down + L1T3 off, 2 = + core framerate.
// Strictly decoupled from network pauses: NEVER sets active: false or triggers bandwidth pause UI.
// ---------------------------------------------------------------------------
export type CpuStep = 0 | 1 | 2;
export const CPU_STEP_MAX: CpuStep = 2;
export const CPU_SAMPLES_TO_STEP_DOWN = 3;
export const CPU_RECOVERY_MS = 10_000;
const CPU_FRAMERATE = 12;
const CPU_SCALE_DOWN = 2;

/** Network stage profile further reduced by the CPU step. Protected Core resolution is never reduced by CPU step. */
export function composeProfile(
  feed: VideoFeedType,
  stageOrTier: NetworkStage | LowBandwidthTier,
  cpuStep: CpuStep = 0,
  options: ProfileOptions = {}
): EncodingProfile {
  const base = getEncodingProfile(feed, stageOrTier, options);
  if (!base.active || cpuStep === 0) return base;
  const coreFeed = options.coreFeed ?? 'intraoral';
  const out: EncodingProfile = { ...base };
  if (feed === coreFeed) {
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
// Temporal scalability + audio bitrate + W3C packet priority
// ---------------------------------------------------------------------------
export const TEMPORAL_SCALABILITY_MODE = 'L1T3';

export type RtcPriority = 'very-low' | 'low' | 'medium' | 'high';

export function priorityForFeed(feed: VideoFeedType | 'audio' | 'screen', coreFeed: CoreFeedType = 'intraoral'): RtcPriority {
  if (feed === 'audio' || feed === coreFeed) return 'high';
  if (feed === 'mobile' || feed === 'screen') return 'medium';
  return 'very-low';
}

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
export function negotiatedVideoMime(codecs: ReadonlyArray<{ mimeType: string }> | undefined): string | undefined {
  return codecs?.find((c) => !NON_MEDIA_CODECS.test(c.mimeType))?.mimeType;
}

const AUDIO_BITRATE_BY_STAGE: Record<NetworkStage, number> = {
  'lan-ultra': 48_000,
  optimal: 48_000,
  balanced: 36_000,
  'shed-1': 32_000,
  'shed-2': 28_000,
  survival: 24_000,
};

/** Opus target bitrate per stage: 48 kbps optimal -> 36k -> 32k -> 28k -> 24k survival. */
export function audioMaxBitrateForTier(stageOrTier: NetworkStage | LowBandwidthTier): number {
  return AUDIO_BITRATE_BY_STAGE[normalizeStage(stageOrTier)];
}

export function isFeedPausedAtStage(
  feed: VideoFeedType,
  stageOrTier: NetworkStage | LowBandwidthTier,
  options: ProfileOptions = {}
): boolean {
  return !getEncodingProfile(feed, stageOrTier, options).active;
}

export function isFeedPausedAtTier(feed: VideoFeedType, tier: LowBandwidthTier): boolean {
  return isFeedPausedAtStage(feed, tier);
}

export function emptyPausedFeeds(): Record<VideoFeedType, boolean> {
  return { intraoral: false, webcam: false, 'senior-cam': false, mobile: false };
}

export function pausedFeedsForStage(
  stageOrTier: NetworkStage | LowBandwidthTier,
  options: { coreFeed?: CoreFeedType; hasDedicatedExamCam?: boolean; resumedFeeds?: Set<VideoFeedType> } = {}
): Record<VideoFeedType, boolean> {
  const resumed = options.resumedFeeds;
  return {
    intraoral: isFeedPausedAtStage('intraoral', stageOrTier, { ...options, manuallyResumed: resumed?.has('intraoral') }),
    webcam: isFeedPausedAtStage('webcam', stageOrTier, { ...options, manuallyResumed: resumed?.has('webcam') }),
    'senior-cam': isFeedPausedAtStage('senior-cam', stageOrTier, { ...options, manuallyResumed: resumed?.has('senior-cam') }),
    mobile: isFeedPausedAtStage('mobile', stageOrTier, { ...options, manuallyResumed: resumed?.has('mobile') }),
  };
}

export function pausedFeedsForTier(tier: LowBandwidthTier): Record<VideoFeedType, boolean> {
  return pausedFeedsForStage(tier);
}

const TIER_RANK: Record<LowBandwidthTier, number> = { optimal: 0, moderate: 1, critical: 2 };
export const tierRank = (t: LowBandwidthTier) => TIER_RANK[t];
export const worseTier = (a: LowBandwidthTier, b: LowBandwidthTier): LowBandwidthTier =>
  TIER_RANK[a] >= TIER_RANK[b] ? a : b;

/** contentHint: 'detail' keeps Protected Core sharp; 'motion' favours smoothness for faces/secondary cams. */
export function setContentHintForFeed(
  track: MediaStreamTrack | null | undefined,
  feed: VideoFeedType,
  coreFeed: CoreFeedType = 'intraoral'
): void {
  if (!track || track.kind !== 'video') return;
  try {
    (track as MediaStreamTrack & { contentHint: string }).contentHint = feed === coreFeed ? 'detail' : 'motion';
  } catch {
    /* unsupported browser */
  }
}

type SenderWithDegradation = RTCRtpSendParameters & { degradationPreference?: string };
type EncodingWithExtras = RTCRtpEncodingParameters & {
  scalabilityMode?: string;
  priority?: RtcPriority;
  networkPriority?: RtcPriority;
};

const lastApplied = new WeakMap<RTCRtpSender, string>();
const scalabilityRejected = new WeakSet<RTCRtpSender>();
const priorityRejected = new WeakSet<RTCRtpSender>();

function wantsTemporalLayers(sender: RTCRtpSender, params: RTCRtpSendParameters, cpuStep: CpuStep): boolean {
  if (cpuStep >= 1) return false;
  try {
    if (scalabilityRejected.has(sender) || typeof RTCRtpSender === 'undefined' || typeof RTCRtpSender.getCapabilities !== 'function') return false;
    const caps = RTCRtpSender.getCapabilities('video')?.codecs as Array<{ mimeType: string; scalabilityModes?: string[] }> | undefined;
    return codecSupportsScalability(caps, negotiatedVideoMime(params.codecs));
  } catch {
    return false;
  }
}

function applyPriorityFields(enc: EncodingWithExtras, prio: RtcPriority, allowPriority: boolean): void {
  if (!allowPriority) return;
  enc.priority = prio;
  enc.networkPriority = prio;
}

export async function applyTierToSender(
  sender: RTCRtpSender | null | undefined,
  feed: VideoFeedType,
  stageOrTier: NetworkStage | LowBandwidthTier,
  options: {
    force?: boolean;
    cpuStep?: CpuStep;
    coreFeed?: CoreFeedType;
    hasDedicatedExamCam?: boolean;
    manuallyResumed?: boolean;
    forcePaused?: boolean;
  } = {}
): Promise<boolean> {
  if (!sender || sender.track?.kind === 'audio') return false;
  const stage = normalizeStage(stageOrTier);
  const cpuStep = options.cpuStep ?? 0;
  const coreFeed = options.coreFeed ?? 'intraoral';
  const hasDedicatedExamCam = options.hasDedicatedExamCam ?? true;
  const manuallyResumed = Boolean(options.manuallyResumed);
  const forcePaused = Boolean(options.forcePaused);
  const key = `${feed}:${stage}:${cpuStep}:${coreFeed}:${hasDedicatedExamCam ? 1 : 0}:${manuallyResumed ? 1 : 0}:${forcePaused ? 1 : 0}`;
  if (!options.force && lastApplied.get(sender) === key) return false;
  try {
    const params = sender.getParameters() as SenderWithDegradation;
    if (!params.encodings || params.encodings.length === 0) return false;

    const profile = composeProfile(feed, stage, cpuStep, { coreFeed, hasDedicatedExamCam, manuallyResumed, forcePaused });
    const tryScalability = profile.active && wantsTemporalLayers(sender, params, cpuStep);
    const allowPriority = !priorityRejected.has(sender);
    const prio = priorityForFeed(feed, coreFeed);

    const writeEncodings = (targetParams: SenderWithDegradation, withScalability: boolean, withPriority: boolean) => {
      targetParams.encodings?.forEach((rawEnc) => {
        const enc = rawEnc as EncodingWithExtras;
        enc.active = profile.active;
        if (!profile.active) return;
        if (profile.maxBitrate !== undefined) enc.maxBitrate = profile.maxBitrate;
        if (profile.maxFramerate !== undefined) enc.maxFramerate = profile.maxFramerate;
        if (profile.scaleResolutionDownBy !== undefined) enc.scaleResolutionDownBy = profile.scaleResolutionDownBy;
        applyPriorityFields(enc, prio, withPriority);
        if (withScalability && !enc.scalabilityMode) enc.scalabilityMode = TEMPORAL_SCALABILITY_MODE;
      });
      if (feed === coreFeed) targetParams.degradationPreference = 'maintain-resolution';
    };

    writeEncodings(params, tryScalability, allowPriority);
    try {
      await sender.setParameters(params);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'InvalidStateError') throw err;
      if (tryScalability) scalabilityRejected.add(sender);
      if (allowPriority) priorityRejected.add(sender);
      const fresh = sender.getParameters() as SenderWithDegradation;
      writeEncodings(fresh, false, false);
      await sender.setParameters(fresh);
    }
    lastApplied.set(sender, key);
    return true;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'InvalidStateError') return false;
    console.warn(`[SenderParams] setParameters(${feed}/${stage}) failed:`, err);
    return false;
  }
}

const lastAudioApplied = new WeakMap<RTCRtpSender, number>();

/** Caps Opus bitrate per stage and sets priority='high' / networkPriority='high'. */
export async function applyAudioTierToSender(
  sender: RTCRtpSender | null | undefined,
  stageOrTier: NetworkStage | LowBandwidthTier,
  force = false
): Promise<boolean> {
  if (!sender || sender.track?.kind === 'video') return false;
  const target = audioMaxBitrateForTier(stageOrTier);
  if (!force && lastAudioApplied.get(sender) === target) return false;
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) return false;
    const allowPriority = !priorityRejected.has(sender);
    params.encodings.forEach((rawEnc) => {
      const enc = rawEnc as EncodingWithExtras;
      enc.maxBitrate = target;
      applyPriorityFields(enc, 'high', allowPriority);
    });
    try {
      await sender.setParameters(params);
    } catch (err) {
      if (!allowPriority || (err instanceof DOMException && err.name === 'InvalidStateError')) throw err;
      priorityRejected.add(sender);
      const fresh = sender.getParameters();
      fresh.encodings?.forEach((enc) => {
        enc.maxBitrate = target;
      });
      await sender.setParameters(fresh);
    }
    lastAudioApplied.set(sender, target);
    return true;
  } catch {
    return false;
  }
}

/** Sets medium priority on screen-share senders so they never starve audio or Protected Core. */
export async function applyScreenSenderParams(sender: RTCRtpSender | null | undefined): Promise<boolean> {
  if (!sender || sender.track?.kind !== 'video' || priorityRejected.has(sender)) return false;
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) return false;
    params.encodings.forEach((rawEnc) => applyPriorityFields(rawEnc as EncodingWithExtras, 'medium', true));
    await sender.setParameters(params);
    return true;
  } catch {
    priorityRejected.add(sender);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Stealth Institutional Observer Profiles (priority: 'very-low', throttled first)
// ---------------------------------------------------------------------------
export function getObserverEncodingProfile(
  feed: VideoFeedType | 'screen',
  clinicStageOrTier: NetworkStage | LowBandwidthTier,
  coreFeed: CoreFeedType = 'intraoral'
): EncodingProfile {
  const stage = normalizeStage(clinicStageOrTier);
  const stressed = stageRank(stage) >= 2; // shed-1, shed-2, survival
  if (feed === coreFeed) {
    return stressed
      ? { active: true, maxBitrate: 250_000, maxFramerate: 6, scaleResolutionDownBy: 2 }
      : { active: true, maxBitrate: 600_000, maxFramerate: 12, scaleResolutionDownBy: 1.5 };
  }
  return stressed
    ? { active: false }
    : { active: true, maxBitrate: 200_000, maxFramerate: 8, scaleResolutionDownBy: 2 };
}

export async function applyObserverTierToSender(
  sender: RTCRtpSender | null | undefined,
  feed: VideoFeedType | 'screen',
  clinicStageOrTier: NetworkStage | LowBandwidthTier,
  options: { coreFeed?: CoreFeedType; force?: boolean } = {}
): Promise<boolean> {
  if (!sender || sender.track?.kind === 'audio') return false;
  const stage = normalizeStage(clinicStageOrTier);
  const coreFeed = options.coreFeed ?? 'intraoral';
  const key = `obs:${feed}:${stage}:${coreFeed}`;
  if (!options.force && lastApplied.get(sender) === key) return false;
  try {
    const params = sender.getParameters() as SenderWithDegradation;
    if (!params.encodings || params.encodings.length === 0) return false;
    const profile = getObserverEncodingProfile(feed, stage, coreFeed);
    const allowPriority = !priorityRejected.has(sender);

    const writeEnc = (targetParams: SenderWithDegradation, withPriority: boolean) => {
      targetParams.encodings?.forEach((rawEnc) => {
        const enc = rawEnc as EncodingWithExtras;
        enc.active = profile.active;
        if (!profile.active) return;
        if (profile.maxBitrate !== undefined) enc.maxBitrate = profile.maxBitrate;
        if (profile.maxFramerate !== undefined) enc.maxFramerate = profile.maxFramerate;
        if (profile.scaleResolutionDownBy !== undefined) enc.scaleResolutionDownBy = profile.scaleResolutionDownBy;
        applyPriorityFields(enc, 'very-low', withPriority);
      });
    };

    writeEnc(params, allowPriority);
    try {
      await sender.setParameters(params);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'InvalidStateError') throw err;
      if (allowPriority) priorityRejected.add(sender);
      const fresh = sender.getParameters() as SenderWithDegradation;
      writeEnc(fresh, false);
      await sender.setParameters(fresh);
    }
    lastApplied.set(sender, key);
    return true;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'InvalidStateError') return false;
    return false;
  }
}

export async function applyObserverAudioParams(sender: RTCRtpSender | null | undefined, force = false): Promise<boolean> {
  if (!sender || sender.track?.kind === 'video') return false;
  const target = 24_000;
  if (!force && lastAudioApplied.get(sender) === target) return false;
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) return false;
    const allowPriority = !priorityRejected.has(sender);
    params.encodings.forEach((rawEnc) => {
      const enc = rawEnc as EncodingWithExtras;
      enc.maxBitrate = target;
      applyPriorityFields(enc, 'very-low', allowPriority);
    });
    try {
      await sender.setParameters(params);
    } catch (err) {
      if (!allowPriority || (err instanceof DOMException && err.name === 'InvalidStateError')) throw err;
      priorityRejected.add(sender);
      const fresh = sender.getParameters();
      fresh.encodings?.forEach((enc) => {
        enc.maxBitrate = target;
      });
      await sender.setParameters(fresh);
    }
    lastAudioApplied.set(sender, target);
    return true;
  } catch {
    return false;
  }
}
