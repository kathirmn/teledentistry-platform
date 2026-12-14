/**
 * Pure getStats() parsing + 5-stage clinical network adaptation engine (unit-testable, no DOM access).
 */
import type { LowBandwidthTier, NetworkStage } from '@/lib/webrtc-types';
import { NETWORK_STAGES, stageRank, stageToLegacyTier } from '@/lib/webrtc/sender-params';

export interface StatsReportLike {
  forEach(cb: (value: any, key?: any) => void): void;
}

/** One peer-connection's instantaneous view. Null = not measurable. */
export interface PeerStatsSample {
  rttMs: number | null;
  lossPercent: number;
  /** Outbound loss from remote-inbound-rtp (if reported). */
  outboundLossPercent?: number;
  /** Inbound loss delta from inbound-rtp (packets lost receiving from this peer). */
  inboundLossPercent?: number;
  /** candidate-pair availableOutgoingBitrate (kbps), null when the PC is not sending */
  availableUplinkKbps: number | null;
  /** actual total bytesSent delta (kbps) */
  sentKbps: number;
  /** actual video outbound-rtp bytesSent delta (kbps) */
  sentVideoKbps?: number;
  /** true when any outbound-rtp video stream is actively sending frames/bytes */
  hasActiveOutboundVideo?: boolean;
  fps: number | null;
  qualityLimitationReason: string;
  /** true when any outbound video stream reports qualityLimitationReason === 'cpu' (not masked by 'bandwidth') */
  cpuLimited?: boolean;
  jitterMs: number | null;
  selectedCandidatePairId?: string | null;
  candidateType?: string | null;
  maxInboundLossPercent?: number;
  timestamp: number;
}

export interface StatsSnapshot {
  timestamp: number;
  bytesSent: Record<string, number>;
  videoBytesSent: Record<string, number>;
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
  const selectedCandidatePairId = pair?.id ? String(pair.id) : null;
  const localCand = pair && typeof pair.localCandidateId === 'string' ? byId.get(pair.localCandidateId) : null;
  const candidateType = localCand && typeof localCand.candidateType === 'string' ? localCand.candidateType : null;

  // --- RTP streams
  const dt = prev && timestamp > prev.timestamp ? (timestamp - prev.timestamp) / 1000 : 0;
  const bytesSent: Record<string, number> = {};
  const videoBytesSent: Record<string, number> = {};
  const inboundSnap: Record<string, { lost: number; received: number }> = {};
  let sentBytesDelta = 0;
  let sentVideoBytesDelta = 0;
  let hasActiveOutboundVideo = false;
  let fps: number | null = null;
  let primaryArea = -1;
  let limitation = 'none';
  let cpuLimited = false;
  let outboundLossPercent = 0;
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
        videoBytesSent[s.id] = sent;
        const vBefore = prev?.videoBytesSent?.[s.id];
        if (vBefore !== undefined && sent >= vBefore) sentVideoBytesDelta += sent - vBefore;
        if (s.active !== false && (sent > 0 || (typeof s.framesPerSecond === 'number' && s.framesPerSecond > 0))) {
          hasActiveOutboundVideo = true;
        }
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
      if (typeof s.fractionLost === 'number') outboundLossPercent = Math.max(outboundLossPercent, s.fractionLost * 100);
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

  const inboundLossPercent = dLost + dRecv > 0 ? (dLost / (dLost + dRecv)) * 100 : 0;
  const lossPercent = Math.max(outboundLossPercent, inboundLossPercent);
  if (rttMs === null) rttMs = remoteRtt;

  const sentKbps = dt > 0 ? (sentBytesDelta * 8) / dt / 1000 : 0;
  const sentVideoKbps = dt > 0 ? (sentVideoBytesDelta * 8) / dt / 1000 : 0;

  return {
    sample: {
      rttMs: rttMs !== null ? Math.round(rttMs) : null,
      lossPercent: Math.round(lossPercent * 10) / 10,
      outboundLossPercent: Math.round(outboundLossPercent * 10) / 10,
      inboundLossPercent: Math.round(inboundLossPercent * 10) / 10,
      availableUplinkKbps: avail !== null ? Math.round(avail) : null,
      sentKbps: Math.round(sentKbps),
      sentVideoKbps: Math.round(sentVideoKbps),
      hasActiveOutboundVideo,
      fps: fps !== null ? Math.round(fps) : null,
      qualityLimitationReason: limitation,
      cpuLimited,
      jitterMs: jitterMs !== null ? Math.round(jitterMs * 10) / 10 : null,
      selectedCandidatePairId,
      candidateType,
      timestamp,
    },
    snapshot: { timestamp, bytesSent, videoBytesSent, inbound: inboundSnap },
  };
}

/**
 * Merges peer connection samples without letting receive-only or idle PCs poison outbound uplink estimation.
 */
export function mergeSamples(samples: PeerStatsSample[]): PeerStatsSample | null {
  if (samples.length === 0) return null;

  // Active video-sending PCs drive outbound congestion metrics
  const activeVideoPeers = samples.filter((s) => (s.sentVideoKbps ?? 0) >= 50 || s.hasActiveOutboundVideo === true);
  const metricPeers = activeVideoPeers.length > 0 ? activeVideoPeers : samples;

  const rtts = metricPeers.map((s) => s.rttMs).filter((v): v is number => v !== null);
  const avails = activeVideoPeers.map((s) => s.availableUplinkKbps).filter((v): v is number => v !== null);
  const jit = metricPeers.map((s) => s.jitterMs).filter((v): v is number => v !== null);
  const fpsVals = activeVideoPeers.map((s) => s.fps).filter((v): v is number => v !== null);

  let limitation = 'none';
  for (const s of activeVideoPeers) {
    if ((LIMIT_RANK[s.qualityLimitationReason] ?? 1) > (LIMIT_RANK[limitation] ?? 0)) {
      limitation = s.qualityLimitationReason;
    }
  }

  const maxInboundLoss = Math.max(0, ...samples.map((s) => s.inboundLossPercent ?? 0));
  const primaryPair = activeVideoPeers[0]?.selectedCandidatePairId ?? samples[0]?.selectedCandidatePairId ?? null;
  const primaryCandType = activeVideoPeers[0]?.candidateType ?? samples[0]?.candidateType ?? null;

  return {
    rttMs: rtts.length ? Math.max(...rtts) : null,
    lossPercent: Math.max(...metricPeers.map((s) => s.outboundLossPercent ?? s.lossPercent)),
    availableUplinkKbps: avails.length ? Math.min(...avails) : null,
    sentKbps: samples.reduce((a, s) => a + s.sentKbps, 0),
    sentVideoKbps: samples.reduce((a, s) => a + (s.sentVideoKbps ?? 0), 0),
    hasActiveOutboundVideo: activeVideoPeers.length > 0,
    fps: fpsVals.length ? Math.min(...fpsVals) : null,
    qualityLimitationReason: limitation,
    cpuLimited: activeVideoPeers.some((s) => s.cpuLimited),
    jitterMs: jit.length ? Math.max(...jit) : null,
    selectedCandidatePairId: primaryPair,
    candidateType: primaryCandType,
    maxInboundLossPercent: Math.round(maxInboundLoss * 10) / 10,
    timestamp: Math.max(...samples.map((s) => s.timestamp)),
  };
}

// ---------------------------------------------------------------------------
// 5-Stage Clinical Network Engine (Warmup + Baseline RTT + Anti-Deadlock)
// ---------------------------------------------------------------------------

export const WARMUP_TICKS = 5; // 10 s at 2 s polling
export const HANDOVER_SETTLE_TICKS = 3; // 6 s after ICE path switch
export const DEGRADE_TICKS = 3; // 6 s sustained stress to step down 1 stage
export const PROBE_COOLDOWN_STEPS_MS = [12_000, 24_000, 45_000] as const;
export const BALANCED_PROBE_COOLDOWN_STEPS_MS = [15_000, 30_000, 60_000] as const;
export const PROBE_REGRESSION_WINDOW_MS = 8_000;
export const PROBE_STABLE_RESET_MS = 20_000;

const SHED_FLOOR_KBPS: Partial<Record<NetworkStage, number>> = {
  balanced: 900,
  'shed-1': 700,
  'shed-2': 500,
};

export interface NetworkStageState {
  stage: NetworkStage;
  warmupTicks: number;
  settleTicks: number;
  degradeStreak: number;
  cleanSince: number | null;
  lastProbeUpAt: number | null;
  backoffIdx: number;
  balancedBackoffIdx: number;
  rttWindow: number[];
  baselineRttMs: number;
  lastCandidatePairId: string | null;
  shedCount: number;
  recoveryCount: number;
  lanStreak?: number;
}

export const INITIAL_STAGE_STATE: NetworkStageState = {
  stage: 'optimal',
  warmupTicks: 0,
  settleTicks: 0,
  degradeStreak: 0,
  cleanSince: null,
  lastProbeUpAt: null,
  backoffIdx: 0,
  balancedBackoffIdx: 0,
  rttWindow: [],
  baselineRttMs: 30,
  lastCandidatePairId: null,
  shedCount: 0,
  recoveryCount: 0,
  lanStreak: 0,
};

function computeBaselineRtt(window: number[], fallback: number): number {
  if (window.length === 0) return fallback;
  const sorted = [...window].sort((a, b) => a - b);
  const idx = Math.max(0, Math.floor(0.2 * (sorted.length - 1)));
  return Math.max(10, sorted[idx]);
}

export function computeNetworkStage(
  prev: NetworkStageState,
  sample: PeerStatsSample | null,
  nowMs: number,
  options: { handoverReset?: boolean; remoteRecvLossPct?: number; lanUltraHdEnabled?: boolean } = {}
): NetworkStageState {
  if (!sample) return { ...INITIAL_STAGE_STATE };

  const pairChanged =
    Boolean(sample.selectedCandidatePairId) &&
    Boolean(prev.lastCandidatePairId) &&
    sample.selectedCandidatePairId !== prev.lastCandidatePairId;

  let rttWindow = prev.rttWindow;
  let settleTicks = prev.settleTicks;
  if (options.handoverReset || pairChanged) {
    rttWindow = [];
    settleTicks = HANDOVER_SETTLE_TICKS;
  } else if (settleTicks > 0) {
    settleTicks -= 1;
  }

  if (sample.rttMs !== null && Number.isFinite(sample.rttMs) && sample.rttMs > 0) {
    rttWindow = [...rttWindow, sample.rttMs].slice(-15);
  }
  const baselineRttMs = computeBaselineRtt(rttWindow, prev.baselineRttMs);
  const warmupTicks = prev.warmupTicks + 1;
  const lastCandidatePairId = sample.selectedCandidatePairId ?? prev.lastCandidatePairId;

  // Full 10s warmup & 6s handover settle: shield against initial ICE/TURN RTT & loss spikes
  if (warmupTicks <= WARMUP_TICKS || settleTicks > 0) {
    return {
      ...prev,
      warmupTicks,
      settleTicks,
      degradeStreak: 0,
      rttWindow,
      baselineRttMs,
      lastCandidatePairId,
    };
  }

  const effectiveLoss = Math.max(sample.lossPercent, options.remoteRecvLossPct ?? 0);
  const rtt = sample.rttMs;
  const isRttInflated = rtt !== null && rtt > Math.max(220, baselineRttMs + 120);
  const rawBwLimited = sample.qualityLimitationReason === 'bandwidth';
  const avail = sample.availableUplinkKbps;
  // Chrome reports qualityLimitationReason='bandwidth' whenever an encoder hits our own maxBitrate cap or GCC rests near send rate;
  // on a single low-bitrate stream with < 1% loss and normal RTT, do not false-downgrade into balanced.
  const bwLimited =
    rawBwLimited &&
    (effectiveLoss >= 1 || isRttInflated || ((avail === null || avail < 1600) && (sample.sentVideoKbps ?? 0) > 600));

  let { stage, degradeStreak, cleanSince, lastProbeUpAt, backoffIdx, balancedBackoffIdx, shedCount, recoveryCount } = prev;
  let lanStreak = prev.lanStreak ?? 0;
  const rank = stageRank(stage);
  const stageIdx = NETWORK_STAGES.indexOf(stage);

  // Stage 0-LAN (lan-ultra) step-down checks
  if (stage === 'lan-ultra') {
    const lostLan = !options.lanUltraHdEnabled || (sample.candidateType !== undefined && sample.candidateType !== null && sample.candidateType !== 'host');
    const lanStressed = rawBwLimited || effectiveLoss > 2 || (rtt !== null && rtt > 35);
    if (lostLan) {
      return {
        ...prev,
        stage: 'optimal',
        warmupTicks,
        settleTicks,
        degradeStreak: 0,
        lanStreak: 0,
        rttWindow,
        baselineRttMs,
        lastCandidatePairId,
      };
    }
    if (lanStressed) {
      degradeStreak += 1;
      if (degradeStreak >= 2 || rawBwLimited) {
        return {
          ...prev,
          stage: 'optimal',
          warmupTicks,
          settleTicks,
          degradeStreak: 0,
          lanStreak: 0,
          rttWindow,
          baselineRttMs,
          lastCandidatePairId,
        };
      }
      return {
        ...prev,
        warmupTicks,
        settleTicks,
        degradeStreak,
        lanStreak: 0,
        rttWindow,
        baselineRttMs,
        lastCandidatePairId,
      };
    }
    return {
      ...prev,
      warmupTicks,
      settleTicks,
      degradeStreak: 0,
      lanStreak: 0,
      rttWindow,
      baselineRttMs,
      lastCandidatePairId,
    };
  }

  // Determine if current sample threatens the current stage
  let stressed = false;
  if (stage === 'optimal') {
    // Refinement 1: never downgrade Fiber from low availableOutgoingBitrate alone when qualityLimitationReason==='none' & loss < 2%
    const lowAvailCorroborated = avail !== null && avail < 1600 && effectiveLoss >= 2;
    stressed = bwLimited || effectiveLoss > 4 || isRttInflated || lowAvailCorroborated;
  } else if (stageIdx < NETWORK_STAGES.length - 1) {
    const floor = SHED_FLOOR_KBPS[stage] ?? 500;
    const bwThreat = rawBwLimited && (avail !== null ? avail < floor : effectiveLoss > 3);
    stressed = effectiveLoss > 6 || isRttInflated || bwThreat;
  }

  if (stressed && stageIdx < NETWORK_STAGES.length - 1) {
    degradeStreak += 1;
    lanStreak = 0;
    cleanSince = null;
    if (degradeStreak >= DEGRADE_TICKS) {
      const nextStage = NETWORK_STAGES[stageIdx + 1];
      const regressedFromProbe = lastProbeUpAt !== null && nowMs - lastProbeUpAt <= PROBE_REGRESSION_WINDOW_MS;
      if (regressedFromProbe) {
        if (stage === 'optimal') {
          balancedBackoffIdx = Math.min(balancedBackoffIdx + 1, BALANCED_PROBE_COOLDOWN_STEPS_MS.length - 1);
        } else {
          backoffIdx = Math.min(backoffIdx + 1, PROBE_COOLDOWN_STEPS_MS.length - 1);
        }
      }
      stage = nextStage;
      degradeStreak = 0;
      lastProbeUpAt = null;
      if (stageRank(nextStage) >= 2) shedCount += 1;
    }
    return {
      stage,
      warmupTicks,
      settleTicks,
      degradeStreak,
      cleanSince,
      lastProbeUpAt,
      backoffIdx,
      balancedBackoffIdx,
      rttWindow,
      baselineRttMs,
      lastCandidatePairId,
      shedCount,
      recoveryCount,
      lanStreak,
    };
  }

  degradeStreak = 0;

  // Stage 0 -> 0-LAN (lan-ultra) promotion: host LAN, < 15ms RTT, < 0.5% loss for 3 consecutive ticks
  if (stage === 'optimal') {
    const lanEligible =
      Boolean(options.lanUltraHdEnabled) &&
      sample.candidateType === 'host' &&
      rtt !== null &&
      rtt < 15 &&
      effectiveLoss < 0.5 &&
      !rawBwLimited;
    if (lanEligible) {
      lanStreak += 1;
      if (lanStreak >= 3) {
        stage = 'lan-ultra';
        lanStreak = 0;
        recoveryCount += 1;
      }
    } else {
      lanStreak = 0;
    }
  }

  // Reset backoff once a stage has been stable for 20s
  if (cleanSince !== null && nowMs - cleanSince >= PROBE_STABLE_RESET_MS) {
    backoffIdx = 0;
    if (stage === 'optimal' || stage === 'lan-ultra') balancedBackoffIdx = 0;
  }

  // Optimistic recovery checks
  if (rank >= 2) {
    const coreClean =
      effectiveLoss < 2 &&
      !bwLimited &&
      !isRttInflated &&
      (rtt === null || rtt <= Math.max(220, baselineRttMs + 80));
    if (coreClean) {
      cleanSince = cleanSince ?? nowMs;
      const waitMs = PROBE_COOLDOWN_STEPS_MS[backoffIdx];
      if (nowMs - cleanSince >= waitMs) {
        stage = NETWORK_STAGES[stageIdx - 1];
        cleanSince = nowMs;
        lastProbeUpAt = nowMs;
        recoveryCount += 1;
      }
    } else {
      cleanSince = null;
    }
  } else if (stage === 'balanced') {
    // Refinement 2: optimistic balanced -> optimal probe after 15s/30s/60s clean without requiring avail >= 2000
    const balancedClean = effectiveLoss < 1 && !bwLimited && !isRttInflated;
    if (balancedClean) {
      cleanSince = cleanSince ?? nowMs;
      const waitMs = BALANCED_PROBE_COOLDOWN_STEPS_MS[balancedBackoffIdx];
      if (nowMs - cleanSince >= waitMs) {
        stage = 'optimal';
        cleanSince = nowMs;
        lastProbeUpAt = nowMs;
        recoveryCount += 1;
      }
    } else {
      cleanSince = null;
    }
  }

  return {
    stage,
    warmupTicks,
    settleTicks,
    degradeStreak,
    cleanSince,
    lastProbeUpAt,
    backoffIdx,
    balancedBackoffIdx,
    rttWindow,
    baselineRttMs,
    lastCandidatePairId,
    shedCount,
    recoveryCount,
    lanStreak,
  };
}

// ---------------------------------------------------------------------------
// Legacy 3-tier compatibility exports (kept for any external callers)
// ---------------------------------------------------------------------------
export interface TierState {
  tier: LowBandwidthTier;
  degradeStreak: number;
  recoverStreak: number;
}
export const INITIAL_TIER_STATE: TierState = { tier: 'optimal', degradeStreak: 0, recoverStreak: 0 };
export const TIER_HISTORY_SIZE = 4;
export const RECOVER_TICKS = 4;

export interface AveragedMetrics {
  rttMs: number | null;
  lossPercent: number;
  uplinkKbps: number | null;
}

export function classifyMetrics(m: AveragedMetrics): LowBandwidthTier {
  const up = m.uplinkKbps;
  const rtt = m.rttMs;
  if ((up !== null && up < 800) || m.lossPercent > 8 || (rtt !== null && rtt > 250)) return 'critical';
  if ((up !== null && up < 1800) || m.lossPercent > 3 || (rtt !== null && rtt > 120)) return 'moderate';
  return 'optimal';
}

export function computeTier(
  prev: TierState,
  sample: PeerStatsSample | null,
  history: PeerStatsSample[]
): { state: TierState; history: PeerStatsSample[]; averaged: AveragedMetrics | null; sampleTier: LowBandwidthTier } {
  if (!sample) {
    return { state: { ...INITIAL_TIER_STATE }, history: [], averaged: null, sampleTier: 'optimal' };
  }
  const nextHistory = [...history, sample].slice(-TIER_HISTORY_SIZE);
  const averaged: AveragedMetrics = {
    rttMs: sample.rttMs,
    lossPercent: sample.lossPercent,
    uplinkKbps: sample.availableUplinkKbps,
  };
  const sampleTier = classifyMetrics(averaged);
  const stageState = computeNetworkStage(
    { ...INITIAL_STAGE_STATE, stage: prev.tier === 'critical' ? 'survival' : prev.tier === 'moderate' ? 'balanced' : 'optimal', warmupTicks: WARMUP_TICKS + 1 },
    sample,
    sample.timestamp || Date.now()
  );
  return {
    state: { tier: stageToLegacyTier(stageState.stage), degradeStreak: stageState.degradeStreak, recoverStreak: 0 },
    history: nextHistory,
    averaged,
    sampleTier,
  };
}
