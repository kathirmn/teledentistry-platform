'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { AnimatePresence, m } from 'framer-motion';
import { SPRING_PANEL } from '@/lib/motion';
import { io, Socket } from 'socket.io-client';
import {
  BatteryLow,
  Camera,
  Flashlight,
  FlashlightOff,
  FlipHorizontal,
  Focus,
  Mic,
  MicOff,
  QrCode,
  ScanLine,
  SlidersHorizontal,
  Sun,
  Wifi,
  WifiOff,
  X,
  ZoomIn,
} from 'lucide-react';
import { ROOM_ID_PATTERN, type JoinErrorPayload, type MobileDeviceStatusPayload } from '@/lib/protocol';
import { ApiError, clearRoomToken, fetchIceServers, readRoomToken, redeemPairing, storeRoomToken } from '@/lib/lobby-api';
import { classifyMediaError, type MediaErrorInfo } from '@/lib/media-errors';
import { HardwareFixCard } from '@/components/ui/HardwareFixCard';
import { ConsentNotice } from '@/components/ui/ConsentNotice';
import { useToast } from '@/components/ui/Toast';
import {
  applyAudioTierToSender,
  applyObserverAudioParams,
  applyObserverTierToSender,
  applyTierToSender,
  INITIAL_CPU_STATE,
  legacyTierToStage,
  nextCpuState,
  setContentHintForFeed,
  stageToLegacyTier,
  type CpuState,
  type CpuStep,
} from '@/lib/webrtc/sender-params';
import { computeNetworkStage, INITIAL_STAGE_STATE, mergeSamples, parseStatsReport, type NetworkStageState, type StatsSnapshot } from '@/lib/webrtc/stats';
import { mungeSdpForCodecsAndAudio, sortAudioCodecsByPreference, sortCodecsByPreference } from '@/lib/webrtc/sdp';
import { PEER_CONNECTION_DEFAULTS } from '@/lib/webrtc/rtc-config';
import type { CoreFeedType, LowBandwidthTier, NetworkStage, VideoFeedType } from '@/lib/webrtc-types';

type Phase = 'init' | 'unpaired' | 'ready' | 'revoked';
type FocusMode = 'continuous' | 'manual';

interface RangeCap { min: number; max: number; step?: number }
interface ExtCaps {
  torch?: boolean;
  zoom?: RangeCap;
  exposureCompensation?: RangeCap;
  focusMode?: string[];
}
interface BatteryManagerLike extends EventTarget { level: number; charging: boolean }
interface WakeLockSentinelLike extends EventTarget { release: () => Promise<void> }

const FALLBACK_ICE: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
const STATUS_INTERVAL_MS = 60_000;
const LOW_BATTERY = 0.2;

// Pairing tokens are single-use: de-duplicate redemption across React StrictMode double effects.
const redeemInFlight = new Map<string, ReturnType<typeof redeemPairing>>();

export default function MobileCompanionPage() {
  const params = useParams();
  const roomId = String((params as { roomId?: string }).roomId ?? '').toUpperCase();
  const toast = useToast();

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const tokenRef = useRef<string | null>(null);
  const joinedRef = useRef(false); // per-connection: reset on every (re)connect/disconnect
  const intentionalDisconnectRef = useRef(false);
  const peerConnections = useRef<Map<string, RTCPeerConnection>>(new Map());
  const observerPcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const observerIceQueueRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const iceCandidatesQueue = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const rtcConfigRef = useRef<RTCConfiguration>({ iceServers: FALLBACK_ICE, ...PEER_CONNECTION_DEFAULTS });
  const iceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const batteryRef = useRef<BatteryManagerLike | null>(null);
  const wakeActiveRef = useRef(false);
  const lowBatteryWarned = useRef(false);
  const camSeq = useRef(0);
  const stageRef = useRef<NetworkStage>('optimal');
  const stageStateRef = useRef<NetworkStageState>({ ...INITIAL_STAGE_STATE });
  const snapshotsRef = useRef<Map<string, StatsSnapshot>>(new Map());
  const coreFeedRef = useRef<CoreFeedType>('intraoral');
  const requestedPauseRef = useRef(false);
  const manualResumedRef = useRef(false);
  const cpuStepRef = useRef<CpuStep>(0);
  const cpuStateRef = useRef<CpuState>({ ...INITIAL_CPU_STATE });
  const pointers = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStart = useRef<{ dist: number; zoom: number } | null>(null);

  const [phase, setPhase] = useState<Phase>('init');
  const [isConnected, setIsConnected] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [isTorchOn, setIsTorchOn] = useState(false);
  const [caps, setCaps] = useState<ExtCaps>({});
  const [zoom, setZoom] = useState(1);
  const [exposure, setExposure] = useState(0);
  const [focusMode, setFocusMode] = useState<FocusMode>('continuous');
  const [isAssistantAudioEnabled, setIsAssistantAudioEnabled] = useState(false);
  const [videoStatus, setVideoStatus] = useState('Preparing...');
  const [camError, setCamError] = useState<MediaErrorInfo | null>(null);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [wakeLockSupported, setWakeLockSupported] = useState(true);
  const [battery, setBattery] = useState<{ level: number; charging: boolean } | null>(null);
  const [showControls, setShowControls] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [micToast, setMicToast] = useState<string | null>(null);
  const [focusReticle, setFocusReticle] = useState<{ x: number; y: number; key: number } | null>(null);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
    };
  }, []);
  const [revokedMsg, setRevokedMsg] = useState('');
  const [retryNonce, setRetryNonce] = useState(0);

  // The companion is a camera viewfinder: always render in the dark theme.
  useEffect(() => {
    const root = document.documentElement;
    const prev = root.getAttribute('data-theme');
    root.setAttribute('data-theme', 'surgical-dark');
    root.classList.add('dark');
    return () => { if (prev) root.setAttribute('data-theme', prev); };
  }, []);

  // ---------------------------------------------------------------------
  // Auth: redeem ?pt= or reuse stored token
  // ---------------------------------------------------------------------
  useEffect(() => {
    if (!ROOM_ID_PATTERN.test(roomId)) { setPhase('unpaired'); return; }
    let cancelled = false;
    const url = new URL(window.location.href);
    const pt = url.searchParams.get('pt');

    const strip = () => {
      url.searchParams.delete('pt');
      try { window.history.replaceState(null, '', url.pathname + (url.search ? url.search : '') + url.hash); } catch { /* ignore */ }
    };

    (async () => {
      if (pt) {
        const key = `${roomId}:${pt}`;
        let p = redeemInFlight.get(key);
        if (!p) { p = redeemPairing(roomId, pt); redeemInFlight.set(key, p); }
        try {
          const res = await p;
          storeRoomToken(roomId, res.token);
          tokenRef.current = res.token;
          strip();
          if (!cancelled) setPhase('ready');
          return;
        } catch (err) {
          strip();
          const existing = readRoomToken(roomId);
          if (existing) { tokenRef.current = existing; if (!cancelled) setPhase('ready'); return; }
          if (!cancelled) {
            setRevokedMsg(err instanceof ApiError && err.status !== 0 ? 'This QR code was already used or has expired.' : 'Could not reach the server to pair.');
            setPhase('unpaired');
          }
          return;
        }
      }
      const stored = readRoomToken(roomId);
      if (stored) { tokenRef.current = stored; setPhase('ready'); }
      else setPhase('unpaired');
    })();
    return () => { cancelled = true; };
  }, [roomId]);

  // ---------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------
  const stopCamera = useCallback(() => {
    camSeq.current++;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const closeAllPeers = useCallback(() => {
    peerConnections.current.forEach((pc) => { try { pc.close(); } catch { /* ignore */ } });
    peerConnections.current.clear();
    observerPcsRef.current.forEach((pc) => { try { pc.close(); } catch { /* ignore */ } });
    observerPcsRef.current.clear();
    observerIceQueueRef.current.clear();
    iceCandidatesQueue.current.clear();
  }, []);

  const releaseWakeLock = useCallback(async () => {
    const wl = wakeLockRef.current;
    wakeLockRef.current = null;
    wakeActiveRef.current = false;
    setWakeLockActive(false);
    try { await wl?.release(); } catch { /* ignore */ }
  }, []);

  const emitDeviceStatus = useCallback(() => {
    const s = socketRef.current;
    if (!s?.connected || !joinedRef.current) return;
    const b = batteryRef.current;
    const payload: MobileDeviceStatusPayload = {
      batteryLevel: b ? b.level : null,
      charging: b ? b.charging : null,
      wakeLockActive: wakeActiveRef.current,
    };
    s.emit('mobile-device-status', payload);
  }, []);

  const handleRevoked = useCallback((message: string) => {
    intentionalDisconnectRef.current = true;
    stopCamera();
    closeAllPeers();
    void releaseWakeLock();
    clearRoomToken(roomId);
    tokenRef.current = null;
    socketRef.current?.disconnect();
    setIsConnected(false);
    setRevokedMsg(message);
    setPhase('revoked');
  }, [closeAllPeers, releaseWakeLock, roomId, stopCamera]);

  const acquireWakeLock = useCallback(async () => {
    const nav = navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<WakeLockSentinelLike> } };
    if (!nav.wakeLock) { setWakeLockSupported(false); return; }
    if (wakeLockRef.current) return;
    try {
      const sentinel = await nav.wakeLock.request('screen');
      wakeLockRef.current = sentinel;
      wakeActiveRef.current = true;
      setWakeLockActive(true);
      sentinel.addEventListener('release', () => {
        if (wakeLockRef.current === sentinel) wakeLockRef.current = null;
        wakeActiveRef.current = false;
        setWakeLockActive(false);
        emitDeviceStatus();
      });
      emitDeviceStatus();
    } catch {
      wakeActiveRef.current = false;
      setWakeLockActive(false);
    }
  }, [emitDeviceStatus]);

  const tryJoin = useCallback(() => {
    const s = socketRef.current;
    const token = tokenRef.current;
    if (!s?.connected || !token || !streamRef.current || joinedRef.current) return;
    joinedRef.current = true;
    s.emit('join-room', { roomId, token });
  }, [roomId]);

  // ---------------------------------------------------------------------
  // Peer connection helpers
  // ---------------------------------------------------------------------
  const bindTracksToOffer = useCallback(async (pc: RTCPeerConnection) => {
    const stream = streamRef.current;
    if (!stream) return;
    const videoTrack = stream.getVideoTracks()[0];
    const audioTrack = stream.getAudioTracks()[0];
    const transceivers = pc.getTransceivers();
    const videoTransceiver = transceivers.find((t) => t.receiver.track?.kind === 'video' || t.sender.track?.kind === 'video');
    const audioTransceiver = transceivers.find((t) => t.receiver.track?.kind === 'audio' || t.sender.track?.kind === 'audio');

    if (videoTransceiver && videoTrack) {
      videoTransceiver.direction = 'sendonly';
      await videoTransceiver.sender.replaceTrack(videoTrack);
    } else if (videoTrack) {
      pc.addTrack(videoTrack, stream);
    }
    if (audioTransceiver && audioTrack) {
      audioTransceiver.direction = 'sendonly';
      await audioTransceiver.sender.replaceTrack(audioTrack);
    } else if (audioTrack) {
      pc.addTrack(audioTrack, stream);
    }
  }, []);

  const applyObserverTierToPeer = useCallback((pc: RTCPeerConnection, force = false) => {
    const coreFeed = coreFeedRef.current;
    pc.getSenders().forEach((sender) => {
      if (sender.track?.kind === 'video') {
        void applyObserverTierToSender(sender, 'mobile', stageRef.current, { coreFeed, force });
      } else if (sender.track?.kind === 'audio') {
        void applyObserverAudioParams(sender, force);
      }
    });
  }, []);
  const applyTierToPeer = useCallback((pc: RTCPeerConnection, force = false) => {
    const coreFeed = coreFeedRef.current;
    pc.getSenders().forEach((sender) => {
      if (sender.track?.kind === 'video') {
        setContentHintForFeed(sender.track, 'mobile', coreFeed);
        void applyTierToSender(sender, 'mobile', stageRef.current, {
          force,
          cpuStep: cpuStepRef.current,
          coreFeed,
          manuallyResumed: manualResumedRef.current,
          forcePaused: requestedPauseRef.current,
        });
      } else if (sender.track?.kind === 'audio') {
        void applyAudioTierToSender(sender, stageRef.current, force);
      }
    });
  }, []);

  // 2s stats loop: CPU step-down + 5-stage cellular uplink adaptation
  useEffect(() => {
    const id = setInterval(async () => {
      const pcs = Array.from(peerConnections.current.entries()).filter(([, pc]) => pc.connectionState === 'connected');
      if (pcs.length === 0) return;
      let cpu = false;
      let limited = false;
      const samples = await Promise.all(
        pcs.map(async ([pid, pc]) => {
          try {
            const report = await pc.getStats();
            report.forEach((r) => {
              if (r.type === 'outbound-rtp' && (r.kind ?? r.mediaType) === 'video') {
                if (r.qualityLimitationReason === 'cpu') cpu = true;
                else if (r.qualityLimitationReason && r.qualityLimitationReason !== 'none') limited = true;
              }
            });
            const { sample, snapshot } = parseStatsReport(report, snapshotsRef.current.get(pid) ?? null);
            snapshotsRef.current.set(pid, snapshot);
            return sample;
          } catch {
            return null;
          }
        })
      );
      const valid = samples.filter((s): s is NonNullable<typeof s> => s !== null);
      const merged = mergeSamples(valid);
      if (merged) {
        const nextSt = computeNetworkStage(stageStateRef.current, merged, Date.now());
        stageStateRef.current = nextSt;
        if (nextSt.stage !== stageRef.current) {
          stageRef.current = nextSt.stage;
          peerConnections.current.forEach((pc) => applyTierToPeer(pc));
          observerPcsRef.current.forEach((pc) => applyObserverTierToPeer(pc));
          const isPaused = coreFeedRef.current !== 'mobile' && (nextSt.stage === 'survival' || requestedPauseRef.current) && !manualResumedRef.current;
          socketRef.current?.emit('low-bandwidth-state', {
            tier: stageToLegacyTier(nextSt.stage),
            stage: nextSt.stage,
            pausedFeeds: { mobile: isPaused },
          });
        }
      }
      const next = nextCpuState(cpuStateRef.current, cpu ? 'cpu' : limited ? 'other' : 'none', Date.now());
      cpuStateRef.current = next;
      if (next.step !== cpuStepRef.current) {
        cpuStepRef.current = next.step;
        peerConnections.current.forEach((pc) => applyTierToPeer(pc));
      }
    }, 2000);
    return () => clearInterval(id);
  }, [applyObserverTierToPeer, applyTierToPeer]);

  const getOrCreatePeerConnection = useCallback((targetPeerId: string) => {
    const existing = peerConnections.current.get(targetPeerId);
    if (existing && existing.connectionState !== 'closed') return existing;

    const pc = new RTCPeerConnection(rtcConfigRef.current);
    peerConnections.current.set(targetPeerId, pc);

    pc.onicecandidate = (e) => {
      if (e.candidate && socketRef.current) {
        socketRef.current.emit('signal', { targetPeerId, signal: e.candidate, senderRole: 'mobile-cam', streamType: 'mobile' });
      }
    };
    let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        if (disconnectTimer) {
          clearTimeout(disconnectTimer);
          disconnectTimer = null;
        }
        applyTierToPeer(pc, true);
      } else if (pc.iceConnectionState === 'disconnected') {
        if (!disconnectTimer) {
          disconnectTimer = setTimeout(() => {
            disconnectTimer = null;
            if (pc.iceConnectionState === 'disconnected') {
              try { pc.restartIce(); } catch { /* ignore */ }
            }
          }, 2500);
        }
      } else if (pc.iceConnectionState === 'failed') {
        if (disconnectTimer) {
          clearTimeout(disconnectTimer);
          disconnectTimer = null;
        }
        try { pc.restartIce(); } catch { /* ignore */ }
      }
    };
    return pc;
  }, [applyTierToPeer]);

  const applyIceServers = useCallback((servers: RTCIceServer[]) => {
    rtcConfigRef.current = { ...rtcConfigRef.current, iceServers: servers };
    peerConnections.current.forEach((pc) => {
      try {
        pc.setConfiguration({ ...pc.getConfiguration(), iceServers: servers });
        pc.restartIce();
      } catch (err) {
        console.warn('[Mobile WebRTC] setConfiguration failed', err);
      }
    });
  }, []);

  const loadIceServers = useCallback(async () => {
    const token = tokenRef.current;
    if (!token) return;
    try {
      const { iceServers, ttlSeconds } = await fetchIceServers(token);
      if (Array.isArray(iceServers) && iceServers.length > 0) applyIceServers(iceServers);
      if (iceTimerRef.current) clearTimeout(iceTimerRef.current);
      const refreshMs = Math.max(60_000, Math.floor((ttlSeconds || 3600) * 0.8 * 1000));
      iceTimerRef.current = setTimeout(() => { void loadIceServers(); }, refreshMs);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return; // join-error/revocation path handles it
      iceTimerRef.current = setTimeout(() => { void loadIceServers(); }, 30_000);
    }
  }, [applyIceServers]);

  // ---------------------------------------------------------------------
  // Camera
  // ---------------------------------------------------------------------
  const startCamera = useCallback(async (mode: 'environment' | 'user') => {
    const seq = ++camSeq.current;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCamError(null);
    setIsTorchOn(false);
    setVideoStatus('Requesting camera permissions...');

    const audio = isAssistantAudioEnabled
      ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: { ideal: 1 }, sampleRate: { ideal: 48000 } }
      : false;
    const size = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
    try {
      let stream: MediaStream;
      if (mode === 'environment') {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: 'environment' }, ...size }, audio });
        } catch (exactErr) {
          if ((exactErr as DOMException)?.name === 'NotAllowedError') throw exactErr;
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, ...size }, audio });
        }
      } else {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'user' }, ...size }, audio });
      }
      if (seq !== camSeq.current) { stream.getTracks().forEach((t) => t.stop()); return; }

      streamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;

      const track = stream.getVideoTracks()[0];
      try { track.contentHint = 'motion'; } catch { /* unsupported */ }
      track.addEventListener('ended', () => {
        if (seq === camSeq.current) {
          setVideoStatus('Camera stopped');
          toast.toast({ id: 'cam-ended', variant: 'error', title: 'Camera stopped', description: 'Another app may have taken the camera.' });
        }
      });

      const c = (track.getCapabilities ? track.getCapabilities() : {}) as unknown as ExtCaps;
      setCaps({
        torch: Boolean(c.torch),
        zoom: c.zoom && typeof c.zoom.max === 'number' ? c.zoom : undefined,
        exposureCompensation: c.exposureCompensation && typeof c.exposureCompensation.max === 'number' ? c.exposureCompensation : undefined,
        focusMode: Array.isArray(c.focusMode) ? c.focusMode : undefined,
      });
      setZoom(c.zoom?.min ?? 1);
      setExposure(0);
      setFocusMode('continuous');

      setVideoStatus('Streaming live to clinic PC');
      for (const pc of peerConnections.current.values()) {
        await bindTracksToOffer(pc).catch((e) => console.warn('[Mobile WebRTC] rebind failed', e));
      }
      tryJoin();
      void acquireWakeLock();
    } catch (err) {
      if (seq !== camSeq.current) return;
      const info = classifyMediaError(err, isAssistantAudioEnabled ? 'camera and microphone' : 'camera');
      setCamError(info);
      setVideoStatus(info.title);
    }
  }, [acquireWakeLock, bindTracksToOffer, isAssistantAudioEnabled, toast, tryJoin]);

  useEffect(() => {
    if (phase !== 'ready') return;
    void startCamera(facingMode);
    return () => { stopCamera(); };
  }, [phase, facingMode, isAssistantAudioEnabled, retryNonce, startCamera, stopCamera]);

  // ---------------------------------------------------------------------
  // Visibility + wake lock re-acquire
  // ---------------------------------------------------------------------
  useEffect(() => {
    if (phase !== 'ready') return;
    const onVis = () => {
      const hidden = document.visibilityState === 'hidden';
      socketRef.current?.emit('mobile-visibility-change', { roomId, isBackgrounded: hidden });
      setVideoStatus(hidden ? 'Paused by OS (backgrounded)' : 'Streaming live to clinic PC');
      if (!hidden) void acquireWakeLock(); // wake locks are released when the tab is hidden
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [phase, roomId, acquireWakeLock]);

  // ---------------------------------------------------------------------
  // Battery
  // ---------------------------------------------------------------------
  useEffect(() => {
    if (phase !== 'ready') return;
    const nav = navigator as unknown as { getBattery?: () => Promise<BatteryManagerLike> };
    if (!nav.getBattery) return;
    let cancelled = false;
    let mgr: BatteryManagerLike | null = null;
    const onChange = () => {
      if (!mgr) return;
      setBattery({ level: mgr.level, charging: mgr.charging });
      if (mgr.level < LOW_BATTERY && !mgr.charging) {
        if (!lowBatteryWarned.current) {
          lowBatteryWarned.current = true;
          toast.toast({ id: 'low-battery', variant: 'warning', title: 'Battery low', description: `${Math.round(mgr.level * 100)}% left. Plug in the phone to avoid interruption.`, durationMs: 10000 });
        }
      } else if (mgr.level >= LOW_BATTERY + 0.05 || mgr.charging) {
        lowBatteryWarned.current = false;
      }
      emitDeviceStatus();
    };
    nav.getBattery().then((m) => {
      if (cancelled) return;
      mgr = m;
      batteryRef.current = m;
      m.addEventListener('levelchange', onChange);
      m.addEventListener('chargingchange', onChange);
      onChange();
    }).catch(() => {});
    const interval = setInterval(emitDeviceStatus, STATUS_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
      mgr?.removeEventListener('levelchange', onChange);
      mgr?.removeEventListener('chargingchange', onChange);
      batteryRef.current = null;
    };
  }, [phase, emitDeviceStatus, toast]);

  // ---------------------------------------------------------------------
  // Socket
  // ---------------------------------------------------------------------
  useEffect(() => {
    if (phase !== 'ready' || !tokenRef.current) return;

    void loadIceServers();
    const s = io({ transports: ['websocket', 'polling'], reconnectionAttempts: 20 });
    socketRef.current = s;
    let hadConnectedOnce = false;

    s.on('connect', () => {
      setIsConnected(true);
      // Re-join on EVERY connect. After a drop our socket id changed, so old peer
      // connections are stale: rebuild them when the clinic PC re-offers.
      joinedRef.current = false;
      if (hadConnectedOnce) {
        closeAllPeers();
        toast.toast({ id: 'net', variant: 'success', title: 'Reconnected', description: 'Re-joining the consultation...' });
        void loadIceServers();
      }
      hadConnectedOnce = true;
      tryJoin();
    });
    s.on('disconnect', () => {
      setIsConnected(false);
      joinedRef.current = false;
      if (!intentionalDisconnectRef.current) {
        toast.toast({ id: 'net', variant: 'warning', title: 'Connection lost', description: 'Trying to reconnect...', durationMs: 0 });
      }
    });
    s.on('connect_error', () => setIsConnected(false));

    s.on('room-state', (data: { iceServers?: RTCIceServer[] }) => {
      if (Array.isArray(data?.iceServers) && data.iceServers.length > 0) applyIceServers(data.iceServers);
      emitDeviceStatus();
    });
    s.on('ice-servers-refreshed', (data?: { iceServers?: RTCIceServer[] }) => {
      if (Array.isArray(data?.iceServers) && data.iceServers.length > 0) applyIceServers(data.iceServers);
      else void loadIceServers();
    });

    s.on('join-error', (e: JoinErrorPayload) => {
      joinedRef.current = false;
      if (e?.code === 'ENDED') { handleRevoked('The consultation has ended.'); return; }
      if (e?.code === 'REVOKED') { handleRevoked('The clinic PC unpaired this phone.'); return; }
      if (e?.code === 'UNAUTHORIZED' || e?.code === 'INVALID') {
        handleRevoked('Your pairing expired or is no longer valid.');
        return;
      }
      toast.toast({ id: 'join-error', variant: 'error', title: e?.code === 'ROOM_FULL' ? 'Room is full' : e?.code === 'RATE_LIMITED' ? 'Too many attempts' : 'Could not join', description: e?.message });
    });
    s.on('pairing-revoked', () => handleRevoked('The clinic PC unpaired this phone.'));
    s.on('session-ended', () => handleRevoked('The consultation has ended.'));

    s.on('signal', async ({ senderPeerId, signal }: { senderPeerId: string; signal: RTCSessionDescriptionInit & RTCIceCandidateInit }) => {
      const pc = getOrCreatePeerConnection(senderPeerId);
      try {
        if ('sdp' in signal) {
          if (signal.type === 'offer') {
            if (pc.signalingState !== 'stable') {
              try { await pc.setLocalDescription({ type: 'rollback' }); } catch (rbErr) { console.warn('[Mobile WebRTC] Rollback error:', rbErr); }
            }
            await pc.setRemoteDescription(new RTCSessionDescription(signal));
            await bindTracksToOffer(pc);

            const queued = iceCandidatesQueue.current.get(senderPeerId) || [];
            for (const cand of queued) await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(console.warn);
            iceCandidatesQueue.current.delete(senderPeerId);

            const rawAnswer = await pc.createAnswer();
            if (typeof RTCRtpSender !== 'undefined' && typeof RTCRtpSender.getCapabilities === 'function') {
              const vCaps = RTCRtpSender.getCapabilities('video')?.codecs;
              const aCaps = RTCRtpSender.getCapabilities('audio')?.codecs;
              pc.getTransceivers().forEach((tc) => {
                if (typeof tc.setCodecPreferences !== 'function') return;
                const k = tc.receiver.track?.kind ?? tc.sender.track?.kind;
                try {
                  if (k === 'video' && vCaps) tc.setCodecPreferences(sortCodecsByPreference(vCaps));
                  else if (k === 'audio' && aCaps) tc.setCodecPreferences(sortAudioCodecsByPreference(aCaps));
                } catch { /* unsupported */ }
              });
            }
            const answer: RTCSessionDescriptionInit = { type: rawAnswer.type, sdp: mungeSdpForCodecsAndAudio(rawAnswer.sdp || '') };
            await pc.setLocalDescription(answer);
            applyTierToPeer(pc, true);

            const videoTrack = streamRef.current?.getVideoTracks()[0];
            const trackMeta = videoTrack ? [{ trackId: videoTrack.id, streamId: streamRef.current?.id, feedType: 'mobile' }] : [];
            s.emit('signal', { targetPeerId: senderPeerId, signal: answer, senderRole: 'mobile-cam', streamType: 'mobile', trackMeta });
          } else if (signal.type === 'answer') {
            if (pc.signalingState === 'have-local-offer') {
              await pc.setRemoteDescription(new RTCSessionDescription(signal));
              const queued = iceCandidatesQueue.current.get(senderPeerId) || [];
              for (const cand of queued) await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(console.warn);
              iceCandidatesQueue.current.delete(senderPeerId);
            }
          }
        } else if ('candidate' in signal && signal.candidate) {
          if (pc.remoteDescription && pc.remoteDescription.type) {
            await pc.addIceCandidate(new RTCIceCandidate(signal)).catch((e) => console.warn('[Mobile WebRTC] ICE candidate error:', e));
          } else {
            const queue = iceCandidatesQueue.current.get(senderPeerId) || [];
            queue.push(signal);
            iceCandidatesQueue.current.set(senderPeerId, queue);
          }
        }
      } catch (err) {
        console.error('[Mobile WebRTC] Signal error:', err);
      }
    });

    // Server relays {tier, stage, coreFeed, requestedPauses, resumeFeed}; the phone adapts its own outbound stream
    s.on('low-bandwidth-state', (d: {
      tier?: LowBandwidthTier;
      stage?: NetworkStage;
      coreFeed?: CoreFeedType;
      requestedPauses?: VideoFeedType[];
      resumeFeed?: VideoFeedType;
    }) => {
      if (d?.coreFeed) coreFeedRef.current = d.coreFeed;
      if (d?.resumeFeed === 'mobile') {
        manualResumedRef.current = true;
        requestedPauseRef.current = false;
      }
      if (Array.isArray(d?.requestedPauses)) {
        requestedPauseRef.current = d.requestedPauses.includes('mobile');
      }
      if (d?.stage) {
        stageRef.current = d.stage;
      } else if (d?.tier === 'optimal' || d?.tier === 'moderate' || d?.tier === 'critical') {
        stageRef.current = legacyTierToStage(d.tier);
      }
      peerConnections.current.forEach((pc) => applyTierToPeer(pc));
      observerPcsRef.current.forEach((pc) => applyObserverTierToPeer(pc));
    });

    // ---- Silent Institutional Observer Signaling ----
    s.on('observer-start', async ({ observerId }: { observerId?: string }) => {
      if (!observerId || observerPcsRef.current.has(observerId)) return;
      const pc = new RTCPeerConnection(rtcConfigRef.current);
      observerPcsRef.current.set(observerId, pc);
      pc.onicecandidate = (e) => {
        if (e.candidate) s.emit('observer-signal', { targetId: observerId, signal: e.candidate, streamType: 'mobile' });
      };
      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          applyObserverTierToPeer(pc, true);
        }
      };
      const stream = streamRef.current;
      if (stream) {
        stream.getTracks().forEach((t) => pc.addTrack(t, stream));
      }
      applyObserverTierToPeer(pc, true);
      try {
        const raw = await pc.createOffer();
        await pc.setLocalDescription({ type: raw.type, sdp: mungeSdpForCodecsAndAudio(raw.sdp || '') });
        const vt = stream?.getVideoTracks()[0];
        const trackMeta = vt ? [{ trackId: vt.id, streamId: stream?.id, feedType: 'mobile' }] : [];
        s.emit('observer-signal', { targetId: observerId, signal: pc.localDescription, streamType: 'mobile', trackMeta });
      } catch {
        /* silent */
      }
    });

    s.on('observer-stop', ({ observerId }: { observerId?: string }) => {
      if (!observerId) return;
      const pc = observerPcsRef.current.get(observerId);
      if (pc) {
        try { pc.close(); } catch { /* noop */ }
        observerPcsRef.current.delete(observerId);
      }
      observerIceQueueRef.current.delete(observerId);
    });

    s.on('observer-signal', async ({ senderId, signal }: { senderId: string; signal: RTCSessionDescriptionInit & RTCIceCandidateInit }) => {
      const pc = observerPcsRef.current.get(senderId);
      if (!pc || !signal) return;
      try {
        if ('sdp' in signal && signal.sdp && signal.type === 'answer' && pc.signalingState === 'have-local-offer') {
          await pc.setRemoteDescription(new RTCSessionDescription(signal));
          const q = observerIceQueueRef.current.get(senderId) ?? [];
          observerIceQueueRef.current.delete(senderId);
          for (const c of q) await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => undefined);
        } else if ('candidate' in signal && signal.candidate !== undefined) {
          if (pc.remoteDescription?.type) {
            await pc.addIceCandidate(new RTCIceCandidate(signal)).catch(() => undefined);
          } else {
            const q = observerIceQueueRef.current.get(senderId) ?? [];
            q.push(signal);
            observerIceQueueRef.current.set(senderId, q);
          }
        }
      } catch {
        /* silent */
      }
    });

    s.on('peer-left', ({ socketId }: { socketId: string }) => {
      peerConnections.current.get(socketId)?.close();
      peerConnections.current.delete(socketId);
      iceCandidatesQueue.current.delete(socketId);
    });

    let handoverTimer: ReturnType<typeof setTimeout> | null = null;
    const onNetChange = () => {
      if (handoverTimer) clearTimeout(handoverTimer);
      handoverTimer = setTimeout(() => {
        handoverTimer = null;
        void loadIceServers();
        peerConnections.current.forEach((pc) => {
          try { pc.restartIce(); } catch { /* ignore */ }
        });
      }, 1200);
    };
    const navConn = typeof navigator !== 'undefined' ? (navigator as unknown as { connection?: EventTarget }).connection : undefined;
    window.addEventListener('online', onNetChange);
    navConn?.addEventListener?.('change', onNetChange);

    return () => {
      if (handoverTimer) clearTimeout(handoverTimer);
      window.removeEventListener('online', onNetChange);
      navConn?.removeEventListener?.('change', onNetChange);
      if (iceTimerRef.current) clearTimeout(iceTimerRef.current);
      s.removeAllListeners();
      s.disconnect();
      socketRef.current = null;
      joinedRef.current = false;
      closeAllPeers();
      toast.dismiss('net');
    };
  }, [phase, applyIceServers, applyObserverTierToPeer, applyTierToPeer, bindTracksToOffer, closeAllPeers, emitDeviceStatus, getOrCreatePeerConnection, handleRevoked, loadIceServers, toast, tryJoin]);

  useEffect(() => () => { void releaseWakeLock(); }, [releaseWakeLock]);

  // ---------------------------------------------------------------------
  // Camera controls
  // ---------------------------------------------------------------------
  const applyAdvanced = useCallback(async (c: Record<string, unknown>) => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return false;
    try {
      await track.applyConstraints({ advanced: [c] } as unknown as MediaTrackConstraints);
      return true;
    } catch (err) {
      console.warn('applyConstraints failed', c, err);
      return false;
    }
  }, []);

  const toggleTorch = async () => {
    const next = !isTorchOn;
    if (await applyAdvanced({ torch: next })) setIsTorchOn(next);
    else toast.warning('Torch unavailable', 'This camera does not allow the flashlight right now.');
  };

  const changeZoom = useCallback(async (value: number) => {
    const zc = caps.zoom;
    if (!zc) return;
    const v = Math.min(zc.max, Math.max(zc.min, value));
    setZoom(v);
    await applyAdvanced({ zoom: v });
  }, [caps.zoom, applyAdvanced]);

  const changeExposure = async (value: number) => {
    setExposure(value);
    await applyAdvanced({ exposureCompensation: value });
  };

  const changeFocus = async (mode: FocusMode) => {
    if (await applyAdvanced({ focusMode: mode })) setFocusMode(mode);
    else toast.warning('Focus mode not supported');
  };

  // Pinch-to-zoom on the viewfinder
  const dist = () => {
    const pts = Array.from(pointers.current.values());
    return pts.length >= 2 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
  };
  const onPointerDown = (e: React.PointerEvent) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      pinchStart.current = { dist: dist(), zoom };
    } else if (pointers.current.size === 1) {
      const rect = e.currentTarget.getBoundingClientRect();
      setFocusReticle({ x: e.clientX - rect.left, y: e.clientY - rect.top, key: Date.now() });
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
      focusTimerRef.current = setTimeout(() => setFocusReticle(null), 1200);
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2 && pinchStart.current && pinchStart.current.dist > 0) {
      void changeZoom(pinchStart.current.zoom * (dist() / pinchStart.current.dist));
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinchStart.current = null;
  };

  // ---------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------
  if (phase === 'init') {
    return (
      <main id="main" className="flex-1 min-h-[100dvh] flex items-center justify-center bg-canvas text-fg">
        <p className="text-sm text-fg-muted" role="status">Connecting to clinic...</p>
      </main>
    );
  }

  if (phase === 'unpaired' || phase === 'revoked') {
    return (
      <main id="main" className="flex-1 min-h-[100dvh] flex items-center justify-center p-5 bg-canvas text-fg overflow-y-auto">
        <div className="w-full max-w-sm rounded-2xl border border-line bg-surface p-6 text-center shadow-xl space-y-4 animate-popoverIn">
          <div className={`w-12 h-12 mx-auto rounded-2xl flex items-center justify-center border ${
            phase === 'revoked' ? 'bg-warning-soft border-warning/30 text-warning' : 'bg-accent-soft border-accent/25 text-accent'
          }`}>
            {phase === 'revoked' ? <ScanLine className="w-6 h-6" aria-hidden /> : <QrCode className="w-6 h-6" aria-hidden />}
          </div>
          <h1 className="text-lg font-semibold text-fg">{phase === 'revoked' ? 'Phone unpaired' : 'Scan a fresh QR code'}</h1>
          <p className="text-sm text-fg-muted" role="status">
            {revokedMsg || 'Scan a fresh QR code from the clinic PC to connect this phone as a camera.'}
          </p>
          <p className="text-xs text-fg-subtle">On the clinic PC open the room, choose &quot;Mobile&quot; and scan the new code.</p>
          <ConsentNotice variant="mobile" className="text-left" />
        </div>
      </main>
    );
  }

  const zc = caps.zoom;
  const ec = caps.exposureCompensation;
  const canFocus = !!caps.focusMode && caps.focusMode.includes('manual');
  const lowBatt = battery && battery.level < LOW_BATTERY && !battery.charging;

  const toggleAssistantMic = () => {
    navigator.vibrate?.(10);
    setIsAssistantAudioEnabled((prev) => {
      const next = !prev;
      setMicToast(next ? 'Assistant audio streaming to clinic PC' : 'Mic muted to prevent echo');
      setTimeout(() => setMicToast(null), 2500);
      return next;
    });
  };

  return (
    <main id="main" className="fixed inset-0 w-full h-[100dvh] bg-black flex flex-col justify-between overflow-hidden text-media-fg select-none">
      {/* Compact Frosted Top Bar (1 row) */}
      <div className="relative z-20 flex items-center justify-between px-4 pt-4 pb-6 bg-gradient-to-b from-black/70 to-transparent">
        <div className="flex items-center gap-2 bg-media-scrim/75 backdrop-blur-xl border border-media-border/20 px-3 py-1.5 rounded-full">
          <span className={`w-2 h-2 rounded-full ${isConnected ? 'bg-emerald-400 live-pulse' : 'bg-rose-500'}`} aria-hidden />
          <span className="text-xs font-semibold tracking-wide text-media-fg">
            {isConnected ? 'LIVE' : 'CONNECTING'} &middot; <span className="font-mono">{roomId}</span>
          </span>
          {wakeLockSupported && wakeLockActive && (
            <Sun className="w-3.5 h-3.5 text-amber-300" aria-label="Screen stays awake" />
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {battery && (
            <span
              className={`flex items-center gap-1 px-2.5 py-1 rounded-full border text-xs font-mono clinical-nums backdrop-blur-xl ${
                lowBatt ? 'bg-amber-950/80 border-amber-500/60 text-amber-300' : 'bg-media-scrim/75 border-media-border/20 text-media-fg'
              }`}
              aria-label={`Battery ${Math.round(battery.level * 100)} percent${battery.charging ? ', charging' : ''}`}
            >
              <BatteryLow className="w-3.5 h-3.5" aria-hidden />
              {Math.round(battery.level * 100)}%{battery.charging ? '+' : ''}
            </span>
          )}
          <span
            className="flex items-center justify-center w-8 h-8 rounded-full bg-media-scrim/75 backdrop-blur-xl border border-media-border/20"
            role="status"
            aria-label={isConnected ? 'Signal connected' : 'Signal connecting'}
          >
            {isConnected ? <Wifi className="w-3.5 h-3.5 text-emerald-400" aria-hidden /> : <WifiOff className="w-3.5 h-3.5 text-rose-400" aria-hidden />}
          </span>
        </div>
      </div>

      {/* Full-Bleed Viewfinder */}
      <div
        className="absolute inset-0 z-10 flex items-center justify-center bg-black"
        style={{ touchAction: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <video ref={videoRef} autoPlay playsInline muted aria-label="Camera viewfinder" className="w-full h-full object-cover" />
        <AnimatePresence>
          {focusReticle && (
            <m.div
              key={focusReticle.key}
              initial={{ opacity: 0.95, scale: 1.35 }}
              animate={{ opacity: 0, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 1.1, ease: [0.22, 1, 0.36, 1] }}
              style={{ left: focusReticle.x - 28, top: focusReticle.y - 28 }}
              className="pointer-events-none absolute z-20 w-14 h-14 rounded-xl border-2 border-amber-400 shadow-[0_0_0_1px_rgba(0,0,0,0.4)]"
              aria-hidden
            />
          )}
        </AnimatePresence>
        {zc && zoom > zc.min + 0.01 && (
          <div className="absolute top-16 left-1/2 -translate-x-1/2 z-20 pointer-events-none bg-media-scrim/75 backdrop-blur-xl px-2.5 py-1 rounded-full border border-media-border/20 text-xs text-media-fg font-mono clinical-nums">
            {zoom.toFixed(1)}×
          </div>
        )}
        {camError && (
          <div className="absolute inset-x-4 top-24 z-30 max-w-sm mx-auto">
            <HardwareFixCard error={camError} device="camera" onRetry={() => setRetryNonce((n) => n + 1)} />
          </div>
        )}
      </div>

      {/* Bottom Frosted Apple-Style Control Dock */}
      <div className="relative z-20 px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-8 bg-gradient-to-t from-black/85 via-black/40 to-transparent flex flex-col items-center gap-3">
        {lowBatt && (
          <p role="alert" className="w-full text-xs text-amber-200 bg-amber-950/80 backdrop-blur-md border border-amber-700/60 rounded-xl px-3 py-2 text-center">
            Battery under 20% — plug in to keep streaming.
          </p>
        )}

        {micToast && (
          <div role="status" className="px-3.5 py-1.5 rounded-full bg-media-scrim/85 backdrop-blur-xl border border-media-border/20 text-xs font-medium text-media-fg shadow-lg animate-popoverIn">
            {micToast}
          </div>
        )}

        <AnimatePresence>
          {showControls && (
            <m.div
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 12 }}
              transition={SPRING_PANEL}
              className="w-full max-w-sm rounded-2xl bg-media-scrim/85 glass-specular border border-media-border/20 p-3.5 space-y-3"
              aria-label="Camera controls"
            >
            {zc && (
              <label className="block text-xs text-media-fg">
                <span className="flex items-center gap-1.5 mb-1"><ZoomIn className="w-4 h-4 text-teal-400" aria-hidden /> Zoom <span className="font-mono text-media-fg-muted ml-auto">{zoom.toFixed(1)}×</span></span>
                <input type="range" aria-label="Zoom" min={zc.min} max={zc.max} step={zc.step || 0.1} value={zoom} onChange={(e) => void changeZoom(Number(e.target.value))} className="w-full accent-teal-400" />
              </label>
            )}
            {ec && (
              <label className="block text-xs text-media-fg">
                <span className="flex items-center gap-1.5 mb-1"><Sun className="w-4 h-4 text-amber-400" aria-hidden /> Exposure <span className="font-mono text-media-fg-muted ml-auto">{exposure.toFixed(1)}</span></span>
                <input type="range" aria-label="Exposure compensation" min={ec.min} max={ec.max} step={ec.step || 0.1} value={exposure} onChange={(e) => void changeExposure(Number(e.target.value))} className="w-full accent-amber-400" />
              </label>
            )}
            {caps.focusMode && (
              <div className="flex items-center gap-2 text-xs text-media-fg">
                <Focus className="w-4 h-4 text-teal-400" aria-hidden /> Focus
                <div className="ml-auto inline-flex rounded-lg overflow-hidden border border-media-border/20" role="group" aria-label="Focus mode">
                  <button type="button" aria-pressed={focusMode === 'continuous'} onClick={() => void changeFocus('continuous')} className={`px-3 py-1.5 text-xs font-semibold ${focusMode === 'continuous' ? 'bg-teal-500 text-slate-950' : 'bg-white/10 text-media-fg'}`}>Auto</button>
                  <button type="button" aria-pressed={focusMode === 'manual'} disabled={!canFocus} onClick={() => void changeFocus('manual')} className={`px-3 py-1.5 text-xs font-semibold disabled:opacity-40 ${focusMode === 'manual' ? 'bg-teal-500 text-slate-950' : 'bg-white/10 text-media-fg'}`}>Lock</button>
                </div>
              </div>
            )}
            {!zc && !ec && !caps.focusMode && (
              <p className="text-xs text-media-fg-muted text-center">Standard auto-exposure &amp; focus active.</p>
            )}
            </m.div>
          )}
        </AnimatePresence>

        <div className="flex items-center justify-center gap-3.5">
          {caps.torch && (
            <button
              type="button"
              onClick={() => {
                navigator.vibrate?.(10);
                void toggleTorch();
              }}
              aria-pressed={isTorchOn}
              aria-label={isTorchOn ? 'Turn torch off' : 'Turn torch on'}
              className={`w-[52px] h-[52px] rounded-full border backdrop-blur-xl flex items-center justify-center transition active:scale-[0.95] ${
                isTorchOn ? 'bg-amber-400 text-slate-950 border-amber-300' : 'bg-media-scrim/80 border-media-border/20 text-media-fg hover:bg-white/15'
              }`}
            >
              {isTorchOn ? <Flashlight className="w-5 h-5" aria-hidden /> : <FlashlightOff className="w-5 h-5" aria-hidden />}
            </button>
          )}

          <button
            type="button"
            onClick={toggleAssistantMic}
            aria-pressed={isAssistantAudioEnabled}
            aria-label={isAssistantAudioEnabled ? 'Mute assistant mic' : 'Enable assistant mic'}
            className={`w-[52px] h-[52px] rounded-full border backdrop-blur-xl flex items-center justify-center transition active:scale-[0.95] ${
              isAssistantAudioEnabled ? 'bg-emerald-500 text-slate-950 border-emerald-400' : 'bg-media-scrim/80 border-media-border/20 text-media-fg hover:bg-white/15'
            }`}
          >
            {isAssistantAudioEnabled ? <Mic className="w-5 h-5" aria-hidden /> : <MicOff className="w-5 h-5" aria-hidden />}
          </button>

          <button
            type="button"
            onClick={() => setFacingMode((p) => (p === 'environment' ? 'user' : 'environment'))}
            aria-label="Flip camera lens"
            className="w-[52px] h-[52px] rounded-full bg-media-scrim/80 border border-media-border/20 backdrop-blur-xl text-media-fg hover:bg-white/15 flex items-center justify-center transition active:scale-[0.95]"
          >
            <FlipHorizontal className="w-5 h-5" aria-hidden />
          </button>

          <button
            type="button"
            onClick={() => setShowControls((v) => !v)}
            aria-expanded={showControls}
            aria-label="Adjust camera exposure and focus"
            className={`w-[52px] h-[52px] rounded-full border backdrop-blur-xl flex items-center justify-center transition active:scale-[0.95] ${
              showControls ? 'bg-white text-slate-950 border-white' : 'bg-media-scrim/80 border-media-border/20 text-media-fg hover:bg-white/15'
            }`}
          >
            <SlidersHorizontal className="w-5 h-5" aria-hidden />
          </button>

          <button
            type="button"
            onClick={() => handleRevoked('Disconnected from clinic PC.')}
            aria-label="End mobile camera stream"
            className="w-[52px] h-[52px] rounded-full bg-[#DC2626] hover:bg-[#B91C1C] text-white shadow-lg flex items-center justify-center transition active:scale-[0.95]"
          >
            <X className="w-5 h-5" aria-hidden />
          </button>
        </div>

        <button
          type="button"
          onClick={() => setShowPrivacy((v) => !v)}
          aria-expanded={showPrivacy}
          className="min-h-[44px] min-w-[44px] px-4 inline-flex items-center justify-center gap-1 text-[11px] text-media-fg-muted hover:text-media-fg transition cursor-pointer"
        >
          <Camera className="w-3 h-3" aria-hidden /> Privacy
        </button>

        <AnimatePresence>
          {showPrivacy && (
            <m.div
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 16 }}
              transition={SPRING_PANEL}
              className="w-full max-w-sm rounded-2xl bg-media-scrim/90 glass-specular border border-media-border/20 p-3.5 text-left"
            >
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-media-fg">Consent &amp; Privacy</span>
                <button
                  type="button"
                  onClick={() => setShowPrivacy(false)}
                  aria-label="Close privacy details"
                  className="p-1 rounded-lg text-media-fg-muted hover:text-media-fg"
                >
                  <X className="w-3.5 h-3.5" aria-hidden />
                </button>
              </div>
              <ConsentNotice variant="mobile" />
            </m.div>
          )}
        </AnimatePresence>
      </div>
    </main>
  );
}
