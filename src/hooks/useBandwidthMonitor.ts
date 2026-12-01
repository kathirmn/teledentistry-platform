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
import { pausedFeedsForTier, worseTier } from '@/lib/webrtc/sender-params';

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
  applySenderTier?: (tier: LowBandwidthTier) => void;
  /** Tier reported by the remote side (useWebRTC().remoteTier); the sender follows the worse of both. */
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

export function useBandwidthMonitor({ getPeerConnections, applySenderTier, remoteTier = 'optimal', onTierChange, socket }: UseBandwidthMonitorProps) {
  const [metrics, setMetrics] = useState<LiveMetrics | null>(null);
  const [localTier, setLocalTier] = useState<LowBandwidthTier>('optimal');
  const [forcedTier, setForcedTierState] = useState<LowBandwidthTier | null>(null);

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

  const effectiveTier = useMemo(() => worseTier(forcedTier ?? localTier, remoteTier), [forcedTier, localTier, remoteTier]);

  // Apply encoder parameters whenever the effective tier changes (also covers remote + manual overrides)
  useEffect(() => {
    cbRef.current.applySenderTier?.(effectiveTier);
  }, [effectiveTier]);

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
          setMetrics(null);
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
          rttMs: result.averaged?.rttMs ?? merged.rttMs,
          packetLossPercent: result.averaged?.lossPercent ?? merged.lossPercent,
          uplinkKbps: result.averaged?.uplinkKbps ?? null,
          sentKbps: merged.sentKbps,
          fps: merged.fps,
          qualityLimitationReason: merged.qualityLimitationReason,
        };
        setMetrics(live);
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
      setForcedTierState(tier);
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

  /** Per-feed "Paused for bandwidth" flags (webcam, senior-cam and mobile are halted in the critical tier). */
  const pausedFeeds: Record<VideoFeedType, boolean> = useMemo(() => pausedFeedsForTier(effectiveTier), [effectiveTier]);

  return {
    /** Legacy shape for LowBandwidthBanner; zeros while `metrics` is null */
    stats,
    /** null when no peer connection is connected: show "no data" instead of numbers */
    metrics,
    /** Tier measured/forced on this side */
    activeTier: forcedTier ?? localTier,
    /** Worse of local and remote tier: what the encoders actually run at */
    effectiveTier,
    forcedTier,
    setForcedTier,
    toggleForcedLowBandwidth,
    pausedFeeds,
    /** Alias kept for old call sites */
    applyTierToTracks: applySenderTier,
  };
}
