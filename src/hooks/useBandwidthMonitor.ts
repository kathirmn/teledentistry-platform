'use client';

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import type { Socket } from 'socket.io-client';
import type { LowBandwidthTier, NetworkHealthStats, ParticipantRole, VideoFeedType } from '@/lib/webrtc-types';
import type { QosTelemetryPayload } from '@/lib/protocol';
import {
  INITIAL_TIER_STATE,
  computeTier,
  mergeSamples,
  parseStatsReport,
  type PeerStatsSample,
  type StatsSnapshot,
  type TierState,
} from '@/lib/webrtc/stats';
import { INITIAL_CPU_STATE, nextCpuState, pausedFeedsForTier, type CpuState, type CpuStep } from '@/lib/webrtc/sender-params';

// Pure helpers re-exported for unit tests / other modules
export { computeTier, parseStatsReport, mergeSamples } from '@/lib/webrtc/stats';
export type { PeerStatsSample, StatsSnapshot, TierState } from '@/lib/webrtc/stats';

export const STATS_POLL_MS = 2000;
export const QOS_TELEMETRY_MS = 10_000;
/** Ignore the bandwidth-estimator value for the first ticks after a PC connects: GCC starts at ~300 kbps and ramps up. */
const UPLINK_WARMUP_TICKS = 4;
/** An estimate is only meaningful while we actually send video. */
const MIN_SENT_KBPS_FOR_UPLINK = 40;

export interface MonitorPeerSource {
  peerId: string;
  role: ParticipantRole;
  pc: RTCPeerConnection;
}

export interface UseBandwidthMonitorProps {
  /** From useWebRTC().getPeerConnections */
  getPeerConnections: () => MonitorPeerSource[];
  /** From useWebRTC().applySenderTier: called whenever the effective tier changes. */
  applySenderTier?: (tier: LowBandwidthTier, cpuStep?: CpuStep) => void;
  /**
   * Tier reported by the remote side (useWebRTC().remoteTier). Informational only: a peer's tier describes ITS uplink.
   * Our encoders follow our own uplink; a slow receiver is already handled by our congestion controller (transport-cc
   * feedback covers the whole path), so mirroring the remote tier would only drag a healthy side down with it.
   */
  remoteTier?: LowBandwidthTier;
  /** Called with the LOCAL measured/forced tier only (wire to broadcastTier). */
  onTierChange?: (tier: LowBandwidthTier) => void;
  /** Socket used to emit qos-telemetry (~every 10 s). */
  socket?: Socket | null;
  /** Legacy props, ignored (kept so older call sites still type-check). */
  webcamStream?: MediaStream | null;
  intraoralStream?: MediaStream | null;
}

export interface LiveMetrics {
  rttMs: number | null;
  packetLossPercent: number;
  /** availableOutgoingBitrate when sending, else null */
  uplinkKbps: number | null;
  sentKbps: number;
  fps: number | null;
  qualityLimitationReason: string;
}

const DEFAULT_STATS: NetworkHealthStats = {
  rttMs: 0,
  packetLossPercent: 0,
  currentUplinkKbps: 0,
  activeTier: 'optimal',
  forcedLowBandwidth: false,
};

const roundOrNull = (v: number | null): number | null => (v === null || !Number.isFinite(v) ? v : Math.round(v));

/** Display values are rounded, so tiny jitter must not re-render the room every 2 s. */
function sameMetrics(a: LiveMetrics, b: LiveMetrics): boolean {
  return (
    a.rttMs === b.rttMs &&
    a.packetLossPercent === b.packetLossPercent &&
    a.uplinkKbps === b.uplinkKbps &&
    a.sentKbps === b.sentKbps &&
    a.fps === b.fps &&
    a.qualityLimitationReason === b.qualityLimitationReason
  );
}

export function useBandwidthMonitor({ getPeerConnections, applySenderTier, remoteTier = 'optimal', onTierChange, socket }: UseBandwidthMonitorProps) {
  const [metrics, setMetrics] = useState<LiveMetrics | null>(null);
  const [localTier, setLocalTier] = useState<LowBandwidthTier>('optimal');
  const [forcedTier, setForcedTier_] = useState<LowBandwidthTier | null>(null);
  const [cpuStep, setCpuStep] = useState<CpuStep>(0);
  const cpuStateRef = useRef<CpuState>({ ...INITIAL_CPU_STATE });

  const cbRef = useRef({ getPeerConnections, applySenderTier, onTierChange, socket });
  cbRef.current = { getPeerConnections, applySenderTier, onTierChange, socket };

  const tierStateRef = useRef<TierState>({ ...INITIAL_TIER_STATE });
  const historyRef = useRef<PeerStatsSample[]>([]);
  const snapshotsRef = useRef<Map<string, StatsSnapshot>>(new Map());
  const connectedTicksRef = useRef(0);
  const forcedRef = useRef<LowBandwidthTier | null>(null);
  const localTierRef = useRef<LowBandwidthTier>('optimal');
  const lastTelemetryRef = useRef(0);
  const polling = useRef(false);

  // What our encoders run at: the manual override, else our own measured uplink tier.
  const effectiveTier: LowBandwidthTier = forcedTier ?? localTier;
  void remoteTier;

  // Apply encoder parameters whenever the effective tier changes (also covers remote + manual overrides)
  useEffect(() => {
    cbRef.current.applySenderTier?.(effectiveTier, cpuStep);
  }, [effectiveTier, cpuStep]);

  const commitLocalTier = useCallback((tier: LowBandwidthTier) => {
    if (tier === localTierRef.current) return;
    localTierRef.current = tier;
    setLocalTier(tier);
    cbRef.current.onTierChange?.(tier);
  }, []);

  useEffect(() => {
    const tick = async () => {
      if (polling.current) return;
      polling.current = true;
      try {
        const peers = cbRef.current.getPeerConnections().filter((p) => {
          const st = p.pc.iceConnectionState;
          return st === 'connected' || st === 'completed';
        });

        // Forget snapshots of PCs that vanished
        const alive = new Set(peers.map((p) => p.peerId));
        snapshotsRef.current.forEach((_v, k) => {
          if (!alive.has(k)) snapshotsRef.current.delete(k);
        });

        if (peers.length === 0) {
          connectedTicksRef.current = 0;
          historyRef.current = [];
          tierStateRef.current = { ...INITIAL_TIER_STATE };
          setMetrics((m) => (m === null ? m : null));
          cpuStateRef.current = { ...INITIAL_CPU_STATE };
          setCpuStep(0);
          if (!forcedRef.current) commitLocalTier('optimal');
          return;
        }
        connectedTicksRef.current += 1;

        const parsed = await Promise.all(
          peers.map(async (p) => {
            try {
              const report = await p.pc.getStats();
              const { sample, snapshot } = parseStatsReport(report, snapshotsRef.current.get(p.peerId) ?? null);
              snapshotsRef.current.set(p.peerId, snapshot);
              return sample;
            } catch {
              return null;
            }
          })
        );
        const merged = mergeSamples(parsed.filter((s): s is PeerStatsSample => s !== null));
        if (!merged) return;

        const uplinkReliable = connectedTicksRef.current > UPLINK_WARMUP_TICKS && merged.sentKbps >= MIN_SENT_KBPS_FOR_UPLINK;
        const sample: PeerStatsSample = { ...merged, availableUplinkKbps: uplinkReliable ? merged.availableUplinkKbps : null };

        const result = computeTier(tierStateRef.current, sample, historyRef.current);
        tierStateRef.current = result.state;
        historyRef.current = result.history;

        const live: LiveMetrics = {
          rttMs: roundOrNull(result.averaged?.rttMs ?? merged.rttMs),
          packetLossPercent: Math.round((result.averaged?.lossPercent ?? merged.lossPercent) * 10) / 10,
          uplinkKbps: roundOrNull(result.averaged?.uplinkKbps ?? null),
          sentKbps: merged.sentKbps,
          fps: merged.fps,
          qualityLimitationReason: merged.qualityLimitationReason,
        };
        setMetrics((prev) => (prev && sameMetrics(prev, live) ? prev : live));
        const cpuReason = parsed.some((x) => x?.cpuLimited) ? 'cpu' : merged.qualityLimitationReason === 'none' ? 'none' : 'other';
        const cpuNext = nextCpuState(cpuStateRef.current, cpuReason, Date.now());
        cpuStateRef.current = cpuNext;
        setCpuStep(cpuNext.step);
        if (!forcedRef.current) commitLocalTier(result.state.tier);

        const now = Date.now();
        const sock = cbRef.current.socket;
        if (sock?.connected && now - lastTelemetryRef.current >= QOS_TELEMETRY_MS) {
          lastTelemetryRef.current = now;
          // The server's zod schema silently drops (and strikes) non-finite / out-of-range numbers
          const clamp = (v: number, max: number) => (Number.isFinite(v) ? Math.min(max, Math.max(0, v)) : 0);
          const payload: QosTelemetryPayload = {
            rttMs: clamp(live.rttMs ?? 0, 1e6),
            packetLossPercent: clamp(live.packetLossPercent, 100),
            uplinkKbps: clamp(live.uplinkKbps ?? live.sentKbps, 1e7),
            tier: forcedRef.current ?? result.state.tier,
            qualityLimitationReason: live.qualityLimitationReason,
            ...(live.fps !== null && Number.isFinite(live.fps) ? { fps: clamp(live.fps, 1000) } : {}),
          };
          sock.emit('qos-telemetry', payload);
        }
      } finally {
        polling.current = false;
      }
    };

    const id = setInterval(() => void tick(), STATS_POLL_MS);
    return () => clearInterval(id);
  }, [commitLocalTier]);

  /** null clears the override and resumes automatic tiering. */
  const setForcedTier = useCallback(
    (tier: LowBandwidthTier | null) => {
      forcedRef.current = tier;
      setForcedTier_(tier);
      if (tier) {
        localTierRef.current = tier;
        setLocalTier(tier);
        cbRef.current.onTierChange?.(tier);
      } else {
        tierStateRef.current = { ...INITIAL_TIER_STATE };
        historyRef.current = [];
        localTierRef.current = 'optimal';
        setLocalTier('optimal');
        cbRef.current.onTierChange?.('optimal');
      }
    },
    []
  );

  const toggleForcedLowBandwidth = useCallback(() => setForcedTier(forcedRef.current ? null : 'critical'), [setForcedTier]);

  const stats: NetworkHealthStats = useMemo(
    () =>
      metrics
        ? {
            rttMs: metrics.rttMs ?? 0,
            packetLossPercent: metrics.packetLossPercent,
            currentUplinkKbps: metrics.uplinkKbps ?? metrics.sentKbps,
            activeTier: forcedTier ?? localTier,
            forcedLowBandwidth: forcedTier !== null,
          }
        : { ...DEFAULT_STATS, activeTier: forcedTier ?? localTier, forcedLowBandwidth: forcedTier !== null },
    [metrics, forcedTier, localTier]
  );

  /** Per-feed "Paused for bandwidth" flags. No profile pauses a feed any more (weak tiers shrink faces instead). */
  const pausedFeeds: Record<VideoFeedType, boolean> = useMemo(() => pausedFeedsForTier(effectiveTier), [effectiveTier]);

  return {
    /** Legacy shape for LowBandwidthBanner; zeros while `metrics` is null */
    stats,
    /** null when no peer connection is connected: show "no data" instead of numbers */
    metrics,
    /** Tier measured/forced on this side */
    activeTier: forcedTier ?? localTier,
    /** What the encoders actually run at (forced override, else the locally measured tier) */
    effectiveTier,
    /** CPU-adaptive step currently applied on top of the tier (0 = none) */
    cpuStep,
    forcedTier,
    setForcedTier,
    toggleForcedLowBandwidth,
    pausedFeeds,
    /** Alias kept for old call sites */
    applyTierToTracks: applySenderTier,
  };
}
