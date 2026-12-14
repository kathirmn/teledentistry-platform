'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import type {
  CaseUpdatePayload,
  FreezeStudioStatePayload,
  InstitutionSnapshotSyncPayload,
  LowBandwidthStatePayload,
  ObserverRoomStatePayload,
  ParticipantMediaStatePayload,
  RecordingStatePayload,
  SessionEndedPayload,
} from '@/lib/protocol';
import type {
  ChatMessage,
  DentalBadge,
  FreezeFramePayload,
  NetworkHealthStats,
  NetworkStage,
  Participant,
  ParticipantRole,
  RemoteFeed,
  TelestrationStroke,
  VideoFeedType,
} from '@/lib/webrtc-types';
import { PEER_CONNECTION_DEFAULTS } from '@/lib/webrtc/rtc-config';
import { stageToLegacyTier } from '@/lib/webrtc/sender-params';
import { EMPTY_CASE_DETAILS, type CaseDetails } from '@/lib/persistence/case-details';
import { getInstitutionLiveKitToken } from '@/lib/institution-api';

const SFU_REQUESTED = process.env.NEXT_PUBLIC_MEDIA_TRANSPORT === 'sfu';

export interface ObserverErrorState {
  code: string;
  message: string;
}

export function useObserverSession(roomId: string, enabled: boolean) {
  const [status, setStatus] = useState<'connecting' | 'connected' | 'ended' | 'error'>('connecting');
  const [error, setError] = useState<ObserverErrorState | null>(null);
  const [institutionId, setInstitutionId] = useState<string | null>(null);
  const [departmentLabel, setDepartmentLabel] = useState<string | null>(null);
  const [sessionStartedAt, setSessionStartedAt] = useState<number>(() => Date.now());
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [recordingState, setRecordingState] = useState<RecordingStatePayload | null>(null);
  const [networkStage, setNetworkStage] = useState<NetworkStage>('optimal');
  const [pausedFeeds, setPausedFeeds] = useState<Partial<Record<VideoFeedType, boolean>>>({});
  const [isMobileBackgrounded, setIsMobileBackgrounded] = useState(false);
  const [remoteMediaStates, setRemoteMediaStates] = useState<Record<string, ParticipantMediaStatePayload>>({});
  const [caseDetails, setCaseDetails] = useState<CaseDetails>(EMPTY_CASE_DETAILS);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [snapshots, setSnapshots] = useState<FreezeFramePayload[]>([]);
  const [activeFreeze, setActiveFreeze] = useState<FreezeStudioStatePayload | null>(null);
  const [externalStrokes, setExternalStrokes] = useState<TelestrationStroke[]>([]);
  const [clearSignal, setClearSignal] = useState(0);
  const [freezeAnnotationUpdate, setFreezeAnnotationUpdate] = useState<{
    snapshotId: string;
    strokes: TelestrationStroke[];
    badges: DentalBadge[];
  } | null>(null);

  const [remoteFeeds, setRemoteFeeds] = useState<Map<string, RemoteFeed>>(new Map());
  const [isListening, setIsListening] = useState(false);
  const [observerAudioAllowed, setObserverAudioAllowed] = useState(true);
  const isListeningRef = useRef(false);
  const audioAllowedRef = useRef(true);
  const [isLiveKitAvailable, setIsLiveKitAvailable] = useState(false);

  const socketRef = useRef<Socket | null>(null);
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const iceQueueRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const audioElsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const trackMetaRef = useRef<Map<string, { feed: VideoFeedType; peer: string }>>(new Map());
  const streamMetaRef = useRef<Map<string, { feed: VideoFeedType; peer: string }>>(new Map());
  const rtcConfigRef = useRef<RTCConfiguration>({
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    ...PEER_CONNECTION_DEFAULTS,
  });

  const toggleListening = useCallback(() => {
    if (!audioAllowedRef.current) return;
    const next = !isListeningRef.current;
    isListeningRef.current = next;
    setIsListening(next);
    audioElsRef.current.forEach((el) => {
      el.muted = !next;
      if (next) el.play().catch(() => undefined);
    });
  }, []);

  const leave = useCallback(() => {
    socketRef.current?.emit('institution-observe-leave', { roomId });
  }, [roomId]);

  useEffect(() => {
    if (!enabled || !roomId) return;

    let cancelled = false;
    setStatus('connecting');
    setError(null);

    const s = io({ transports: ['websocket', 'polling'], reconnectionAttempts: 10 });
    socketRef.current = s;

    const cleanupPeers = () => {
      pcsRef.current.forEach((pc) => {
        try {
          pc.close();
        } catch {
          /* noop */
        }
      });
      pcsRef.current.clear();
      iceQueueRef.current.clear();
      audioElsRef.current.forEach((el) => {
        el.srcObject = null;
        el.remove();
      });
      audioElsRef.current.clear();
      setRemoteFeeds(new Map());
    };

    const getOrCreatePc = (senderId: string, senderRole: ParticipantRole, participantId?: string) => {
      const existing = pcsRef.current.get(senderId);
      if (existing && existing.connectionState !== 'closed') return existing;
      const pc = new RTCPeerConnection(rtcConfigRef.current);
      pcsRef.current.set(senderId, pc);

      pc.onicecandidate = (e) => {
        if (e.candidate) s.emit('observer-signal', { targetId: senderId, signal: e.candidate });
      };

      pc.ontrack = (e) => {
        if (cancelled) return;
        const track = e.track;
        const incoming = e.streams[0];
        if (track.kind === 'audio') {
          const stream = incoming || new MediaStream([track]);
          if (typeof document !== 'undefined') {
            let el = audioElsRef.current.get(senderId);
            if (!el) {
              el = document.createElement('audio');
              el.id = `obs-audio-${senderId}`;
              el.autoplay = true;
              (el as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
              document.body.appendChild(el);
              audioElsRef.current.set(senderId, el);
            }
            // Safeguard 3: apply current isListeningRef so late-joining peers match user's choice
            el.muted = !isListeningRef.current;
            el.srcObject = stream;
            if (isListeningRef.current) el.play().catch(() => undefined);
          }
          return;
        }
        if (track.kind !== 'video') return;

        let feed: RemoteFeed['feedType'] | undefined;
        if (senderRole === 'mobile-cam') feed = 'mobile';
        else if (senderRole === 'senior-doctor') feed = 'senior-cam';
        else {
          feed = trackMetaRef.current.get(track.id)?.feed ?? (incoming ? streamMetaRef.current.get(incoming.id)?.feed : undefined);
        }
        if (!feed) {
          feed = senderRole === 'junior-dentist' ? 'intraoral' : 'webcam';
        }
        const key = `${senderId}-${feed}`;
        const stream = incoming || new MediaStream([track]);
        setRemoteFeeds((prev) => {
          const next = new Map(prev);
          next.set(key, { stream, feedType: feed!, peerId: senderId, participantId });
          return next;
        });
        track.onended = () => {
          setRemoteFeeds((prev) => {
            if (prev.get(key)?.stream !== stream) return prev;
            const next = new Map(prev);
            next.delete(key);
            return next;
          });
        };
      };

      return pc;
    };

    s.on('connect', () => {
      s.emit('institution-observe-room', { roomId });
    });

    s.on('observer-error', (err: ObserverErrorState) => {
      if (cancelled) return;
      setError(err);
      setStatus('error');
    });

    s.on('observer-room-state', (data: ObserverRoomStatePayload) => {
      if (cancelled) return;
      setStatus('connected');
      setError(null);
      setInstitutionId(data.institutionId);
      setDepartmentLabel(data.departmentLabel);
      setSessionStartedAt(data.createdAt || Date.now());
      setParticipants(data.participants || []);
      setRecordingState(data.recording ?? null);
      setNetworkStage(data.networkStage || 'optimal');
      setPausedFeeds(data.pausedFeeds || {});
      setIsLiveKitAvailable(Boolean(data.isLiveKitAvailable));
      const allowed = data.observerAudioAllowed !== false;
      audioAllowedRef.current = allowed;
      setObserverAudioAllowed(allowed);
      if (!allowed) {
        isListeningRef.current = false;
        setIsListening(false);
      }
      if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
        rtcConfigRef.current = { ...rtcConfigRef.current, iceServers: data.iceServers };
      }
      if (data.caseDetails) {
        setCaseDetails((prev) => ({ ...prev, ...data.caseDetails }));
      }
      if (Array.isArray(data.chatHistory)) setChatMessages(data.chatHistory);
      if (Array.isArray(data.snapshots)) setSnapshots(data.snapshots);
      if (data.activeFreeze) setActiveFreeze(data.activeFreeze);
      if (Array.isArray(data.recentStrokes)) setExternalStrokes(data.recentStrokes);
    });

    s.on('observer-peer-joined', (p: Participant) => {
      setParticipants((prev) => [...prev.filter((x) => x.id !== p.id && x.socketId !== p.socketId), p]);
    });

    s.on('observer-peer-left', (d: { socketId?: string; participantId?: string }) => {
      if (d.socketId) {
        const pc = pcsRef.current.get(d.socketId);
        if (pc) {
          try {
            pc.close();
          } catch {
            /* noop */
          }
          pcsRef.current.delete(d.socketId);
        }
        const el = audioElsRef.current.get(d.socketId);
        if (el) {
          el.srcObject = null;
          el.remove();
          audioElsRef.current.delete(d.socketId);
        }
        setRemoteFeeds((prev) => {
          const next = new Map(prev);
          Array.from(next.entries()).forEach(([k, v]) => {
            if (v.peerId === d.socketId) next.delete(k);
          });
          return next;
        });
      }
      setParticipants((prev) => prev.filter((x) => x.socketId !== d.socketId && x.id !== d.participantId));
    });

    s.on(
      'observer-signal',
      async (data: {
        senderId: string;
        senderParticipantId?: string;
        senderRole?: ParticipantRole;
        signal: RTCSessionDescriptionInit & RTCIceCandidateInit;
        trackMeta?: Array<{ trackId: string; streamId?: string; feedType: VideoFeedType }>;
      }) => {
        if (!data?.senderId || !data.signal) return;
        if (Array.isArray(data.trackMeta)) {
          data.trackMeta.forEach(({ trackId, streamId, feedType }) => {
            if (trackId) trackMetaRef.current.set(trackId, { feed: feedType, peer: data.senderId });
            if (streamId) streamMetaRef.current.set(streamId, { feed: feedType, peer: data.senderId });
          });
        }
        const role = data.senderRole ?? 'junior-dentist';
        const pc = getOrCreatePc(data.senderId, role, data.senderParticipantId);
        try {
          if ('sdp' in data.signal && data.signal.sdp && data.signal.type === 'offer') {
            await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: data.signal.sdp }));
            const q = iceQueueRef.current.get(data.senderId) ?? [];
            iceQueueRef.current.delete(data.senderId);
            for (const c of q) await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => undefined);
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            s.emit('observer-signal', { targetId: data.senderId, signal: pc.localDescription });
          } else if ('candidate' in data.signal && data.signal.candidate !== undefined) {
            if (pc.remoteDescription?.type) {
              await pc.addIceCandidate(new RTCIceCandidate(data.signal)).catch(() => undefined);
            } else {
              const q = iceQueueRef.current.get(data.senderId) ?? [];
              q.push(data.signal);
              iceQueueRef.current.set(data.senderId, q);
            }
          }
        } catch {
          /* silent */
        }
      }
    );

    s.on('telestration-stroke', (st: TelestrationStroke) => setExternalStrokes((prev) => [...prev.slice(-30), st]));
    s.on('telestration-clear', () => {
      setExternalStrokes([]);
      setClearSignal((c) => c + 1);
    });
    s.on('chat-message', (msg: ChatMessage) => {
      setChatMessages((prev) => (prev.some((x) => x.id === msg.id) ? prev : [...prev, msg]));
    });
    s.on('case-update', (d: CaseUpdatePayload) => {
      setCaseDetails((prev) => ({ ...prev, ...d }));
    });
    s.on('snapshot-captured', (snap: FreezeFramePayload) => {
      setSnapshots((prev) => (prev.some((x) => x.id === snap.id) ? prev : [snap, ...prev]));
    });
    s.on('institution-snapshot-sync', (d: InstitutionSnapshotSyncPayload) => {
      if (d.action === 'upsert' && d.snapshot) {
        const snap = d.snapshot;
        setSnapshots((prev) => {
          const idx = prev.findIndex((x) => x.id === snap.id);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = snap;
            return next;
          }
          return [snap, ...prev];
        });
      } else if (d.action === 'delete' && d.snapshotId) {
        setSnapshots((prev) => prev.filter((x) => x.id !== d.snapshotId));
      }
    });
    s.on('freeze-annotation-update', (d: { snapshotId: string; strokes: TelestrationStroke[]; badges: DentalBadge[] }) => {
      setFreezeAnnotationUpdate(d);
    });
    s.on('freeze-studio-state', (d: FreezeStudioStatePayload) => {
      setActiveFreeze(d.open ? d : null);
    });
    s.on('low-bandwidth-state', (d: LowBandwidthStatePayload) => {
      if (d.stage) setNetworkStage(d.stage);
      if (d.pausedFeeds) setPausedFeeds((prev) => ({ ...prev, ...d.pausedFeeds }));
    });
    s.on('participant-media-state', (d: ParticipantMediaStatePayload) => {
      if (!d?.participantId) return;
      setRemoteMediaStates((prev) => ({ ...prev, [d.participantId]: d }));
    });
    s.on('recording-state-changed', (d: RecordingStatePayload | null) => setRecordingState(d ?? null));
    s.on('mobile-visibility-change', (d: { isBackgrounded: boolean }) => setIsMobileBackgrounded(Boolean(d?.isBackgrounded)));
    s.on('session-ended', (_d: SessionEndedPayload) => {
      setStatus('ended');
      cleanupPeers();
    });

    return () => {
      cancelled = true;
      s.emit('institution-observe-leave', { roomId });
      s.removeAllListeners();
      s.disconnect();
      socketRef.current = null;
      cleanupPeers();
    };
  }, [roomId, enabled]);

  // Hidden LiveKit SFU subscriber when SFU mode is active
  useEffect(() => {
    if (!SFU_REQUESTED || !isLiveKitAvailable || status !== 'connected') return;
    let cancelled = false;
    let lkRoom: { disconnect: () => Promise<void> } | null = null;
    (async () => {
      try {
        const { url, token } = await getInstitutionLiveKitToken(roomId);
        if (cancelled) return;
        const { Room, RoomEvent, Track } = await import('livekit-client');
        const room = new Room({ adaptiveStream: true, dynacast: true });
        lkRoom = room;
        room.on(RoomEvent.TrackSubscribed, (track, pub, participant) => {
          if (track.kind === Track.Kind.Audio) {
            const el = document.createElement('audio');
            el.autoplay = true;
            el.muted = !isListeningRef.current;
            el.srcObject = new MediaStream([track.mediaStreamTrack]);
            document.body.appendChild(el);
            audioElsRef.current.set(`lk-${participant.identity}`, el);
            return;
          }
          if (track.kind === Track.Kind.Video) {
            const name = pub.trackName as VideoFeedType;
            const feedType: VideoFeedType = ['intraoral', 'webcam', 'senior-cam', 'mobile'].includes(name) ? name : 'intraoral';
            const stream = new MediaStream([track.mediaStreamTrack]);
            setRemoteFeeds((prev) => {
              const next = new Map(prev);
              next.set(`lk-${participant.identity}-${feedType}`, { stream, feedType, peerId: participant.identity });
              return next;
            });
          }
        });
        await room.connect(url, token);
      } catch {
        /* fallback to P2P if SFU fails */
      }
    })();
    return () => {
      cancelled = true;
      void lkRoom?.disconnect();
    };
  }, [roomId, isLiveKitAvailable, status]);

  const feedOf = useCallback(
    (t: RemoteFeed['feedType']) => {
      for (const f of Array.from(remoteFeeds.values())) if (f.feedType === t) return f.stream;
      return null;
    },
    [remoteFeeds]
  );

  const networkStats: NetworkHealthStats = useMemo(
    () => ({
      rttMs: 0,
      packetLossPercent: 0,
      currentUplinkKbps: 0,
      activeTier: stageToLegacyTier(networkStage),
      activeStage: networkStage,
      coreFeed: 'intraoral',
      forcedLowBandwidth: false,
    }),
    [networkStage]
  );

  const activeFreezeSnapshot = useMemo(() => {
    if (!activeFreeze?.open || !activeFreeze.snapshotId) return null;
    return snapshots.find((s) => s.id === activeFreeze.snapshotId) ?? null;
  }, [activeFreeze, snapshots]);

  return {
    status,
    error,
    institutionId,
    departmentLabel,
    sessionStartedAt,
    participants,
    recordingState,
    networkStats,
    pausedFeeds,
    isMobileBackgrounded,
    remoteMediaStates,
    caseDetails,
    chatMessages,
    snapshots,
    activeFreezeSnapshot,
    externalStrokes,
    clearSignal,
    freezeAnnotationUpdate,
    intraoralStream: useMemo(() => feedOf('intraoral'), [feedOf]),
    webcamStream: useMemo(() => feedOf('webcam'), [feedOf]),
    seniorStream: useMemo(() => feedOf('senior-cam'), [feedOf]),
    mobileStream: useMemo(() => feedOf('mobile'), [feedOf]),
    screenStream: useMemo(() => feedOf('screen'), [feedOf]),
    isListening,
    observerAudioAllowed,
    toggleListening,
    leave,
  };
}
