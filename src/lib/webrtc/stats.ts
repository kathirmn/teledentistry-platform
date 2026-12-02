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
    jitterMs: jit.length ? Math.max(...jit) : null,
    timestamp: Math.max(...samples.map((s) => s.timestamp)),
  };
}

// ---------------------------------------------------------------------------
// Tier computation with moving average + hysteresis
// ---------------------------------------------------------------------------

export interface TierState {
  tier: LowBandwidthTier;
  degradeStreak: number;
  recoverStreak: number;
}

export const INITIAL_TIER_STATE: TierState = { tier: 'optimal', degradeStreak: 0, recoverStreak: 0 };

export const TIER_HISTORY_SIZE = 4;
export const DEGRADE_TICKS = 3; // ~6 s at 2 s polling
export const RECOVER_TICKS = 4; // ~8 s

export interface AveragedMetrics {
  rttMs: number | null;
  lossPercent: number;
  uplinkKbps: number | null;
}

const RANK: Record<LowBandwidthTier, number> = { optimal: 0, moderate: 1, critical: 2 };

export function classifyMetrics(m: AveragedMetrics): LowBandwidthTier {
  const up = m.uplinkKbps;
  const rtt = m.rttMs;
  if ((up !== null && up < 800) || m.lossPercent > 8 || (rtt !== null && rtt > 250)) return 'critical';
  if ((up !== null && up < 1800) || m.lossPercent > 3 || (rtt !== null && rtt > 120)) return 'moderate';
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
  return {
    rttMs: rtt !== null ? Math.round(rtt) : null,
    lossPercent: Math.round((history.reduce((a, s) => a + s.lossPercent, 0) / history.length) * 10) / 10,
    uplinkKbps: up !== null ? Math.round(up) : null,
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
  if (RANK[sampleTier] > RANK[tier]) {
    degradeStreak += 1;
    recoverStreak = 0;
    if (degradeStreak >= DEGRADE_TICKS) {
      tier = sampleTier;
      degradeStreak = 0;
    }
  } else if (RANK[sampleTier] < RANK[tier]) {
    recoverStreak += 1;
    degradeStreak = 0;
    if (recoverStreak >= RECOVER_TICKS) {
      // step down one level at a time is too slow for a recovered link; jump to the measured tier
      tier = sampleTier;
      recoverStreak = 0;
    }
  } else {
    degradeStreak = 0;
    recoverStreak = 0;
  }
  return { state: { tier, degradeStreak, recoverStreak }, history: nextHistory, averaged, sampleTier };
}
