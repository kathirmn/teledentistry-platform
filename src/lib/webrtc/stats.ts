/**
 * Pure getStats() parsing + tier computation (unit-testable, no DOM access).
 */
import type { LowBandwidthTier } from '@/lib/webrtc-types';

export interface StatsReportLike {
  forEach(cb: (value: any, key?: any) => void): void;
}

/** One peer-connection's instantaneous view. Null = not measurable. */
export interface PeerStatsSample {
  rttMs: number | null;
  lossPercent: number;
  /** candidate-pair availableOutgoingBitrate (kbps), null when the PC is not sending */
  availableUplinkKbps: number | null;
  /** actual bytesSent delta (kbps) */
  sentKbps: number;
  fps: number | null;
  qualityLimitationReason: string;
  /** true when any outbound video stream reports qualityLimitationReason === 'cpu' (not masked by 'bandwidth') */
  cpuLimited?: boolean;
  /** true when any outbound video stream is held back by the bandwidth estimator right now */
  bandwidthLimited?: boolean;
  /**
   * Loss on OUR outgoing media as reported back by the receiver (remote-inbound-rtp). This is what our uplink tier
   * must react to. `lossPercent` additionally includes inbound loss (the remote's uplink) and is for display only.
   */
  sendLossPercent?: number;
  jitterMs: number | null;
  timestamp: number;
}

export interface StatsSnapshot {
  timestamp: number;
  bytesSent: Record<string, number>;
  inbound: Record<string, { lost: number; received: number }>;
}

const LIMIT_RANK: Record<string, number> = { none: 0, other: 1, cpu: 2, bandwidth: 3 };

export function parseStatsReport(
  report: StatsReportLike,
  prev: StatsSnapshot | null
): { sample: PeerStatsSample; snapshot: StatsSnapshot } {
  const byId = new Map<string, any>();
  report.forEach((s) => {
    if (s && s.id) byId.set(s.id, s);
  });

  let timestamp = 0;
  byId.forEach((s) => {
    if (typeof s.timestamp === 'number' && s.timestamp > timestamp) timestamp = s.timestamp;
  });
  if (!timestamp) timestamp = Date.now();

  // --- selected / nominated candidate pair
  let pair: any = null;
  byId.forEach((s) => {
    if (s.type === 'transport' && s.selectedCandidatePairId && byId.has(s.selectedCandidatePairId)) {
      pair = byId.get(s.selectedCandidatePairId);
    }
  });
  if (!pair) {
    byId.forEach((s) => {
      if (s.type === 'candidate-pair' && (s.selected || (s.nominated && s.state === 'succeeded'))) {
        if (!pair || (s.bytesSent ?? 0) > (pair.bytesSent ?? 0)) pair = s;
      }
    });
  }

  let rttMs: number | null =
    pair && typeof pair.currentRoundTripTime === 'number' && pair.currentRoundTripTime > 0
      ? pair.currentRoundTripTime * 1000
      : null;
  const avail =
    pair && typeof pair.availableOutgoingBitrate === 'number' && pair.availableOutgoingBitrate > 0
      ? pair.availableOutgoingBitrate / 1000
      : null;

  // --- RTP streams
  const dt = prev && timestamp > prev.timestamp ? (timestamp - prev.timestamp) / 1000 : 0;
  const bytesSent: Record<string, number> = {};
  const inboundSnap: Record<string, { lost: number; received: number }> = {};
  let sentBytesDelta = 0;
  let fps: number | null = null;
  let primaryArea = -1;
  let limitation = 'none';
  let cpuLimited = false;
  let bandwidthLimited = false;
  let lossPercent = 0;
  let jitterMs: number | null = null;
  let remoteRtt: number | null = null;
  let dLost = 0;
  let dRecv = 0;

  byId.forEach((s) => {
    const kind = s.kind ?? s.mediaType;
    if (s.type === 'outbound-rtp') {
      const sent = Number(s.bytesSent) || 0;
      bytesSent[s.id] = sent;
      const before = prev?.bytesSent[s.id];
      if (before !== undefined && sent >= before) sentBytesDelta += sent - before;
      if (kind === 'video') {
        const area = (Number(s.frameWidth) || 0) * (Number(s.frameHeight) || 0);
        if (typeof s.framesPerSecond === 'number' && area >= primaryArea) {
          primaryArea = area;
          fps = s.framesPerSecond;
        }
        const reason = typeof s.qualityLimitationReason === 'string' ? s.qualityLimitationReason : 'none';
        if (reason === 'cpu') cpuLimited = true;
        if (reason === 'bandwidth') bandwidthLimited = true;
        if ((LIMIT_RANK[reason] ?? 1) > (LIMIT_RANK[limitation] ?? 0)) limitation = reason;
      }
    } else if (s.type === 'remote-inbound-rtp') {
      if (typeof s.fractionLost === 'number') lossPercent = Math.max(lossPercent, s.fractionLost * 100);
      if (typeof s.roundTripTime === 'number' && s.roundTripTime > 0) {
        remoteRtt = Math.max(remoteRtt ?? 0, s.roundTripTime * 1000);
      }
      if (typeof s.jitter === 'number') jitterMs = Math.max(jitterMs ?? 0, s.jitter * 1000);
    } else if (s.type === 'inbound-rtp') {
      const lost = Math.max(0, Number(s.packetsLost) || 0);
      const received = Number(s.packetsReceived) || 0;
      inboundSnap[s.id] = { lost, received };
      const before = prev?.inbound[s.id];
      if (before && lost >= before.lost && received >= before.received) {
        dLost += lost - before.lost;
        dRecv += received - before.received;
      }
      if (kind === 'video' && typeof s.framesPerSecond === 'number' && fps === null) fps = s.framesPerSecond;
      if (typeof s.jitter === 'number') jitterMs = Math.max(jitterMs ?? 0, s.jitter * 1000);
    }
  });

  const sendLossPercent = lossPercent; // remote-inbound only (our uplink)
  if (dLost + dRecv > 0) lossPercent = Math.max(lossPercent, (dLost / (dLost + dRecv)) * 100);
  if (rttMs === null) rttMs = remoteRtt;

  const sentKbps = dt > 0 ? (sentBytesDelta * 8) / dt / 1000 : 0;

  return {
    sample: {
      rttMs: rttMs !== null ? Math.round(rttMs) : null,
      lossPercent: Math.round(lossPercent * 10) / 10,
      availableUplinkKbps: avail !== null ? Math.round(avail) : null,
      sentKbps: Math.round(sentKbps),
      fps: fps !== null ? Math.round(fps) : null,
      qualityLimitationReason: limitation,
      cpuLimited,
      bandwidthLimited,
      sendLossPercent: Math.round(sendLossPercent * 10) / 10,
      jitterMs: jitterMs !== null ? Math.round(jitterMs * 10) / 10 : null,
      timestamp,
    },
    snapshot: { timestamp, bytesSent, inbound: inboundSnap },
  };
}

/** Worst-case merge of several peer connections into one sample. Null when nothing measurable. */
export function mergeSamples(samples: PeerStatsSample[]): PeerStatsSample | null {
  if (samples.length === 0) return null;
  const rtts = samples.map((s) => s.rttMs).filter((v): v is number => v !== null);
  const avails = samples.map((s) => s.availableUplinkKbps).filter((v): v is number => v !== null);
  const jit = samples.map((s) => s.jitterMs).filter((v): v is number => v !== null);
  const fpsVals = samples.map((s) => s.fps).filter((v): v is number => v !== null);
  let limitation = 'none';
  for (const s of samples) if ((LIMIT_RANK[s.qualityLimitationReason] ?? 1) > (LIMIT_RANK[limitation] ?? 0)) limitation = s.qualityLimitationReason;
  return {
    rttMs: rtts.length ? Math.max(...rtts) : null,
    lossPercent: Math.max(...samples.map((s) => s.lossPercent)),
    availableUplinkKbps: avails.length ? Math.min(...avails) : null,
    sentKbps: samples.reduce((a, s) => a + s.sentKbps, 0),
    fps: fpsVals.length ? Math.min(...fpsVals) : null,
    qualityLimitationReason: limitation,
    cpuLimited: samples.some((s) => s.cpuLimited),
    bandwidthLimited: samples.some((s) => s.bandwidthLimited),
    sendLossPercent: Math.max(...samples.map((s) => s.sendLossPercent ?? s.lossPercent)),
    jitterMs: jit.length ? Math.max(...jit) : null,
    timestamp: Math.max(...samples.map((s) => s.timestamp)),
  };
}

// ---------------------------------------------------------------------------
// Tier computation: moving average + hysteresis + recovery back-off
//
// Why the estimate is gated on `bandwidthLimited`: availableOutgoingBitrate (GCC) only grows as far as we actually try
// to send. Once a weak tier caps the encoders, the estimate settles near the cap, so "estimate < threshold" stays
// true forever on a 100 Mbps link: the tier locks itself in. The estimate is therefore only trusted as a congestion
// signal while an encoder reports qualityLimitationReason === 'bandwidth' (we want more than the link gives us).
// Loss and RTT on our own outgoing media are always trusted.
// ---------------------------------------------------------------------------

export interface TierState {
  tier: LowBandwidthTier;
  degradeStreak: number;
  recoverStreak: number;
  /** Ticks of healthy samples needed before stepping up (grows after an upgrade that immediately failed). */
  recoverNeeded?: number;
  /** Ticks since the last upgrade (to detect a bounce back down). */
  sinceUpgrade?: number;
}

export const INITIAL_TIER_STATE: TierState = { tier: 'optimal', degradeStreak: 0, recoverStreak: 0, recoverNeeded: 4, sinceUpgrade: 1e9 };

export const TIER_HISTORY_SIZE = 4;
export const DEGRADE_TICKS = 3; // ~6 s at 2 s polling
export const RECOVER_TICKS = 4; // ~8 s
/** Back-off ceiling after repeated failed upgrades (~2 min at 2 s polling). */
export const RECOVER_TICKS_MAX = 60;
/** An upgrade followed by a downgrade within this many ticks counts as a bounce (~20 s). */
const BOUNCE_WINDOW_TICKS = 10;
/** After this many ticks at a stable tier the back-off is forgotten (~1 min). */
const BACKOFF_RESET_TICKS = 30;

/** Uplink (kbps) below which the encoders are starved, when they report being bandwidth-limited. */
export const UPLINK_CRITICAL_KBPS = 500;
export const UPLINK_MODERATE_KBPS = 1500;

export interface AveragedMetrics {
  rttMs: number | null;
  lossPercent: number;
  uplinkKbps: number | null;
  /** Share of the window in which an encoder was bandwidth-limited (0..1). Undefined = treat as limited (legacy). */
  bandwidthLimitedShare?: number;
}

const RANK: Record<LowBandwidthTier, number> = { optimal: 0, moderate: 1, critical: 2 };

export function classifyMetrics(m: AveragedMetrics): LowBandwidthTier {
  const rtt = m.rttMs;
  // The estimate only counts while the encoders are actually being held back by it (see the note above).
  const starved = m.bandwidthLimitedShare === undefined || m.bandwidthLimitedShare >= 0.5;
  const up = starved ? m.uplinkKbps : null;
  if ((up !== null && up < UPLINK_CRITICAL_KBPS) || m.lossPercent > 12 || (rtt !== null && rtt > 600)) return 'critical';
  if ((up !== null && up < UPLINK_MODERATE_KBPS) || m.lossPercent > 5 || (rtt !== null && rtt > 300)) return 'moderate';
  return 'optimal';
}

function averageOf(values: Array<number | null>): number | null {
  const v = values.filter((x): x is number => x !== null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

export function averageHistory(history: PeerStatsSample[]): AveragedMetrics | null {
  if (history.length === 0) return null;
  const rtt = averageOf(history.map((s) => s.rttMs));
  const up = averageOf(history.map((s) => s.availableUplinkKbps));
  const loss = history.reduce((a, s) => a + (s.sendLossPercent ?? s.lossPercent), 0) / history.length;
  const known = history.filter((s) => s.bandwidthLimited !== undefined);
  return {
    rttMs: rtt !== null ? Math.round(rtt) : null,
    lossPercent: Math.round(loss * 10) / 10,
    uplinkKbps: up !== null ? Math.round(up) : null,
    ...(known.length ? { bandwidthLimitedShare: known.filter((s) => s.bandwidthLimited).length / known.length } : {}),
  };
}

/**
 * @param prev    current hysteresis state
 * @param sample  newest merged sample, or null when no peer connection is connected
 * @param history previous samples (oldest first); the new sample is appended and the window capped
 * Pure: returns the next state, the new history window and the averaged metrics that drove the decision.
 */
export function computeTier(
  prev: TierState,
  sample: PeerStatsSample | null,
  history: PeerStatsSample[]
): { state: TierState; history: PeerStatsSample[]; averaged: AveragedMetrics | null; sampleTier: LowBandwidthTier } {
  if (!sample) {
    return { state: { ...INITIAL_TIER_STATE }, history: [], averaged: null, sampleTier: 'optimal' };
  }
  const nextHistory = [...history, sample].slice(-TIER_HISTORY_SIZE);
  const averaged = averageHistory(nextHistory)!;
  const sampleTier = classifyMetrics(averaged);

  let { tier, degradeStreak, recoverStreak } = prev;
  let recoverNeeded = prev.recoverNeeded ?? RECOVER_TICKS;
  let sinceUpgrade = (prev.sinceUpgrade ?? 1e9) + 1;

  if (RANK[sampleTier] > RANK[tier]) {
    degradeStreak += 1;
    recoverStreak = 0;
    if (degradeStreak >= DEGRADE_TICKS) {
      // Bounced straight back down after an upgrade: wait twice as long before trying again.
      if (sinceUpgrade <= BOUNCE_WINDOW_TICKS) recoverNeeded = Math.min(RECOVER_TICKS_MAX, recoverNeeded * 2);
      tier = sampleTier;
      degradeStreak = 0;
    }
  } else if (RANK[sampleTier] < RANK[tier]) {
    recoverStreak += 1;
    degradeStreak = 0;
    if (recoverStreak >= recoverNeeded) {
      // jump straight to the measured tier: a recovered link should not crawl back one level at a time
      tier = sampleTier;
      recoverStreak = 0;
      sinceUpgrade = 0;
    }
  } else {
    degradeStreak = 0;
    recoverStreak = 0;
    if (sinceUpgrade >= BACKOFF_RESET_TICKS) recoverNeeded = RECOVER_TICKS;
  }
  return { state: { tier, degradeStreak, recoverStreak, recoverNeeded, sinceUpgrade }, history: nextHistory, averaged, sampleTier };
}
