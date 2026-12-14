'use client';

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import type { Socket } from 'socket.io-client';
import type { CoreFeedType, LowBandwidthTier, NetworkHealthStats, NetworkStage, ParticipantRole, VideoFeedType } from '@/lib/webrtc-types';
import type { LowBandwidthStatePayload, QosTelemetryPayload } from '@/lib/protocol';
import {
  INITIAL_STAGE_STATE,
  computeNetworkStage,
  mergeSamples,
  parseStatsReport,
  type NetworkStageState,
  type PeerStatsSample,
  type StatsSnapshot,
} from '@/lib/webrtc/stats';
import {
  INITIAL_CPU_STATE,
  legacyTierToStage,
  nextCpuState,
  pausedFeedsForStage,
  resolveCoreFeed,
  stageToLegacyTier,
  type CpuState,
  type CpuStep,
} from '@/lib/webrtc/sender-params';

export { computeNetworkStage, computeTier, parseStatsReport, mergeSamples } from '@/lib/webrtc/stats';
export type { NetworkStageState, PeerStatsSample, StatsSnapshot, TierState } from '@/lib/webrtc/stats';

export const STATS_POLL_MS = 2000;
export const QOS_TELEMETRY_MS = 10_000;
const EMERGENCY_LOSS_PCT = 10;
const EMERGENCY_LOSS_TICKS = 3;

export interface MonitorPeerSource {
  peerId: string;
  role: ParticipantRole;
  pc: RTCPeerConnection;
  isObserver?: boolean;
  isFloorGrid?: boolean;
}

export interface SenderApplyOptions {
  coreFeed: CoreFeedType;
  hasDedicatedExamCam: boolean;
  resumedFeeds: Set<VideoFeedType>;
  requestedPauses: VideoFeedType[];
}

export interface UseBandwidthMonitorProps {
  getPeerConnections: () => MonitorPeerSource[];
  applySenderTier?: (stage: NetworkStage | LowBandwidthTier, cpuStep?: CpuStep, options?: SenderApplyOptions) => void;
  hasIntraoral?: boolean;
  hasMobile?: boolean;
  lanUltraHdEnabled?: boolean;
  remotePausedFeeds?: Partial<Record<VideoFeedType, boolean>>;
  remoteRequestedPauses?: VideoFeedType[];
  remoteRecvLossPct?: number;
  onTierChange?: (tier: LowBandwidthTier) => void;
  onStageChange?: (payload: LowBandwidthStatePayload) => void;
  onRequestResumeFeed?: (feed: VideoFeedType) => void;
  socket?: Socket | null;
  webcamStream?: MediaStream | null;
  intraoralStream?: MediaStream | null;
}

export interface LiveMetrics {
  rttMs: number | null;
  packetLossPercent: number;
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
  activeStage: 'optimal',
  coreFeed: 'intraoral',
  forcedLowBandwidth: false,
};

const roundOrNull = (v: number | null): number | null => (v === null || !Number.isFinite(v) ? v : Math.round(v));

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

export function useBandwidthMonitor({
  getPeerConnections,
  applySenderTier,
  hasIntraoral = false,
  hasMobile = false,
  lanUltraHdEnabled = false,
  remotePausedFeeds,
  remoteRequestedPauses,
  remoteRecvLossPct = 0,
  onTierChange,
  onStageChange,
  onRequestResumeFeed,
  socket,
}: UseBandwidthMonitorProps) {
  const [metrics, setMetrics] = useState<LiveMetrics | null>(null);
  const [localStage, setLocalStage] = useState<NetworkStage>('optimal');
  const [forcedStage, setForcedStage_] = useState<NetworkStage | null>(null);
  const [cpuStep, setCpuStep] = useState<CpuStep>(0);
  const [resumedFeeds, setResumedFeeds] = useState<Set<VideoFeedType>>(() => new Set());
  const [emergencyClearedAt, setEmergencyClearedAt] = useState<number | null>(null);

  const coreFeed = useMemo(() => resolveCoreFeed({ hasIntraoral, hasMobile }), [hasIntraoral, hasMobile]);
  const hasDedicatedExamCam = hasIntraoral || hasMobile;

  const cpuStateRef = useRef<CpuState>({ ...INITIAL_CPU_STATE });
  const stageStateRef = useRef<NetworkStageState>({ ...INITIAL_STAGE_STATE });
  const snapshotsRef = useRef<Map<string, StatsSnapshot>>(new Map());
  const forcedStageRef = useRef<NetworkStage | null>(null);
  const localStageRef = useRef<NetworkStage>('optimal');
  const handoverPendingRef = useRef(false);
  const emergencyLossTicksRef = useRef(0);
  const lastTelemetryRef = useRef(0);
  const polling = useRef(false);
  const remoteRecvLossRef = useRef(remoteRecvLossPct);
  remoteRecvLossRef.current = remoteRecvLossPct;
  const lanUltraRef = useRef(lanUltraHdEnabled);
  lanUltraRef.current = lanUltraHdEnabled;

  const cbRef = useRef({ getPeerConnections, applySenderTier, onTierChange, onStageChange, onRequestResumeFeed, socket });
  cbRef.current = { getPeerConnections, applySenderTier, onTierChange, onStageChange, onRequestResumeFeed, socket };

  const effectiveStage: NetworkStage = forcedStage ?? localStage;
  const effectiveTier: LowBandwidthTier = stageToLegacyTier(effectiveStage);

  const requestedPausesKey = (remoteRequestedPauses ?? []).join(',');
  const resumedKey = Array.from(resumedFeeds).sort().join(',');

  // Apply encoder parameters whenever stage, cpuStep, coreFeed, resumedFeeds, or remoteRequestedPauses changes
  useEffect(() => {
    cbRef.current.applySenderTier?.(effectiveStage, cpuStep, {
      coreFeed,
      hasDedicatedExamCam,
      resumedFeeds,
      requestedPauses: remoteRequestedPauses ?? [],
    });
  }, [effectiveStage, cpuStep, coreFeed, hasDedicatedExamCam, resumedKey, requestedPausesKey, resumedFeeds, remoteRequestedPauses]);

  const emitStageState = useCallback(
    (stage: NetworkStage, maxInboundLoss = 0) => {
      const tier = stageToLegacyTier(stage);
      const localPaused = pausedFeedsForStage(stage, { coreFeed, hasDedicatedExamCam, resumedFeeds });
      const requested: VideoFeedType[] = [];
      if (stage === 'shed-2' || maxInboundLoss > 6) requested.push('senior-cam');
      if (stage === 'survival') {
        if (!requested.includes('senior-cam')) requested.push('senior-cam');
        if (coreFeed !== 'mobile') requested.push('mobile');
      }
      cbRef.current.onTierChange?.(tier);
      cbRef.current.onStageChange?.({
        tier,
        stage,
        pausedFeeds: localPaused,
        requestedPauses: requested,
        coreFeed,
        ...(maxInboundLoss > 0 ? { recvLoss: { inbound: maxInboundLoss } } : {}),
      });
    },
    [coreFeed, hasDedicatedExamCam, resumedFeeds]
  );

  const commitLocalStage = useCallback(
    (stage: NetworkStage, maxInboundLoss = 0) => {
      if (stage === localStageRef.current) return;
      localStageRef.current = stage;
      setLocalStage(stage);
      emitStageState(stage, maxInboundLoss);
    },
    [emitStageState]
  );

  const notifyNetworkHandover = useCallback(() => {
    handoverPendingRef.current = true;
  }, []);

  const resumeFeed = useCallback(
    (feed: VideoFeedType) => {
      setResumedFeeds((prev) => {
        const next = new Set(prev);
        next.add(feed);
        return next;
      });
      cbRef.current.onRequestResumeFeed?.(feed);
    },
    []
  );

  useEffect(() => {
    const tick = async () => {
      if (polling.current) return;
      polling.current = true;
      try {
        const peers = cbRef.current.getPeerConnections().filter((p) => {
          if (p.isObserver || p.isFloorGrid) return false;
          const st = p.pc.iceConnectionState;
          return st === 'connected' || st === 'completed';
        });

        const alive = new Set(peers.map((p) => p.peerId));
        snapshotsRef.current.forEach((_v, k) => {
          if (!alive.has(k)) snapshotsRef.current.delete(k);
        });

        if (peers.length === 0) {
          stageStateRef.current = { ...INITIAL_STAGE_STATE };
          setMetrics((m) => (m === null ? m : null));
          cpuStateRef.current = { ...INITIAL_CPU_STATE };
          setCpuStep(0);
          emergencyLossTicksRef.current = 0;
          if (!forcedStageRef.current) commitLocalStage('optimal', 0);
          return;
        }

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

        const now = Date.now();
        const handoverReset = handoverPendingRef.current;
        handoverPendingRef.current = false;

        const nextStageState = computeNetworkStage(stageStateRef.current, merged, now, {
          handoverReset,
          remoteRecvLossPct: remoteRecvLossRef.current,
          lanUltraHdEnabled: lanUltraRef.current,
        });
        stageStateRef.current = nextStageState;

        // Emergency safety valve: if manual Resume causes >10% loss on core for 6s, re-protect audio/intraoral
        if (merged.lossPercent > EMERGENCY_LOSS_PCT) {
          emergencyLossTicksRef.current += 1;
          if (emergencyLossTicksRef.current >= EMERGENCY_LOSS_TICKS) {
            emergencyLossTicksRef.current = 0;
            setResumedFeeds((prev) => {
              if (prev.size === 0) return prev;
              setEmergencyClearedAt(now);
              return new Set();
            });
          }
        } else {
          emergencyLossTicksRef.current = 0;
        }

        const live: LiveMetrics = {
          rttMs: roundOrNull(merged.rttMs),
          packetLossPercent: Math.round(merged.lossPercent * 10) / 10,
          uplinkKbps: roundOrNull(merged.availableUplinkKbps),
          sentKbps: merged.sentKbps,
          fps: merged.fps,
          qualityLimitationReason: merged.qualityLimitationReason,
        };
        setMetrics((prev) => (prev && sameMetrics(prev, live) ? prev : live));

        const cpuReason = parsed.some((x) => x?.cpuLimited) ? 'cpu' : merged.qualityLimitationReason === 'none' ? 'none' : 'other';
        const cpuNext = nextCpuState(cpuStateRef.current, cpuReason, now);
        cpuStateRef.current = cpuNext;
        setCpuStep(cpuNext.step);

        if (!forcedStageRef.current) commitLocalStage(nextStageState.stage, merged.maxInboundLossPercent ?? 0);

        const sock = cbRef.current.socket;
        if (sock?.connected && now - lastTelemetryRef.current >= QOS_TELEMETRY_MS) {
          lastTelemetryRef.current = now;
          const clamp = (v: number, max: number) => (Number.isFinite(v) ? Math.min(max, Math.max(0, v)) : 0);
          const activeSt = forcedStageRef.current ?? nextStageState.stage;
          const payload: QosTelemetryPayload = {
            rttMs: clamp(live.rttMs ?? 0, 1e6),
            packetLossPercent: clamp(live.packetLossPercent, 100),
            uplinkKbps: clamp(live.uplinkKbps ?? live.sentKbps, 1e7),
            tier: stageToLegacyTier(activeSt),
            stage: activeSt,
            shedCount: nextStageState.shedCount,
            recoveryCount: nextStageState.recoveryCount,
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
  }, [commitLocalStage]);

  const setForcedStage = useCallback(
    (stage: NetworkStage | null) => {
      forcedStageRef.current = stage;
      setForcedStage_(stage);
      if (stage) {
        localStageRef.current = stage;
        setLocalStage(stage);
        emitStageState(stage);
      } else {
        stageStateRef.current = { ...INITIAL_STAGE_STATE };
        localStageRef.current = 'optimal';
        setLocalStage('optimal');
        setResumedFeeds(new Set());
        emitStageState('optimal');
      }
    },
    [emitStageState]
  );

  const setForcedTier = useCallback(
    (tier: LowBandwidthTier | null) => {
      setForcedStage(tier ? legacyTierToStage(tier) : null);
    },
    [setForcedStage]
  );

  const toggleForcedLowBandwidth = useCallback(
    () => setForcedStage(forcedStageRef.current ? null : 'survival'),
    [setForcedStage]
  );

  const stats: NetworkHealthStats = useMemo(
    () =>
      metrics
        ? {
            rttMs: metrics.rttMs ?? 0,
            packetLossPercent: metrics.packetLossPercent,
            currentUplinkKbps: metrics.uplinkKbps ?? metrics.sentKbps,
            activeTier: effectiveTier,
            activeStage: effectiveStage,
            coreFeed,
            forcedLowBandwidth: forcedStage !== null,
          }
        : {
            ...DEFAULT_STATS,
            activeTier: effectiveTier,
            activeStage: effectiveStage,
            coreFeed,
            forcedLowBandwidth: forcedStage !== null,
          },
    [metrics, effectiveTier, effectiveStage, coreFeed, forcedStage]
  );

  const pausedFeeds: Record<VideoFeedType, boolean> = useMemo(() => {
    const local = pausedFeedsForStage(effectiveStage, { coreFeed, hasDedicatedExamCam, resumedFeeds });
    return {
      intraoral: false, // Protected Core is never bandwidth-paused
      webcam: local.webcam || (Boolean(remotePausedFeeds?.webcam) && !resumedFeeds.has('webcam')),
      'senior-cam': local['senior-cam'] || (Boolean(remotePausedFeeds?.['senior-cam']) && !resumedFeeds.has('senior-cam')),
      mobile: coreFeed === 'mobile' ? false : local.mobile || (Boolean(remotePausedFeeds?.mobile) && !resumedFeeds.has('mobile')),
    };
  }, [effectiveStage, coreFeed, hasDedicatedExamCam, resumedFeeds, remotePausedFeeds]);

  return {
    stats,
    metrics,
    activeTier: effectiveTier,
    effectiveTier,
    activeStage: effectiveStage,
    coreFeed,
    cpuStep,
    forcedTier: forcedStage ? stageToLegacyTier(forcedStage) : null,
    forcedStage,
    setForcedTier,
    setForcedStage,
    toggleForcedLowBandwidth,
    pausedFeeds,
    resumedFeeds,
    resumeFeed,
    emergencyClearedAt,
    notifyNetworkHandover,
    shedCount: stageStateRef.current.shedCount,
    recoveryCount: stageStateRef.current.recoveryCount,
    applyTierToTracks: applySenderTier,
  };
}
