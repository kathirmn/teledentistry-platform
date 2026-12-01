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

const lastApplied = new WeakMap<RTCRtpSender, string>();

/**
 * Applies the tier's encoding profile to every encoding of a video sender.
 * Resolves true when parameters were (re)applied, false when skipped/unsupported.
 */
export async function applyTierToSender(
  sender: RTCRtpSender | null | undefined,
  feed: VideoFeedType,
  tier: LowBandwidthTier,
  options: { force?: boolean } = {}
): Promise<boolean> {
  if (!sender || sender.track?.kind === 'audio') return false;
  const key = `${feed}:${tier}`;
  if (!options.force && lastApplied.get(sender) === key) return false;
  try {
    const params = sender.getParameters() as SenderWithDegradation;
    if (!params.encodings || params.encodings.length === 0) {
      // Not negotiated yet: retried by the caller after negotiation
      return false;
    }
    const profile = getEncodingProfile(feed, tier);
    params.encodings.forEach((enc) => {
      enc.active = profile.active;
      if (!profile.active) return;
      if (profile.maxBitrate !== undefined) enc.maxBitrate = profile.maxBitrate;
      if (profile.maxFramerate !== undefined) enc.maxFramerate = profile.maxFramerate;
      if (profile.scaleResolutionDownBy !== undefined) enc.scaleResolutionDownBy = profile.scaleResolutionDownBy;
    });
    if (feed === 'intraoral') params.degradationPreference = 'maintain-resolution';
    await sender.setParameters(params);
    lastApplied.set(sender, key);
    return true;
  } catch (err) {
    // InvalidStateError = the sender's media channel is not up yet (pre-negotiation); the caller retries later.
    if (err instanceof DOMException && err.name === 'InvalidStateError') return false;
    console.warn(`[SenderParams] setParameters(${feed}/${tier}) failed:`, err);
    return false;
  }
}
