'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { io, Socket } from 'socket.io-client';
import type {
  Participant,
  ParticipantRole,
  VideoFeedType,
  FreezeFramePayload,
  ChatMessage,
  TelestrationStroke,
  LowBandwidthTier,
  NetworkStage,
  RemoteFeed,
  PeerConnectionInfo,
  LinkState,
} from '@/lib/webrtc-types';
import type {
  CaseUpdatePayload,
  ChairProposalPayload,
  FreezeStudioStatePayload,
  HelpRequestState,
  InstitutionFeatures,
  InstitutionPreviewFramePayload,
  InstitutionSnapshotSyncPayload,
  JoinErrorPayload,
  LowBandwidthStatePayload,
  OnlineStaffInfo,
  RoomStatePayload,
  RecordingStatePayload,
  ParticipantMediaStatePayload,
  MobileDeviceStatusPayload,
  SessionEndedPayload,
} from '@/lib/protocol';
import { SNAPSHOT_SOCKET_MAX_BYTES } from '@/lib/protocol';
import { getIceServers } from '@/lib/api-client';
import { PEER_CONNECTION_DEFAULTS, tuneAudioReceiver, tuneVideoReceiver } from '@/lib/webrtc/rtc-config';
import { mungeSdpForCodecsAndAudio, sortAudioCodecsByPreference, sortCodecsByPreference, extractDtlsFingerprint } from '@/lib/webrtc/sdp';
import {
  applyAudioTierToSender,
  applyObserverAudioParams,
  applyObserverTierToSender,
  applyScreenSenderParams,
  applyTierToSender,
  legacyTierToStage,
  normalizeStage,
  setContentHintForFeed,
  stageToLegacyTier,
  worseTier,
  type CpuStep,
} from '@/lib/webrtc/sender-params';
import type { SenderApplyOptions } from '@/hooks/useBandwidthMonitor';
import {
  SnapshotAckTracker,
  SnapshotReceiver,
  SNAPSHOT_DC_OPEN_WAIT_MS,
  SNAPSHOT_MAX_DC_BYTES,
  ackTimeoutFor,
  captureTrackFrame,
  isSnapshotWireMessage,
  sendSnapshotOverChannel,
  utf8ByteLength,
  waitForChannelOpen,
} from '@/lib/webrtc/snapshot-transfer';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------
export interface UseWebRTCOptions {
  roomId: string;
  /** Room token (sessionStorage via getStoredRoomToken). While null the hook stays idle and joinError is UNAUTHORIZED. */
  token: string | null;
  onSnapshotReceived?: (payload: FreezeFramePayload) => void;
  onDraftSnapshotCaptured?: (payload: FreezeFramePayload) => void;
  draftOnlySnapshots?: boolean;
  onSnapshotSendFailed?: (snapshotId: string, reason: string) => void;
  onStrokeReceived?: (stroke: TelestrationStroke) => void;
  onClearStrokes?: () => void;
  onChatMessageReceived?: (msg: ChatMessage) => void;
  onCaseUpdateReceived?: (payload: CaseUpdatePayload & { updatedBy?: string }) => void;
  /** Tier broadcast by the remote side (low-bandwidth-state). */
  onTierChanged?: (tier: LowBandwidthTier) => void;
  onRemoteResumeFeed?: (feed: VideoFeedType) => void;
  onNetworkHandover?: () => void;
  onRecordingStateChanged?: (state: RecordingStatePayload | null) => void;
  onPairingRevoked?: () => void;
  /**
   * SFU mode: when true the hook keeps signaling + DataChannels (telestration, snapshots) but does NOT
   * attach local camera/mic tracks to the P2P peer connections (media travels via LiveKit instead).
   */
  disableP2PMedia?: boolean;
  /** Initial mic/cam opt-out state from prejoin lobby. */
  initialAudioMuted?: boolean;
  initialVideoEnabled?: boolean;
  /** Called with every hidden remote <audio> element the hook creates (route it to the chosen speaker via setSinkId). */
  registerAudioElement?: (el: HTMLAudioElement) => void;
  unregisterAudioElement?: (el: HTMLAudioElement) => void;
}

export interface SelfInfo {
  id: string;
  name: string;
  role: ParticipantRole;
}

export interface PeerStatsSource {
  peerId: string; // socket id (transport key)
  participantId: string;
  role: ParticipantRole;
  pc: RTCPeerConnection;
}

export interface SnapshotSendResult {
  id: string;
  via: 'datachannel' | 'socket' | 'none' | 'failed';
  error?: string;
}

interface PeerCtx {
  socketId: string;
  participantId: string;
  role: ParticipantRole;
  epoch: number;
  pc: RTCPeerConnection;
  initiator: boolean;
  isMobile: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  senders: { audio?: RTCRtpSender; intraoral?: RTCRtpSender; webcam?: RTCRtpSender; screen?: RTCRtpSender };
  channels: { telestration?: RTCDataChannel; snapshot?: RTCDataChannel };
  iceQueue: RTCIceCandidateInit[];
  disconnectTimer: ReturnType<typeof setTimeout> | null;
  restartAttempts: number;
  metaSig: string;
  screenSig: string;
  receiver: SnapshotReceiver;
  closed: boolean;
}

interface ObserverPeerCtx {
  observerId: string;
  isObserver: true;
  pc: RTCPeerConnection;
  makingOffer: boolean;
  iceQueue: RTCIceCandidateInit[];
  senders: { audio?: RTCRtpSender; intraoral?: RTCRtpSender; webcam?: RTCRtpSender; screen?: RTCRtpSender };
  closed: boolean;
}

const DISCONNECT_RESTART_MS = 2500;
const MAX_ICE_RESTARTS_BEFORE_REBUILD = 3;
const SPEAKING_RMS_THRESHOLD = 0.015;
const SPEAKING_HOLD_MS = 600;

function deriveLink(ice: RTCIceConnectionState, conn: RTCPeerConnectionState): LinkState {
  if (conn === 'closed' || ice === 'closed') return 'none';
  if (conn === 'failed' || ice === 'failed') return 'failed';
  if (ice === 'disconnected' || conn === 'disconnected') return 'reconnecting';
  if (ice === 'connected' || ice === 'completed' || conn === 'connected') return 'connected';
  return 'connecting';
}

function aggregateIce(infos: PeerConnectionInfo[]): RTCIceConnectionState {
  if (infos.length === 0) return 'new';
  if (infos.some((i) => i.iceState === 'failed')) return 'failed';
  if (infos.some((i) => i.iceState === 'disconnected')) return 'disconnected';
  if (infos.some((i) => i.iceState === 'checking' || i.iceState === 'new')) return 'checking';
  return infos.every((i) => i.iceState === 'completed') ? 'completed' : 'connected';
}

function pickLink(infos: PeerConnectionInfo[], role: ParticipantRole): LinkState {
  const ofRole = infos.filter((i) => i.role === role);
  if (ofRole.length === 0) return 'none';
  const order: LinkState[] = ['failed', 'reconnecting', 'connecting', 'connected', 'none'];
  return order.find((l) => ofRole.some((i) => i.link === l)) ?? 'none';
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------
export function useWebRTC(options: UseWebRTCOptions) {
  const { roomId, token, disableP2PMedia } = options;
  const optsRef = useRef(options);
  optsRef.current = options;

  const [socket, setSocket] = useState<Socket | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [joinError, setJoinError] = useState<JoinErrorPayload | null>(null);
  const [self, setSelf] = useState<SelfInfo | null>(null);
  const selfRef = useRef<SelfInfo | null>(null);
  const [participants, setParticipantsState] = useState<Participant[]>([]);
  const participantsRef = useRef<Participant[]>([]);
  const [isLiveKitAvailable, setIsLiveKitAvailable] = useState(false);
  const [remoteFeeds, setRemoteFeedsState] = useState<Map<string, RemoteFeed>>(new Map());
  const remoteFeedsRef = useRef<Map<string, RemoteFeed>>(new Map());
  const [remoteAudioStreams, setRemoteAudioStreams] = useState<Map<string, MediaStream>>(new Map());
  const [isMobileBackgrounded, setIsMobileBackgrounded] = useState(false);
  const [connectionWarning, setConnectionWarning] = useState<string | null>(null);
  const [serverConfig, setServerConfig] = useState({ localIp: 'localhost', httpPort: 3000, httpsPort: 3443 });
  const [recordingState, setRecordingState] = useState<RecordingStatePayload | null>(null);
  const [mobileDeviceStatus, setMobileDeviceStatus] = useState<MobileDeviceStatusPayload | null>(null);
  const [remoteMediaStates, setRemoteMediaStates] = useState<Record<string, ParticipantMediaStatePayload>>({});
  const [speakingPeers, setSpeakingPeers] = useState<Set<string>>(new Set());
  const [peerConnectionStates, setPeerConnectionStates] = useState<Record<string, PeerConnectionInfo>>({});
  const [remoteTier, setRemoteTier] = useState<LowBandwidthTier>('optimal');
  const [remoteProtectionBy, setRemoteProtectionBy] = useState<string | null>(null);
  const [remotePausedFeeds, setRemotePausedFeeds] = useState<Partial<Record<VideoFeedType, boolean>>>({});
  const [remoteRequestedPauses, setRemoteRequestedPauses] = useState<VideoFeedType[]>([]);
  const [remoteRecvLossPct, setRemoteRecvLossPct] = useState<number>(0);
  const [institutionId, setInstitutionId] = useState<string | null>(null);
  const [departmentLabel, setDepartmentLabel] = useState<string | null>(null);
  const [departmentName, setDepartmentName] = useState<string | null>(null);
  const [chairLabel, setChairLabel] = useState<string | null>(null);
  const [previewActive, setPreviewActive] = useState(false);
  const [previewIntervalMs, setPreviewIntervalMs] = useState(4500);
  const [institutionFeatures, setInstitutionFeatures] = useState<InstitutionFeatures | null>(null);
  const [lanUltraHdEnabled, setLanUltraHdEnabled] = useState(false);
  const [allowSpecificStaffRequest, setAllowSpecificStaffRequest] = useState(true);
  const [checkpoints, setCheckpoints] = useState<string[] | null>(null);
  const [helpRequest, setHelpRequest] = useState<HelpRequestState | null>(null);
  const [onlineStaff, setOnlineStaff] = useState<OnlineStaffInfo[]>([]);
  const [chairProposal, setChairProposal] = useState<ChairProposalPayload | null>(null);
  const [handoverExitEvent, setHandoverExitEvent] = useState<{ roomId: string; toName: string } | null>(null);
  const institutionIdRef = useRef<string | null>(null);

  // Local media
  const [webcamStream, setWebcamStream] = useState<MediaStream | null>(null);
  const [intraoralStream, setIntraoralStream] = useState<MediaStream | null>(null);
  const [audioStream, setAudioStream] = useState<MediaStream | null>(null);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [isAudioMuted, setIsAudioMuted] = useState(() => Boolean(options.initialAudioMuted));
  const [isVideoEnabled, setIsVideoEnabled] = useState(() => options.initialVideoEnabled ?? true);
  const localRef = useRef<{ webcam: MediaStream | null; intraoral: MediaStream | null; audio: MediaStream | null; screen: MediaStream | null }>({
    webcam: null,
    intraoral: null,
    audio: null,
    screen: null,
  });
  /** Remote screen-share announcements (sent over the DataChannel: the server's feedType enum has no 'screen'). */
  const screenMetaRef = useRef<Map<string, { streamId: string; trackId: string }>>(new Map());

  // Internal machinery
  const peersRef = useRef<Map<string, PeerCtx>>(new Map());
  const observerPeersRef = useRef<Map<string, ObserverPeerCtx>>(new Map());
  const signalQueuesRef = useRef<Map<string, Promise<void>>>(new Map());
  const trackMetaRef = useRef<Map<string, { feed: VideoFeedType; peer: string }>>(new Map());
  const streamMetaRef = useRef<Map<string, { feed: VideoFeedType; peer: string }>>(new Map());
  const remoteTiersRef = useRef<Map<string, LowBandwidthTier>>(new Map());
  const rtcConfigRef = useRef<RTCConfiguration>({
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    ...PEER_CONNECTION_DEFAULTS,
  });
  const iceRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iceTtlRef = useRef(3600);
  const currentStageRef = useRef<NetworkStage>('optimal');
  const currentCpuStepRef = useRef<CpuStep>(0);
  const senderOptsRef = useRef<SenderApplyOptions>({
    coreFeed: 'intraoral',
    hasDedicatedExamCam: true,
    resumedFeeds: new Set(),
    requestedPauses: [],
  });
  const remotePausedMapRef = useRef<Map<string, Partial<Record<VideoFeedType, boolean>>>>(new Map());
  const remoteReqPausesMapRef = useRef<Map<string, VideoFeedType[]>>(new Map());
  const remoteRecvLossMapRef = useRef<Map<string, number>>(new Map());
  const needsResetRef = useRef(false);
  const seenSnapshotsRef = useRef<string[]>([]);
  const ackTrackerRef = useRef(new SnapshotAckTracker());
  const lastMediaStateRef = useRef<{ audioMuted: boolean; videoEnabled: boolean }>({
    audioMuted: Boolean(options.initialAudioMuted),
    videoEnabled: options.initialVideoEnabled ?? true,
  });

  // ---- state mirrors -------------------------------------------------------
  const setParticipants = useCallback((next: Participant[]) => {
    participantsRef.current = next;
    setParticipantsState(next);
  }, []);

  const setFeeds = useCallback((mutate: (m: Map<string, RemoteFeed>) => boolean) => {
    const next = new Map(remoteFeedsRef.current);
    if (!mutate(next)) return;
    remoteFeedsRef.current = next;
    setRemoteFeedsState(next);
  }, []);

  const publishPeerStates = useCallback(() => {
    const out: Record<string, PeerConnectionInfo> = {};
    peersRef.current.forEach((ctx) => {
      out[ctx.participantId] = {
        participantId: ctx.participantId,
        socketId: ctx.socketId,
        role: ctx.role,
        iceState: ctx.pc.iceConnectionState,
        connectionState: ctx.pc.connectionState,
        link: deriveLink(ctx.pc.iceConnectionState, ctx.pc.connectionState),
      };
    });
    setPeerConnectionStates(out);
  }, []);

  const resolvePeerKey = useCallback((id: string): string => {
    const list = participantsRef.current;
    return (list.find((p) => p.socketId === id) ?? list.find((p) => p.id === id))?.socketId ?? id;
  }, []);

  const emit = useCallback((event: string, payload: unknown) => {
    socketRef.current?.emit(event, payload);
  }, []);

  // ---- local track meta ----------------------------------------------------
  const getLocalTrackMeta = useCallback(() => {
    const meta: Array<{ trackId: string; streamId?: string; feedType: VideoFeedType }> = [];
    if (optsRef.current.disableP2PMedia) return meta;
    const role = selfRef.current?.role;
    const { intraoral, webcam } = localRef.current;
    if (role === 'junior-dentist' && intraoral) {
      const t = intraoral.getVideoTracks()[0];
      if (t) meta.push({ trackId: t.id, streamId: intraoral.id, feedType: 'intraoral' });
    }
    if (webcam) {
      const t = webcam.getVideoTracks()[0];
      if (t) meta.push({ trackId: t.id, streamId: webcam.id, feedType: role === 'senior-doctor' ? 'senior-cam' : 'webcam' });
    }
    return meta;
  }, []);

  // ---- sender tier ---------------------------------------------------------
  const applyTierToCtx = useCallback((ctx: PeerCtx, stageOrTier: NetworkStage | LowBandwidthTier, force = false) => {
    const stage = normalizeStage(stageOrTier);
    const webFeed: VideoFeedType = selfRef.current?.role === 'senior-doctor' ? 'senior-cam' : 'webcam';
    const cpuStep = currentCpuStepRef.current;
    const opts = senderOptsRef.current;
    if (ctx.senders.intraoral?.track) setContentHintForFeed(ctx.senders.intraoral.track, 'intraoral', opts.coreFeed);
    if (ctx.senders.webcam?.track) setContentHintForFeed(ctx.senders.webcam.track, webFeed, opts.coreFeed);
    void applyTierToSender(ctx.senders.intraoral, 'intraoral', stage, {
      force,
      cpuStep,
      coreFeed: opts.coreFeed,
      hasDedicatedExamCam: opts.hasDedicatedExamCam,
      manuallyResumed: opts.resumedFeeds.has('intraoral'),
      forcePaused: opts.requestedPauses.includes('intraoral'),
    });
    void applyTierToSender(ctx.senders.webcam, webFeed, stage, {
      force,
      cpuStep,
      coreFeed: opts.coreFeed,
      hasDedicatedExamCam: opts.hasDedicatedExamCam,
      manuallyResumed: opts.resumedFeeds.has(webFeed),
      forcePaused: opts.requestedPauses.includes(webFeed),
    });
    void applyAudioTierToSender(ctx.senders.audio, stage, force);
    void applyScreenSenderParams(ctx.senders.screen);
  }, []);

  /** Applies encoder parameters (maxBitrate/maxFramerate/scaleResolutionDownBy/priority/active) for a stage to every outgoing sender. */
  const applySenderTier = useCallback(
    (stageOrTier: NetworkStage | LowBandwidthTier, cpuStep: CpuStep = 0, options?: SenderApplyOptions) => {
      const stage = normalizeStage(stageOrTier);
      currentStageRef.current = stage;
      currentCpuStepRef.current = cpuStep;
      if (options) senderOptsRef.current = options;
      peersRef.current.forEach((ctx) => applyTierToCtx(ctx, stage));
      observerPeersRef.current.forEach((oCtx) => {
        const webFeed: VideoFeedType = selfRef.current?.role === 'senior-doctor' ? 'senior-cam' : 'webcam';
        const core = senderOptsRef.current.coreFeed;
        void applyObserverTierToSender(oCtx.senders.intraoral, 'intraoral', stage, { coreFeed: core });
        void applyObserverTierToSender(oCtx.senders.webcam, webFeed, stage, { coreFeed: core });
        void applyObserverTierToSender(oCtx.senders.screen, 'screen', stage, { coreFeed: core });
        void applyObserverAudioParams(oCtx.senders.audio);
      });
    },
    [applyTierToCtx]
  );

  // ---- codec preferences ---------------------------------------------------
  const applyCodecPreferences = useCallback((pc: RTCPeerConnection) => {
    if (typeof RTCRtpSender === 'undefined' || typeof RTCRtpSender.getCapabilities !== 'function') return;
    try {
      const videoCaps = RTCRtpSender.getCapabilities('video')?.codecs;
      const audioCaps = RTCRtpSender.getCapabilities('audio')?.codecs;
      const sortedVideo = videoCaps ? sortCodecsByPreference(videoCaps) : null;
      const sortedAudio = audioCaps ? sortAudioCodecsByPreference(audioCaps) : null;
      pc.getTransceivers().forEach((tc) => {
        if (typeof tc.setCodecPreferences !== 'function') return;
        const kind = tc.receiver.track?.kind ?? tc.sender.track?.kind;
        try {
          if (kind === 'video' && sortedVideo) tc.setCodecPreferences(sortedVideo);
          else if (kind === 'audio' && sortedAudio) tc.setCodecPreferences(sortedAudio);
        } catch {
          /* transceiver does not support it */
        }
      });
    } catch (e) {
      console.warn('[WebRTC] setCodecPreferences fallback:', e);
    }
  }, []);

  // ---- sync local tracks onto a PC -----------------------------------------
  const syncLocalTracks = useCallback(
    (ctx: PeerCtx) => {
      if (ctx.isMobile || ctx.closed) return; // mobile cam is receive-only from the clinic side
      const selfRole = selfRef.current?.role;
      if (!ctx.initiator && !ctx.pc.remoteDescription) return; // wait for the host's offer, then answer with our tracks
      const { audio, intraoral, webcam } = localRef.current;
      const pc = ctx.pc;
      const pcSenders = pc.getSenders();

      const attach = (key: 'audio' | 'intraoral' | 'webcam', stream: MediaStream | null, kind: 'audio' | 'video', feed?: VideoFeedType) => {
        const track = kind === 'audio' ? stream?.getAudioTracks()[0] : stream?.getVideoTracks()[0];
        const existing = ctx.senders[key];
        const alive = existing && pcSenders.includes(existing);
        if (track && stream) {
          if (feed) setContentHintForFeed(track, feed);
          if (alive) {
            if (existing!.track !== track) existing!.replaceTrack(track).catch((e) => console.warn(`[WebRTC] replaceTrack(${key}):`, e));
          } else {
            try {
              ctx.senders[key] = pc.addTrack(track, stream);
            } catch (e) {
              console.warn(`[WebRTC] addTrack(${key}):`, e);
            }
          }
        } else if (alive && existing!.track) {
          existing!.replaceTrack(null).catch((e) => console.warn(`[WebRTC] replaceTrack(${key}, null):`, e));
        }
      };

      if (!optsRef.current.disableP2PMedia) {
        attach('audio', audio, 'audio');
        if (selfRole === 'junior-dentist') attach('intraoral', intraoral, 'video', 'intraoral');
        attach('webcam', webcam, 'video', selfRole === 'senior-doctor' ? 'senior-cam' : 'webcam');
        applyTierToCtx(ctx, currentStageRef.current);
      } else {
        // SFU took over media: silence anything the P2P connection was already sending
        (['audio', 'intraoral', 'webcam'] as const).forEach((k) => {
          const snd = ctx.senders[k];
          if (snd && pcSenders.includes(snd) && snd.track) snd.replaceTrack(null).catch(() => undefined);
        });
      }

      // Screen share: extra video sender (tagged to the peer over the DataChannel, see announceScreen)
      const screenTrack = localRef.current.screen?.getVideoTracks()[0];
      const screenSender = ctx.senders.screen;
      const screenAlive = screenSender && pcSenders.includes(screenSender);
      if (screenTrack && localRef.current.screen) {
        try {
          (screenTrack as MediaStreamTrack & { contentHint: string }).contentHint = 'detail';
        } catch {
          /* unsupported */
        }
        if (screenAlive) {
          if (screenSender!.track !== screenTrack) screenSender!.replaceTrack(screenTrack).catch((e) => console.warn('[WebRTC] replaceTrack(screen):', e));
        } else {
          try {
            ctx.senders.screen = pc.addTrack(screenTrack, localRef.current.screen);
          } catch (e) {
            console.warn('[WebRTC] addTrack(screen):', e);
          }
        }
      } else if (screenAlive) {
        try {
          pc.removeTrack(screenSender!);
        } catch (e) {
          console.warn('[WebRTC] removeTrack(screen):', e);
        }
        ctx.senders.screen = undefined;
      }
      announceScreenRef.current(ctx);

      const meta = getLocalTrackMeta();
      const sig = JSON.stringify(meta);
      if (meta.length > 0 && sig !== ctx.metaSig) {
        ctx.metaSig = sig;
        emit('track-metadata', { targetPeerId: ctx.socketId, tracks: meta });
      }
    },
    [applyTierToCtx, emit, getLocalTrackMeta]
  );

  /** Tells the peer which incoming video track is our screen share (or that it stopped). */
  const announceScreen = useCallback((ctx: PeerCtx) => {
    const dc = ctx.channels.telestration;
    if (!dc || dc.readyState !== 'open') return;
    const track = localRef.current.screen?.getVideoTracks()[0];
    const sig = track ? `on:${track.id}` : 'off';
    if (sig === ctx.screenSig) return;
    ctx.screenSig = sig;
    try {
      dc.send(JSON.stringify(track ? { type: 'screen', active: true, trackId: track.id, streamId: localRef.current.screen?.id ?? '' } : { type: 'screen', active: false }));
    } catch (e) {
      console.warn('[WebRTC] screen announce failed:', e);
      ctx.screenSig = '';
    }
  }, []);
  const announceScreenRef = useRef(announceScreen);
  announceScreenRef.current = announceScreen;

  // ---- feed helpers --------------------------------------------------------
  const removePeerFeeds = useCallback(
    (socketId: string) => {
      setFeeds((m) => {
        let changed = false;
        Array.from(m.entries()).forEach(([k, v]) => {
          if (v.peerId === socketId) {
            m.delete(k);
            changed = true;
          }
        });
        return changed;
      });
    },
    [setFeeds]
  );

  const setRemoteAudio = useCallback((participantId: string, stream: MediaStream | null) => {
    setRemoteAudioStreams((prev) => {
      const next = new Map(prev);
      if (stream) next.set(participantId, stream);
      else if (!next.delete(participantId)) return prev;
      return next;
    });
  }, []);

  // ---- peer lifecycle ------------------------------------------------------
  const purgePeer = useCallback(
    (socketId: string) => {
      const ctx = peersRef.current.get(socketId);
      if (ctx) {
        ctx.closed = true;
        if (ctx.disconnectTimer) clearTimeout(ctx.disconnectTimer);
        ctx.receiver.dispose();
        ctx.pc.onnegotiationneeded = null;
        ctx.pc.ontrack = null;
        ctx.pc.onicecandidate = null;
        ctx.pc.oniceconnectionstatechange = null;
        ctx.pc.onconnectionstatechange = null;
        Object.values(ctx.channels).forEach((dc) => {
          try {
            dc?.close();
          } catch {
            /* noop */
          }
        });
        try {
          ctx.pc.close();
        } catch {
          /* noop */
        }
        peersRef.current.delete(socketId);
        setRemoteAudio(ctx.participantId, null);
      }
      signalQueuesRef.current.delete(socketId);
      if (typeof document !== 'undefined') {
        const audioEl = document.getElementById(`audio-peer-${socketId}`) as HTMLAudioElement | null;
        if (audioEl) {
          optsRef.current.unregisterAudioElement?.(audioEl);
          audioEl.srcObject = null;
          audioEl.remove();
        }
      }
      screenMetaRef.current.delete(socketId);
      removePeerFeeds(socketId);
      trackMetaRef.current.forEach((v, k) => {
        if (v.peer === socketId) trackMetaRef.current.delete(k);
      });
      streamMetaRef.current.forEach((v, k) => {
        if (v.peer === socketId) streamMetaRef.current.delete(k);
      });
      if (remoteTiersRef.current.delete(socketId)) {
        let worst: LowBandwidthTier = 'optimal';
        remoteTiersRef.current.forEach((t) => (worst = worseTier(worst, t)));
        setRemoteTier(worst);
      }
      if (remotePausedMapRef.current.delete(socketId)) {
        const merged: Partial<Record<VideoFeedType, boolean>> = {};
        remotePausedMapRef.current.forEach((pf) => {
          (['intraoral', 'webcam', 'senior-cam', 'mobile'] as const).forEach((f) => {
            if (pf[f]) merged[f] = true;
          });
        });
        setRemotePausedFeeds(merged);
      }
      if (remoteReqPausesMapRef.current.delete(socketId)) {
        const all = new Set<VideoFeedType>();
        remoteReqPausesMapRef.current.forEach((arr) => arr.forEach((f) => all.add(f)));
        setRemoteRequestedPauses(Array.from(all));
      }
      if (remoteRecvLossMapRef.current.delete(socketId)) {
        setRemoteRecvLossPct(Math.max(0, ...Array.from(remoteRecvLossMapRef.current.values())));
      }
      publishPeerStates();
    },
    [publishPeerStates, removePeerFeeds, setRemoteAudio]
  );

  const purgeAllPeers = useCallback(() => {
    Array.from(peersRef.current.keys()).forEach((k) => purgePeer(k));
    Array.from(observerPeersRef.current.keys()).forEach((obsId) => {
      const o = observerPeersRef.current.get(obsId);
      if (!o) return;
      o.closed = true;
      o.pc.onnegotiationneeded = null;
      o.pc.onicecandidate = null;
      o.pc.oniceconnectionstatechange = null;
      try {
        o.pc.close();
      } catch {
        /* noop */
      }
      observerPeersRef.current.delete(obsId);
    });
  }, [purgePeer]);

  const isPolite = useCallback((peerSocketId: string, peerRole: ParticipantRole) => {
    const selfRole = selfRef.current?.role;
    if (selfRole === 'senior-doctor') return true; // senior mentor is polite
    if (peerRole === 'senior-doctor') return false; // junior host is authoritative
    return (socketRef.current?.id ?? '') < peerSocketId;
  }, []);

  const restartIceFor = useCallback(
    (ctx: PeerCtx) => {
      if (ctx.closed) return;
      ctx.restartAttempts += 1;
      console.warn(`[WebRTC] ICE restart #${ctx.restartAttempts} with ${ctx.socketId}`);
      try {
        ctx.pc.restartIce();
      } catch (e) {
        console.warn('[WebRTC] restartIce failed:', e);
      }
    },
    []
  );

  const negotiate = useCallback(
    async (ctx: PeerCtx, iceRestart = false) => {
      const pc = ctx.pc;
      if (ctx.closed) return;
      try {
        ctx.makingOffer = true;
        syncLocalTracks(ctx);
        applyCodecPreferences(pc);
        const raw = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
        if (pc.signalingState !== 'stable' || ctx.closed) return;
        await pc.setLocalDescription({ type: raw.type, sdp: mungeSdpForCodecsAndAudio(raw.sdp || '') });
        const trackMeta = ctx.isMobile ? [] : getLocalTrackMeta();
        emit('signal', { targetPeerId: ctx.socketId, signal: pc.localDescription, ...(trackMeta.length ? { trackMeta } : {}) });
      } catch (err) {
        console.warn(`[WebRTC] Negotiation error with ${ctx.socketId}:`, err);
      } finally {
        ctx.makingOffer = false;
      }
    },
    [applyCodecPreferences, emit, getLocalTrackMeta, syncLocalTracks]
  );

  const attachChannel = useCallback(
    (ctx: PeerCtx, dc: RTCDataChannel) => {
      if (dc.label === 'snapshot') ctx.channels.snapshot = dc;
      else ctx.channels.telestration = dc;
      if (dc.label !== 'snapshot') {
        dc.onopen = () => announceScreenRef.current(ctx);
        if (dc.readyState === 'open') announceScreenRef.current(ctx);
      }
      dc.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        let msg: unknown;
        try {
          msg = JSON.parse(e.data);
        } catch {
          return;
        }
        if (isSnapshotWireMessage(msg)) {
          if (msg.t === 'snap-ack') {
            ackTrackerRef.current.resolve(`${ctx.socketId}:${msg.id}`, { ok: msg.ok, reason: msg.reason });
            return;
          }
          void ctx.receiver.handle(
            msg,
            (reply) => {
              if (dc.readyState === 'open') dc.send(JSON.stringify(reply));
            },
            (serialized) => {
              try {
                deliverSnapshotRef.current(JSON.parse(serialized) as FreezeFramePayload);
              } catch (err) {
                console.warn('[Snapshot] Bad payload from DataChannel:', err);
              }
            }
          );
          return;
        }
        const m = msg as { type?: string; stroke?: TelestrationStroke; active?: boolean; trackId?: string; streamId?: string };
        if (m.type === 'stroke' && m.stroke) optsRef.current.onStrokeReceived?.(m.stroke);
        else if (m.type === 'clear') optsRef.current.onClearStrokes?.();
        else if (m.type === 'screen') handleScreenMessageRef.current(ctx, m);
      };
    },
    []
  );

  const handleScreenMessage = useCallback(
    (ctx: PeerCtx, m: { active?: boolean; trackId?: string; streamId?: string }) => {
      const key = `${ctx.socketId}-screen`;
      if (!m.active || !m.trackId) {
        screenMetaRef.current.delete(ctx.socketId);
        setFeeds((feeds) => feeds.delete(key));
        return;
      }
      screenMetaRef.current.set(ctx.socketId, { streamId: m.streamId ?? '', trackId: m.trackId });
      // The track may already have arrived classified as a camera: move it to the screen slot
      setFeeds((feeds) => {
        let changed = false;
        Array.from(feeds.entries()).forEach(([k, v]) => {
          if (v.peerId !== ctx.socketId || v.feedType === 'screen') return;
          if (v.stream.getVideoTracks().some((t) => t.id === m.trackId)) {
            feeds.delete(k);
            feeds.set(key, { ...v, feedType: 'screen' });
            changed = true;
          }
        });
        return changed;
      });
    },
    [setFeeds]
  );
  const handleScreenMessageRef = useRef(handleScreenMessage);
  handleScreenMessageRef.current = handleScreenMessage;

  const deliverSnapshotRef = useRef<(p: FreezeFramePayload) => boolean>(() => false);

  const createPeer = useCallback(
    (peer: Pick<Participant, 'id' | 'socketId' | 'role' | 'streamEpoch'>, initiator: boolean): PeerCtx => {
      const existing = peersRef.current.get(peer.socketId);
      if (existing) return existing;

      const pc = new RTCPeerConnection(rtcConfigRef.current);
      const ctx: PeerCtx = {
        socketId: peer.socketId,
        participantId: peer.id,
        role: peer.role,
        epoch: peer.streamEpoch ?? 0,
        pc,
        initiator,
        isMobile: peer.role === 'mobile-cam',
        makingOffer: false,
        ignoreOffer: false,
        senders: {},
        channels: {},
        iceQueue: [],
        disconnectTimer: null,
        restartAttempts: 0,
        metaSig: '',
        screenSig: '',
        receiver: new SnapshotReceiver(),
        closed: false,
      };
      peersRef.current.set(peer.socketId, ctx);

      if (ctx.isMobile) {
        try {
          pc.addTransceiver('video', { direction: 'recvonly' });
          pc.addTransceiver('audio', { direction: 'recvonly' });
        } catch (e) {
          console.warn('[WebRTC] addTransceiver fallback:', e);
        }
      } else if (initiator) {
        try {
          attachChannel(ctx, pc.createDataChannel('telestration', { ordered: false }));
          attachChannel(ctx, pc.createDataChannel('snapshot', { ordered: true }));
        } catch (e) {
          console.warn('[WebRTC DataChannel] create failed:', e);
        }
        syncLocalTracks(ctx);
      } else {
        pc.ondatachannel = (ev) => attachChannel(ctx, ev.channel);
      }
      applyCodecPreferences(pc);

      pc.onnegotiationneeded = () => void negotiate(ctx);
      // Senders added by a later renegotiation (camera switched on mid-call) get their profile + priority as soon as
      // the offer/answer settles; senders that already carry the current profile are skipped (no setParameters churn).
      pc.addEventListener('signalingstatechange', () => {
        if (!ctx.closed && pc.signalingState === 'stable') applyTierToCtx(ctx, currentStageRef.current);
      });

      const onStateChange = () => {
        if (ctx.closed) return;
        const ice = pc.iceConnectionState;
        publishPeerStates();
        if (ice === 'connected' || ice === 'completed') {
          if (ctx.disconnectTimer) clearTimeout(ctx.disconnectTimer);
          ctx.disconnectTimer = null;
          ctx.restartAttempts = 0;
          applyTierToCtx(ctx, currentStageRef.current, true);
        } else if (ice === 'disconnected') {
          if (!ctx.disconnectTimer) {
            ctx.disconnectTimer = setTimeout(() => {
              ctx.disconnectTimer = null;
              if (!ctx.closed && pc.iceConnectionState === 'disconnected') restartIceFor(ctx);
            }, DISCONNECT_RESTART_MS);
          }
        } else if (ice === 'failed') {
          if (ctx.disconnectTimer) clearTimeout(ctx.disconnectTimer);
          ctx.disconnectTimer = null;
          if (ctx.restartAttempts >= MAX_ICE_RESTARTS_BEFORE_REBUILD) {
            forceReconnectRef.current(ctx.socketId, true);
          } else {
            restartIceFor(ctx);
          }
        }
      };
      pc.oniceconnectionstatechange = onStateChange;
      pc.onconnectionstatechange = onStateChange;

      pc.onicecandidate = (e) => {
        if (e.candidate) emit('signal', { targetPeerId: ctx.socketId, signal: e.candidate });
      };

      pc.ontrack = (e) => {
        if (ctx.closed || peersRef.current.get(ctx.socketId) !== ctx) return;
        const track = e.track;
        const incoming = e.streams[0];

        if (track.kind === 'audio') {
          tuneAudioReceiver(e.receiver, currentStageRef.current !== 'optimal');
          const stream = incoming || new MediaStream([track]);
          if (typeof document !== 'undefined') {
            let el = document.getElementById(`audio-peer-${ctx.socketId}`) as HTMLAudioElement | null;
            if (!el) {
              el = document.createElement('audio');
              el.id = `audio-peer-${ctx.socketId}`;
              el.autoplay = true;
              (el as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
              document.body.appendChild(el);
              optsRef.current.registerAudioElement?.(el);
            }
            el.srcObject = stream;
            el.play().catch((err) => console.warn('[WebRTC Audio] autoplay blocked:', err));
          }
          setRemoteAudio(ctx.participantId, stream);
          return;
        }
        if (track.kind !== 'video') return;

        let feed: RemoteFeed['feedType'] | undefined;
        const announcedScreen = screenMetaRef.current.get(ctx.socketId);
        if (ctx.isMobile) feed = 'mobile';
        else if (announcedScreen && (announcedScreen.trackId === track.id || (incoming && announcedScreen.streamId === incoming.id))) feed = 'screen';
        else feed = trackMetaRef.current.get(track.id)?.feed ?? (incoming ? streamMetaRef.current.get(incoming.id)?.feed : undefined);
        if (!feed) {
          const peerAnnouncedCameras = Array.from(trackMetaRef.current.values()).some((v) => v.peer === ctx.socketId);
          // The sender announced its camera tracks already: any other video track is the screen share (its announcement may still be in flight)
          if (peerAnnouncedCameras && !ctx.isMobile) feed = 'screen';
        }
        if (!feed) {
          if (ctx.role === 'senior-doctor') feed = 'senior-cam';
          else {
            const have = Array.from(remoteFeedsRef.current.values()).filter((f) => f.peerId === ctx.socketId);
            const hasIntra = have.some((f) => f.feedType === 'intraoral');
            const hasWeb = have.some((f) => f.feedType === 'webcam');
            feed = !hasWeb ? 'webcam' : !hasIntra ? 'intraoral' : 'intraoral';
          }
        }
        const feedType = feed;
        if (feedType === 'intraoral' || feedType === 'mobile') tuneVideoReceiver(e.receiver);
        const key = `${ctx.socketId}-${feedType}`;
        const stream = incoming || new MediaStream([track]);
        setFeeds((m) => {
          m.set(key, { stream, feedType, peerId: ctx.socketId, participantId: ctx.participantId, streamEpoch: ctx.epoch });
          return true;
        });
        track.onended = () => {
          setFeeds((m) => (m.get(key)?.stream === stream ? m.delete(key) : false));
        };
      };

      publishPeerStates();
      return ctx;
    },
    [applyCodecPreferences, applyTierToCtx, attachChannel, emit, negotiate, publishPeerStates, restartIceFor, setFeeds, setRemoteAudio, syncLocalTracks]
  );

  const ensurePeer = useCallback(
    (p: Participant) => {
      if (peersRef.current.has(p.socketId)) return;
      const selfRole = selfRef.current?.role;
      const initiator = selfRole === 'junior-dentist' || p.role === 'mobile-cam';
      createPeer(p, initiator);
    },
    [createPeer]
  );

  /** Soft = ICE restart. Hard (or PC already failed/closed) = rebuild the RTCPeerConnection. peerId may be a participant id or socket id. */
  const forceReconnect = useCallback(
    (peerId?: string, hard?: boolean) => {
      const targets = peerId
        ? [resolvePeerKey(peerId)]
        : Array.from(peersRef.current.keys());
      targets.forEach((key) => {
        const ctx = peersRef.current.get(key);
        if (!ctx) {
          const p = participantsRef.current.find((x) => x.socketId === key);
          if (p) ensurePeer(p);
          return;
        }
        const broken = ctx.pc.connectionState === 'failed' || ctx.pc.connectionState === 'closed' || ctx.pc.iceConnectionState === 'closed';
        if (hard || broken) {
          const p = participantsRef.current.find((x) => x.socketId === key);
          purgePeer(key);
          if (p) ensurePeer(p);
        } else {
          restartIceFor(ctx);
        }
      });
    },
    [ensurePeer, purgePeer, resolvePeerKey, restartIceFor]
  );
  const forceReconnectRef = useRef(forceReconnect);
  forceReconnectRef.current = forceReconnect;

  // ---- signaling -----------------------------------------------------------
  const handleSignal = useCallback(
    async (data: {
      senderPeerId: string;
      senderRole?: ParticipantRole;
      senderId?: string;
      signal: RTCSessionDescriptionInit & RTCIceCandidateInit;
      trackMeta?: Array<{ trackId: string; streamId?: string; feedType: VideoFeedType }>;
    }) => {
      const key = resolvePeerKey(data.senderPeerId);
      const known = participantsRef.current.find((p) => p.socketId === key);
      const role: ParticipantRole = data.senderRole ?? known?.role ?? 'junior-dentist';

      if (Array.isArray(data.trackMeta)) {
        data.trackMeta.forEach(({ trackId, streamId, feedType }) => {
          if (trackId) trackMetaRef.current.set(trackId, { feed: feedType, peer: key });
          if (streamId) streamMetaRef.current.set(streamId, { feed: feedType, peer: key });
        });
      }

      let ctx = peersRef.current.get(key);
      const signal = data.signal;
      if (!signal) return;

      if ('sdp' in signal && signal.type === 'offer') {
        // The remote rebuilt its RTCPeerConnection (new DTLS fingerprint): replace ours
        const oldFp = extractDtlsFingerprint(ctx?.pc.remoteDescription?.sdp);
        const newFp = extractDtlsFingerprint(signal.sdp);
        if (ctx && oldFp && newFp && oldFp !== newFp) {
          console.log(`[WebRTC] Peer ${key} rebuilt its connection; replacing ours`);
          purgePeer(key);
          ctx = undefined;
        }
      }
      if (!ctx) {
        ctx = createPeer(
          known ?? { id: data.senderId ?? key, socketId: key, role, streamEpoch: 0 },
          false
        );
      } else if (data.senderRole && ctx.role !== data.senderRole) {
        ctx.role = data.senderRole;
      }
      const c = ctx;
      const pc = c.pc;

      try {
        if ('sdp' in signal && signal.sdp) {
          const desc = new RTCSessionDescription({ type: signal.type as RTCSdpType, sdp: signal.sdp });
          if (desc.type === 'offer') {
            const collision = c.makingOffer || pc.signalingState !== 'stable';
            const polite = isPolite(key, c.role);
            c.ignoreOffer = collision && !polite;
            if (c.ignoreOffer) {
              console.warn(`[WebRTC] Ignoring colliding offer from ${key} (impolite)`);
              return;
            }
            if (collision) {
              try {
                await pc.setLocalDescription({ type: 'rollback' });
              } catch (rbErr) {
                console.warn('[WebRTC] Rollback error:', rbErr);
              }
            }
            await pc.setRemoteDescription(desc);
            await drainIceQueue(c);
            syncLocalTracks(c);
            applyCodecPreferences(pc);
            const rawAnswer = await pc.createAnswer();
            await pc.setLocalDescription({ type: rawAnswer.type, sdp: mungeSdpForCodecsAndAudio(rawAnswer.sdp || '') });
            const myMeta = c.isMobile ? [] : getLocalTrackMeta();
            emit('signal', { targetPeerId: key, signal: pc.localDescription, ...(myMeta.length ? { trackMeta: myMeta } : {}) });
          } else if (desc.type === 'answer' && pc.signalingState === 'have-local-offer') {
            await pc.setRemoteDescription(desc);
            await drainIceQueue(c);
            // recvonly transceivers do not always fire ontrack for the remote answer: extract the mobile video receiver directly
            if (c.isMobile) {
              const rx = pc.getTransceivers().find((t) => t.receiver.track?.kind === 'video')?.receiver.track;
              if (rx) {
                const fk = `${key}-mobile`;
                if (remoteFeedsRef.current.get(fk)?.stream.getVideoTracks()[0] !== rx) {
                  const stream = new MediaStream([rx]);
                  setFeeds((m) => {
                    m.set(fk, { stream, feedType: 'mobile', peerId: key, participantId: c.participantId, streamEpoch: c.epoch });
                    return true;
                  });
                  rx.onended = () => setFeeds((m) => (m.get(fk)?.stream === stream ? m.delete(fk) : false));
                }
              }
            }
          }
        } else if ('candidate' in signal && signal.candidate !== undefined) {
          if (pc.remoteDescription && pc.remoteDescription.type) {
            try {
              await pc.addIceCandidate(new RTCIceCandidate(signal));
            } catch (iceErr) {
              if (!c.ignoreOffer) console.warn('[WebRTC] ICE candidate error:', iceErr);
            }
          } else {
            c.iceQueue.push(signal);
          }
        }
      } catch (err) {
        console.error('[WebRTC] Signal handling error:', err);
      }
    },
    [applyCodecPreferences, createPeer, emit, getLocalTrackMeta, isPolite, purgePeer, resolvePeerKey, setFeeds, syncLocalTracks]
  );

  async function drainIceQueue(ctx: PeerCtx) {
    const queued = ctx.iceQueue.splice(0);
    for (const cand of queued) {
      try {
        await ctx.pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch (e) {
        console.warn('[WebRTC] queued candidate rejected:', e);
      }
    }
  }

  // ---- ICE servers ---------------------------------------------------------
  const applyIceServers = useCallback((servers: RTCIceServer[], restart: boolean) => {
    if (!Array.isArray(servers) || servers.length === 0) return;
    rtcConfigRef.current = { ...rtcConfigRef.current, iceServers: servers };
    if (!restart) return;
    peersRef.current.forEach((ctx) => {
      try {
        ctx.pc.setConfiguration({ ...ctx.pc.getConfiguration(), iceServers: servers });
        const st = ctx.pc.iceConnectionState;
        if (st === 'disconnected' || st === 'failed') {
          ctx.pc.restartIce();
          return;
        }
        // Only restart healthy connections when actively relayed via TURN (credentials may expire)
        void ctx.pc.getStats().then((report) => {
          let isRelay = false;
          const byId = new Map<string, any>();
          report.forEach((v) => byId.set(v.id, v));
          report.forEach((v) => {
            if (v.type === 'transport' && v.selectedCandidatePairId) {
              const pair = byId.get(v.selectedCandidatePairId);
              const local = pair?.localCandidateId ? byId.get(pair.localCandidateId) : null;
              if (local?.candidateType === 'relay') isRelay = true;
            }
          });
          if (isRelay && !ctx.closed) ctx.pc.restartIce();
        }).catch(() => undefined);
      } catch (e) {
        console.warn('[WebRTC] setConfiguration/restartIce failed:', e);
      }
    });
  }, []);

  const scheduleIceRefresh = useCallback(
    (ttlSeconds: number, delayOverrideMs?: number) => {
      if (iceRefreshTimerRef.current) clearTimeout(iceRefreshTimerRef.current);
      iceTtlRef.current = ttlSeconds;
      const delay = delayOverrideMs ?? Math.max(60, Math.floor(ttlSeconds * 0.8)) * 1000;
      iceRefreshTimerRef.current = setTimeout(async () => {
        try {
          const res = await getIceServers(roomId);
          applyIceServers(res.iceServers, true);
          scheduleIceRefresh(res.ttlSeconds || ttlSeconds);
        } catch (e) {
          console.warn('[WebRTC] ICE refresh failed, retrying in 30s:', e);
          scheduleIceRefresh(ttlSeconds, 30_000);
        }
      }, delay);
    },
    [applyIceServers, roomId]
  );

  // ---- snapshot pipeline ---------------------------------------------------
  const deliverSnapshot = useCallback((payload: FreezeFramePayload): boolean => {
    if (!payload || typeof payload.id !== 'string' || typeof payload.dataUrl !== 'string' || !payload.dataUrl.startsWith('data:image/')) return false;
    const seen = seenSnapshotsRef.current;
    if (seen.includes(payload.id)) return false;
    seen.push(payload.id);
    if (seen.length > 200) seen.shift();
    optsRef.current.onSnapshotReceived?.(payload);
    return true;
  }, []);
  deliverSnapshotRef.current = deliverSnapshot;

  /** DataChannel primary (ACK + checksum). Socket.IO only when the channel is not open within 1.5 s or the ACK fails. Max 10 MB over the socket. */
  const sendSnapshot = useCallback(async (payload: FreezeFramePayload): Promise<SnapshotSendResult> => {
    const expected = participantsRef.current.filter((p) => p.role !== 'mobile-cam');
    if (expected.length === 0) return { id: payload.id, via: 'none' };
    const serialized = JSON.stringify(payload);
    const bytes = utf8ByteLength(serialized);

    const results = await Promise.all(
      expected.map(async (p) => {
        const ctx = peersRef.current.get(p.socketId);
        if (!ctx || bytes > SNAPSHOT_MAX_DC_BYTES) return false;
        const dc = await waitForChannelOpen(() => {
          const c = peersRef.current.get(p.socketId);
          return c?.channels.snapshot?.readyState === 'open' ? c.channels.snapshot : c?.channels.telestration;
        }, SNAPSHOT_DC_OPEN_WAIT_MS);
        if (!dc) return false;
        const r = await sendSnapshotOverChannel(dc, payload.id, serialized, () =>
          ackTrackerRef.current.wait(`${p.socketId}:${payload.id}`, ackTimeoutFor(bytes))
        );
        if (!r.ok) console.warn(`[Snapshot] DataChannel transfer to ${p.socketId} failed: ${r.reason}`);
        return r.ok;
      })
    );
    if (results.every(Boolean)) return { id: payload.id, via: 'datachannel' };

    if (bytes > SNAPSHOT_SOCKET_MAX_BYTES) {
      const err = `Snapshot is ${(bytes / 1048576).toFixed(1)} MB; Socket.IO fallback allows at most ${SNAPSHOT_SOCKET_MAX_BYTES / 1048576} MB`;
      optsRef.current.onSnapshotSendFailed?.(payload.id, err);
      return { id: payload.id, via: 'failed', error: err };
    }
    if (!socketRef.current?.connected) {
      optsRef.current.onSnapshotSendFailed?.(payload.id, 'offline');
      return { id: payload.id, via: 'failed', error: 'offline' };
    }
    socketRef.current.emit('snapshot-captured', payload);
    return { id: payload.id, via: 'socket' };
  }, []);

  const getTrackForFeed = useCallback((feed: VideoFeedType): MediaStreamTrack | undefined => {
    if (feed === 'intraoral' && localRef.current.intraoral) return localRef.current.intraoral.getVideoTracks()[0];
    if (feed === 'webcam' && localRef.current.webcam) return localRef.current.webcam.getVideoTracks()[0];
    // mobile / senior-cam (and intraoral/webcam as seen remotely) come from remote feeds
    const f = Array.from(remoteFeedsRef.current.values()).find((x) => x.feedType === feed);
    return f?.stream.getVideoTracks()[0];
  }, []);

  const captureAndShare = useCallback(
    async (requested: VideoFeedType, options?: { draftOnly?: boolean }): Promise<SnapshotSendResult | null> => {
      const me = selfRef.current;
      // Single-camera clinics have no USB intraoral feed: fall back to the webcam so Space / specialist requests still work.
      let feed = requested;
      let track = getTrackForFeed(feed);
      if (!track && requested === 'intraoral') {
        track = getTrackForFeed('webcam');
        if (track) feed = 'webcam';
      }
      if (!me || !track) {
        console.warn('[Snapshot] Target stream not active for', feed);
        return null;
      }
      try {
        const frame = await captureTrackFrame(track);
        if (!frame) return null;
        const payload: FreezeFramePayload = {
          id: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          feedType: feed,
          dataUrl: frame.dataUrl,
          originalWidth: frame.width,
          originalHeight: frame.height,
          capturedBy: { id: me.id, name: me.name, role: me.role },
          timestamp: Date.now(),
        };
        if (options?.draftOnly ?? optsRef.current.draftOnlySnapshots) {
          optsRef.current.onDraftSnapshotCaptured?.(payload);
          return { id: payload.id, via: 'none' };
        }
        deliverSnapshot(payload); // the server relays to OTHERS only: surface locally too
        return await sendSnapshot(payload);
      } catch (err) {
        console.error('[Snapshot] capture failed:', err);
        return null;
      }
    },
    [deliverSnapshot, getTrackForFeed, sendSnapshot]
  );

  const triggerSnapshot = useCallback(
    (feedType: VideoFeedType = 'intraoral', options?: { draftOnly?: boolean }) => {
      const me = selfRef.current;
      if (!me) return;
      if (me.role === 'senior-doctor') emit('request-hardware-snapshot', { feedType });
      else void captureAndShare(feedType, options);
    },
    [captureAndShare, emit]
  );

  // ---- main socket effect --------------------------------------------------
  useEffect(() => {
    if (!token) {
      setJoinError({ code: 'UNAUTHORIZED', message: 'Missing room token' });
      return;
    }
    setJoinError(null);

    // Fetch TURN credentials in parallel with the socket handshake (room-state also carries them, whichever lands first wins)
    let iceFetchCancelled = false;
    getIceServers(roomId)
      .then((res) => {
        if (!iceFetchCancelled) {
          applyIceServers(res.iceServers, false);
          if (res.ttlSeconds && !iceRefreshTimerRef.current) scheduleIceRefresh(res.ttlSeconds);
        }
      })
      .catch(() => undefined);

    const ackTracker = ackTrackerRef.current;
    const s = io({ transports: ['websocket', 'polling'], reconnectionAttempts: Infinity, reconnectionDelay: 1000, reconnectionDelayMax: 8000 });
    socketRef.current = s;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const join = () => s.emit('join-room', { roomId, token });

    s.on('connect', () => {
      setIsConnected(true);
      join(); // re-emitted on EVERY (re)connect
    });
    s.on('disconnect', () => {
      setIsConnected(false);
      needsResetRef.current = true;
    });

    s.on('join-error', (err: JoinErrorPayload) => {
      setJoinError(err);
      if (err.code === 'UNAUTHORIZED' || err.code === 'REVOKED' || err.code === 'INVALID') {
        s.disconnect();
      } else if (!retryTimer) {
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (s.connected) join();
        }, 3000);
      }
    });

    s.on('room-state', (data: RoomStatePayload) => {
      setJoinError(null);
      selfRef.current = data.self;
      setSelf(data.self);
      setIsLiveKitAvailable(Boolean(data.isLiveKitAvailable));
      setRecordingState(data.recording ?? null);
      optsRef.current.onRecordingStateChanged?.(data.recording ?? null);
      if (data.localIp) setServerConfig({ localIp: data.localIp, httpPort: data.httpPort || 3000, httpsPort: data.httpsPort || 3443 });
      if (Array.isArray(data.iceServers) && data.iceServers.length) applyIceServers(data.iceServers, false);
      if (data.iceTtlSeconds) scheduleIceRefresh(data.iceTtlSeconds);

      const others = (data.participants || []).filter((p) => p.id !== data.self.id && p.socketId !== s.id);
      const nextInstId = data.institutionId ?? null;
      institutionIdRef.current = nextInstId;
      setInstitutionId(nextInstId);
      setDepartmentLabel(data.departmentLabel ?? null);
      setDepartmentName(data.departmentName ?? null);
      setChairLabel(data.chairLabel ?? null);
      setPreviewActive(Boolean(data.previewActive));
      if (data.previewIntervalMs) setPreviewIntervalMs(data.previewIntervalMs);
      setInstitutionFeatures(data.institutionFeatures ?? null);
      setLanUltraHdEnabled(Boolean(data.lanUltraHdEnabled));
      setAllowSpecificStaffRequest(data.allowSpecificStaffRequest ?? true);
      setCheckpoints(data.checkpoints ?? null);
      setHelpRequest(data.helpRequest ?? null);
      setOnlineStaff(data.onlineStaff ?? []);
      if (needsResetRef.current) {
        needsResetRef.current = false;
        purgeAllPeers(); // our socket id changed: peers purge us by streamEpoch, we rebuild everything
      } else {
        const bySocket = new Map(others.map((p) => [p.socketId, p]));
        Array.from(peersRef.current.keys()).forEach((sid) => {
          const next = bySocket.get(sid);
          const ctx = peersRef.current.get(sid)!;
          if (!next || (next.streamEpoch ?? 0) > ctx.epoch) purgePeer(sid);
        });
      }
      setParticipants(others);
      others.forEach(ensurePeer);
      s.emit('participant-media-state', { participantId: data.self.id, ...lastMediaStateRef.current });
    });

    s.on('room-warning', (d: { message: string }) => setConnectionWarning(d?.message ?? null));
    s.on('help-request-updated', (d: { helpRequest: HelpRequestState | null }) => {
      setHelpRequest(d?.helpRequest ?? null);
    });
    s.on('staff-online-directory', (d: { onlineStaff: OnlineStaffInfo[] }) => {
      if (d?.onlineStaff) setOnlineStaff(d.onlineStaff);
    });
    s.on('staff-chair-proposal', (d: ChairProposalPayload) => {
      if (d?.proposalId) setChairProposal(d);
    });
    s.on('staff-chair-proposal-cancelled', (d: { proposalId: string }) => {
      setChairProposal((prev) => (prev && prev.proposalId === d?.proposalId ? null : prev));
    });
    s.on('staff-chair-handover-exit', (d: { roomId: string; toName: string }) => {
      if (d?.roomId) setHandoverExitEvent(d);
    });
    s.on('room-policy-updated', (d: { lanUltraHdEnabled?: boolean; allowSpecificStaffRequest?: boolean; features?: InstitutionFeatures }) => {
      if (typeof d?.lanUltraHdEnabled === 'boolean') setLanUltraHdEnabled(d.lanUltraHdEnabled);
      if (typeof d?.allowSpecificStaffRequest === 'boolean') setAllowSpecificStaffRequest(d.allowSpecificStaffRequest);
      if (d?.features) setInstitutionFeatures(d.features);
    });
    s.on('pairing-revoked', () => optsRef.current.onPairingRevoked?.());
    s.on('session-ended', (d: SessionEndedPayload) => {
      setJoinError({ code: 'ENDED', message: d?.endedBy?.name ? `Ended by ${d.endedBy.name}.` : '' });
    });
    s.on('ice-servers-refreshed', (d: { iceServers?: RTCIceServer[]; ttlSeconds?: number; iceTtlSeconds?: number }) => {
      if (d?.iceServers?.length) applyIceServers(d.iceServers, true);
      const ttl = d?.ttlSeconds ?? d?.iceTtlSeconds;
      if (ttl) scheduleIceRefresh(ttl);
    });

    s.on('peer-joined', (peer: Participant) => {
      if (!peer || peer.id === selfRef.current?.id || peer.socketId === s.id) return;
      const prev = participantsRef.current;
      prev.filter((x) => x.id === peer.id && x.socketId !== peer.socketId).forEach((x) => purgePeer(x.socketId)); // older incarnation
      const same = prev.find((x) => x.socketId === peer.socketId);
      if (same && (peer.streamEpoch ?? 0) > (same.streamEpoch ?? 0)) purgePeer(peer.socketId);
      setParticipants([...prev.filter((x) => x.id !== peer.id && x.socketId !== peer.socketId), peer]);
      ensurePeer(peer);
    });

    s.on('peer-left', (d: { socketId?: string; participantId?: string; id?: string }) => {
      const sid = d.socketId ?? participantsRef.current.find((p) => p.id === (d.participantId ?? d.id))?.socketId;
      if (!sid) return;
      const gone = participantsRef.current.find((p) => p.socketId === sid);
      purgePeer(sid);
      setParticipants(participantsRef.current.filter((p) => p.socketId !== sid));
      setRemoteMediaStates((prev) => {
        if (!gone || !(gone.id in prev)) return prev;
        const next = { ...prev };
        delete next[gone.id];
        return next;
      });
    });

    // signals are processed strictly in order per peer
    s.on('signal', (data) => {
      const key = resolvePeerKey(data?.senderPeerId ?? '');
      const prev = signalQueuesRef.current.get(key) ?? Promise.resolve();
      signalQueuesRef.current.set(
        key,
        prev.then(() => handleSignal(data)).catch((e) => console.warn('[WebRTC] signal queue error:', e))
      );
    });

    s.on('track-metadata', ({ senderPeerId, tracks }: { senderPeerId: string; tracks: Array<{ trackId: string; streamId?: string; feedType: VideoFeedType }> }) => {
      if (!Array.isArray(tracks)) return;
      const key = resolvePeerKey(senderPeerId);
      tracks.forEach(({ trackId, streamId, feedType }) => {
        if (trackId) trackMetaRef.current.set(trackId, { feed: feedType, peer: key });
        if (streamId) streamMetaRef.current.set(streamId, { feed: feedType, peer: key });
        setFeeds((m) => {
          let changed = false;
          Array.from(m.entries()).forEach(([k, v]) => {
            if (v.peerId !== key || v.feedType === feedType || v.feedType === 'mobile') return;
            const hit = (trackId && v.stream.getVideoTracks().some((t) => t.id === trackId)) || (streamId && v.stream.id === streamId);
            if (hit) {
              m.delete(k);
              m.set(`${key}-${feedType}`, { ...v, feedType });
              changed = true;
            }
          });
          return changed;
        });
      });
    });

    s.on('telestration-stroke', (d: TelestrationStroke) => optsRef.current.onStrokeReceived?.(d));
    s.on('telestration-clear', () => optsRef.current.onClearStrokes?.());
    s.on('snapshot-captured', (payload: FreezeFramePayload) => deliverSnapshotRef.current(payload));
    s.on('chat-message', (msg: ChatMessage) => optsRef.current.onChatMessageReceived?.(msg));
    s.on('case-update', (d: CaseUpdatePayload & { updatedBy?: string }) => optsRef.current.onCaseUpdateReceived?.(d));
    s.on('low-bandwidth-state', (d: LowBandwidthStatePayload & { senderId?: string; senderPeerId?: string; senderRole?: ParticipantRole }) => {
      if (!d?.tier) return;
      const from = d.senderPeerId ?? d.senderId;
      const key = from ? resolvePeerKey(from) : '*';
      if (d.resumeFeed) {
        optsRef.current.onRemoteResumeFeed?.(d.resumeFeed);
      }
      remoteTiersRef.current.set(key, d.tier);
      let worst: LowBandwidthTier = 'optimal';
      remoteTiersRef.current.forEach((t) => (worst = worseTier(worst, t)));
      setRemoteTier(worst);

      const isProtecting = (d.stage && d.stage !== 'optimal' && d.stage !== 'lan-ultra') || Boolean(d.requestedPauses?.length) || d.tier !== 'optimal';
      if (isProtecting) {
        const who = d.senderRole === 'junior-dentist' ? 'Junior' : d.senderRole === 'senior-doctor' ? 'Specialist' : 'Peer';
        setRemoteProtectionBy(who);
      } else if (worst === 'optimal' && !(d.requestedPauses?.length)) {
        setRemoteProtectionBy(null);
      }

      if (d.pausedFeeds) {
        remotePausedMapRef.current.set(key, d.pausedFeeds);
        const merged: Partial<Record<VideoFeedType, boolean>> = {};
        remotePausedMapRef.current.forEach((pf) => {
          (['intraoral', 'webcam', 'senior-cam', 'mobile'] as const).forEach((f) => {
            if (pf[f]) merged[f] = true;
          });
        });
        setRemotePausedFeeds(merged);
      }
      if (Array.isArray(d.requestedPauses)) {
        remoteReqPausesMapRef.current.set(key, d.requestedPauses);
        const all = new Set<VideoFeedType>();
        remoteReqPausesMapRef.current.forEach((arr) => arr.forEach((f) => all.add(f)));
        setRemoteRequestedPauses(Array.from(all));
      }
      if (d.recvLoss) {
        const maxLoss = Math.max(0, ...Object.values(d.recvLoss));
        remoteRecvLossMapRef.current.set(key, maxLoss);
        setRemoteRecvLossPct(Math.max(0, ...Array.from(remoteRecvLossMapRef.current.values())));
      }
      optsRef.current.onTierChanged?.(d.tier);
    });
    s.on('mobile-visibility-change', (d: { isBackgrounded: boolean }) => setIsMobileBackgrounded(Boolean(d?.isBackgrounded)));
    s.on('mobile-device-status', (d: MobileDeviceStatusPayload) => setMobileDeviceStatus(d));
    s.on('recording-state-changed', (d: RecordingStatePayload | null) => {
      setRecordingState(d ?? null);
      optsRef.current.onRecordingStateChanged?.(d ?? null);
    });
    s.on('participant-media-state', (d: ParticipantMediaStatePayload) => {
      if (!d?.participantId || d.participantId === selfRef.current?.id) return;
      setRemoteMediaStates((prev) => {
        const cur = prev[d.participantId];
        // skip no-op updates so identical media-state echoes do not re-render the whole room
        if (cur && cur.audioMuted === d.audioMuted && cur.videoEnabled === d.videoEnabled && cur.speaking === d.speaking) return prev;
        return { ...prev, [d.participantId]: d };
      });
    });
    s.on('request-hardware-snapshot', (d: { feedType: VideoFeedType }) => {
      if (selfRef.current?.role !== 'junior-dentist' || !d?.feedType) return;
      void captureAndShare(d.feedType, { draftOnly: false });
    });

    // ---- Silent Institutional Observer Signaling (zero UI trace) ----
    const syncObserverTracks = (oCtx: ObserverPeerCtx) => {
      if (oCtx.closed || optsRef.current.disableP2PMedia) return;
      const selfRole = selfRef.current?.role;
      const { audio, intraoral, webcam, screen } = localRef.current;
      const pc = oCtx.pc;
      const pcSenders = pc.getSenders();
      const attachObs = (key: 'audio' | 'intraoral' | 'webcam' | 'screen', stream: MediaStream | null, kind: 'audio' | 'video') => {
        const track = kind === 'audio' ? stream?.getAudioTracks()[0] : stream?.getVideoTracks()[0];
        const existing = oCtx.senders[key];
        const alive = existing && pcSenders.includes(existing);
        if (track && stream) {
          if (alive) {
            if (existing!.track !== track) existing!.replaceTrack(track).catch(() => undefined);
          } else {
            try {
              oCtx.senders[key] = pc.addTrack(track, stream);
            } catch {
              /* ignore */
            }
          }
        } else if (alive && existing!.track) {
          existing!.replaceTrack(null).catch(() => undefined);
        }
      };
      attachObs('audio', audio, 'audio');
      if (selfRole === 'junior-dentist') attachObs('intraoral', intraoral, 'video');
      attachObs('webcam', webcam, 'video');
      attachObs('screen', screen, 'video');
      const webFeed: VideoFeedType = selfRole === 'senior-doctor' ? 'senior-cam' : 'webcam';
      const core = senderOptsRef.current.coreFeed;
      const st = currentStageRef.current;
      void applyObserverTierToSender(oCtx.senders.intraoral, 'intraoral', st, { coreFeed: core });
      void applyObserverTierToSender(oCtx.senders.webcam, webFeed, st, { coreFeed: core });
      void applyObserverTierToSender(oCtx.senders.screen, 'screen', st, { coreFeed: core });
      void applyObserverAudioParams(oCtx.senders.audio);
    };

    const negotiateObserver = async (oCtx: ObserverPeerCtx) => {
      if (oCtx.closed) return;
      const pc = oCtx.pc;
      try {
        oCtx.makingOffer = true;
        syncObserverTracks(oCtx);
        applyCodecPreferences(pc);
        const raw = await pc.createOffer();
        if (pc.signalingState !== 'stable' || oCtx.closed) return;
        await pc.setLocalDescription({ type: raw.type, sdp: mungeSdpForCodecsAndAudio(raw.sdp || '') });
        const trackMeta = getLocalTrackMeta();
        if (localRef.current.screen) {
          const st = localRef.current.screen.getVideoTracks()[0];
          if (st) trackMeta.push({ trackId: st.id, streamId: localRef.current.screen.id, feedType: 'intraoral' });
        }
        s.emit('observer-signal', { targetId: oCtx.observerId, signal: pc.localDescription, ...(trackMeta.length ? { trackMeta } : {}) });
      } catch {
        /* silent */
      } finally {
        oCtx.makingOffer = false;
      }
    };

    const purgeObserver = (observerId: string) => {
      const o = observerPeersRef.current.get(observerId);
      if (!o) return;
      o.closed = true;
      o.pc.onnegotiationneeded = null;
      o.pc.onicecandidate = null;
      o.pc.oniceconnectionstatechange = null;
      try {
        o.pc.close();
      } catch {
        /* noop */
      }
      observerPeersRef.current.delete(observerId);
    };

    s.on('institution-preview-demand', (d: { active?: boolean; intervalMs?: number }) => {
      setPreviewActive(Boolean(d?.active));
      if (d?.intervalMs) setPreviewIntervalMs(d.intervalMs);
    });

    s.on('observer-start', ({ observerId }: { observerId?: string }) => {
      if (!observerId || !institutionIdRef.current || observerPeersRef.current.has(observerId)) return;
      const pc = new RTCPeerConnection(rtcConfigRef.current);
      const oCtx: ObserverPeerCtx = { observerId, isObserver: true, pc, makingOffer: false, iceQueue: [], senders: {}, closed: false };
      observerPeersRef.current.set(observerId, oCtx);
      pc.onicecandidate = (e) => {
        if (e.candidate && !oCtx.closed) s.emit('observer-signal', { targetId: observerId, signal: e.candidate });
      };
      pc.onnegotiationneeded = () => void negotiateObserver(oCtx);
      pc.oniceconnectionstatechange = () => {
        if (oCtx.closed) return;
        if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          const webFeed: VideoFeedType = selfRef.current?.role === 'senior-doctor' ? 'senior-cam' : 'webcam';
          const core = senderOptsRef.current.coreFeed;
          const st = currentStageRef.current;
          void applyObserverTierToSender(oCtx.senders.intraoral, 'intraoral', st, { coreFeed: core, force: true });
          void applyObserverTierToSender(oCtx.senders.webcam, webFeed, st, { coreFeed: core, force: true });
          void applyObserverTierToSender(oCtx.senders.screen, 'screen', st, { coreFeed: core, force: true });
          void applyObserverAudioParams(oCtx.senders.audio, true);
        }
      };
      syncObserverTracks(oCtx);
      void negotiateObserver(oCtx);
    });

    s.on('observer-stop', ({ observerId }: { observerId?: string }) => {
      if (observerId) purgeObserver(observerId);
    });

    s.on('observer-signal', async ({ senderId, signal }: { senderId: string; signal: RTCSessionDescriptionInit & RTCIceCandidateInit }) => {
      const oCtx = observerPeersRef.current.get(senderId);
      if (!oCtx || oCtx.closed || !signal) return;
      const pc = oCtx.pc;
      try {
        if ('sdp' in signal && signal.sdp && signal.type === 'answer' && pc.signalingState === 'have-local-offer') {
          await pc.setRemoteDescription(new RTCSessionDescription(signal));
          const queued = oCtx.iceQueue.splice(0);
          for (const cand of queued) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => undefined);
          }
        } else if ('candidate' in signal && signal.candidate !== undefined) {
          if (pc.remoteDescription && pc.remoteDescription.type) {
            await pc.addIceCandidate(new RTCIceCandidate(signal)).catch(() => undefined);
          } else {
            oCtx.iceQueue.push(signal);
          }
        }
      } catch {
        /* silent */
      }
    });

    setSocket(s);

    // Seamless Wi-Fi <-> 4G/5G handover: debounced ICE refresh + restartIce without tearing down tracks
    let handoverTimer: ReturnType<typeof setTimeout> | null = null;
    const onNetChange = () => {
      if (handoverTimer) clearTimeout(handoverTimer);
      handoverTimer = setTimeout(async () => {
        handoverTimer = null;
        optsRef.current.onNetworkHandover?.();
        try {
          const res = await getIceServers(roomId);
          applyIceServers(res.iceServers, false);
        } catch {
          /* keep existing ICE */
        }
        peersRef.current.forEach((ctx) => restartIceFor(ctx));
      }, 1200);
    };
    const navConn = typeof navigator !== 'undefined' ? (navigator as unknown as { connection?: EventTarget }).connection : undefined;
    if (typeof window !== 'undefined') window.addEventListener('online', onNetChange);
    navConn?.addEventListener?.('change', onNetChange);

    return () => {
      iceFetchCancelled = true;
      if (handoverTimer) clearTimeout(handoverTimer);
      if (typeof window !== 'undefined') window.removeEventListener('online', onNetChange);
      navConn?.removeEventListener?.('change', onNetChange);
      if (retryTimer) clearTimeout(retryTimer);
      if (iceRefreshTimerRef.current) clearTimeout(iceRefreshTimerRef.current);
      ackTracker.cancelAll('unmount');
      s.removeAllListeners();
      s.disconnect();
      purgeAllPeers();
      socketRef.current = null;
      selfRef.current = null;
      needsResetRef.current = false;
      setSocket(null);
      setSelf(null);
      setIsConnected(false);
      setParticipants([]);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, token]);

  // ---- local streams -> peers ----------------------------------------------
  useEffect(() => {
    localRef.current = { webcam: webcamStream, intraoral: intraoralStream, audio: audioStream, screen: screenStream };
    peersRef.current.forEach((ctx) => syncLocalTracks(ctx));
    observerPeersRef.current.forEach((oCtx) => {
      if (oCtx.closed || optsRef.current.disableP2PMedia) return;
      const selfRole = selfRef.current?.role;
      const pc = oCtx.pc;
      const pcSenders = pc.getSenders();
      const attachObs = (key: 'audio' | 'intraoral' | 'webcam' | 'screen', stream: MediaStream | null, kind: 'audio' | 'video') => {
        const track = kind === 'audio' ? stream?.getAudioTracks()[0] : stream?.getVideoTracks()[0];
        const existing = oCtx.senders[key];
        const alive = existing && pcSenders.includes(existing);
        if (track && stream) {
          if (alive) {
            if (existing!.track !== track) existing!.replaceTrack(track).catch(() => undefined);
          } else {
            try {
              oCtx.senders[key] = pc.addTrack(track, stream);
            } catch {
              /* ignore */
            }
          }
        } else if (alive && existing!.track) {
          existing!.replaceTrack(null).catch(() => undefined);
        }
      };
      attachObs('audio', audioStream, 'audio');
      if (selfRole === 'junior-dentist') attachObs('intraoral', intraoralStream, 'video');
      attachObs('webcam', webcamStream, 'video');
      attachObs('screen', screenStream, 'video');
    });
  }, [webcamStream, intraoralStream, audioStream, screenStream, disableP2PMedia, syncLocalTracks]);

  // ---- media state ---------------------------------------------------------
  const publishMediaState = useCallback((state: { audioMuted: boolean; videoEnabled: boolean }) => {
    lastMediaStateRef.current = state;
    const me = selfRef.current;
    if (me) socketRef.current?.emit('participant-media-state', { participantId: me.id, ...state });
  }, []);

  const toggleAudio = useCallback(() => {
    const track = localRef.current.audio?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    setIsAudioMuted(!track.enabled);
    publishMediaState({ audioMuted: !track.enabled, videoEnabled: lastMediaStateRef.current.videoEnabled });
  }, [publishMediaState]);

  const toggleVideo = useCallback(() => {
    const track = localRef.current.webcam?.getVideoTracks()[0];
    if (!track) {
      setIsVideoEnabled((prev) => {
        const next = !prev;
        publishMediaState({ audioMuted: lastMediaStateRef.current.audioMuted, videoEnabled: next });
        return next;
      });
      return;
    }
    track.enabled = !track.enabled;
    setIsVideoEnabled(track.enabled);
    publishMediaState({ audioMuted: lastMediaStateRef.current.audioMuted, videoEnabled: track.enabled });
  }, [publishMediaState]);

  // ---- speaking detector ---------------------------------------------------
  const remoteMediaStatesRef = useRef(remoteMediaStates);
  remoteMediaStatesRef.current = remoteMediaStates;
  const isAudioMutedRef = useRef(isAudioMuted);
  isAudioMutedRef.current = isAudioMuted;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const AC: typeof AudioContext | undefined = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const entries = new Map<string, MediaStream>(remoteAudioStreams);
    if (self && audioStream) entries.set(self.id, audioStream);
    if (entries.size === 0) {
      setSpeakingPeers((p) => (p.size ? new Set() : p));
      return;
    }
    let ctx: AudioContext;
    try {
      ctx = new AC();
    } catch {
      return;
    }
    ctx.resume?.().catch(() => undefined);
    const nodes = new Map<string, { source: MediaStreamAudioSourceNode; analyser: AnalyserNode; buf: Float32Array; lastSpoke: number }>();
    entries.forEach((stream, id) => {
      if (stream.getAudioTracks().length === 0) return;
      try {
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        source.connect(analyser); // not connected to destination: analysis only
        nodes.set(id, { source, analyser, buf: new Float32Array(analyser.fftSize), lastSpoke: 0 });
      } catch (e) {
        console.warn('[Speaking] analyser setup failed:', e);
      }
    });
    let last = '';
    const timer = setInterval(() => {
      const now = Date.now();
      const active: string[] = [];
      nodes.forEach((n, id) => {
        n.analyser.getFloatTimeDomainData(n.buf);
        let sum = 0;
        for (let i = 0; i < n.buf.length; i++) sum += n.buf[i] * n.buf[i];
        const rms = Math.sqrt(sum / n.buf.length);
        if (rms > SPEAKING_RMS_THRESHOLD) n.lastSpoke = now;
        const muted = id === selfRef.current?.id ? isAudioMutedRef.current : remoteMediaStatesRef.current[id]?.audioMuted;
        if (!muted && now - n.lastSpoke < SPEAKING_HOLD_MS) active.push(id);
      });
      const sig = active.sort().join('|');
      if (sig !== last) {
        last = sig;
        setSpeakingPeers(new Set(active));
      }
    }, 200);
    return () => {
      clearInterval(timer);
      nodes.forEach((n) => {
        try {
          n.source.disconnect();
        } catch {
          /* noop */
        }
      });
      ctx.close().catch(() => undefined);
    };
  }, [remoteAudioStreams, audioStream, self]);

  // ---- misc emitters -------------------------------------------------------
  const broadcastStroke = useCallback((stroke: TelestrationStroke) => {
    emit('telestration-stroke', stroke);
    const msg = JSON.stringify({ type: 'stroke', stroke });
    peersRef.current.forEach((ctx) => {
      const dc = ctx.channels.telestration;
      if (dc?.readyState === 'open') dc.send(msg);
    });
  }, [emit]);

  const broadcastClear = useCallback(() => {
    emit('telestration-clear', {});
    peersRef.current.forEach((ctx) => {
      const dc = ctx.channels.telestration;
      if (dc?.readyState === 'open') dc.send(JSON.stringify({ type: 'clear' }));
    });
  }, [emit]);

  const sendChatMessage = useCallback((text: string) => {
    if (text.trim()) emit('chat-message', { text: text.trim() });
  }, [emit]);

  const broadcastTier = useCallback((tier: LowBandwidthTier) => emit('low-bandwidth-state', { tier }), [emit]);

  const broadcastStageState = useCallback((payload: LowBandwidthStatePayload) => emit('low-bandwidth-state', payload), [emit]);

  /** Announces OUR recording state to the room. `recordingState` only ever reflects what the server reports (others' recordings). */
  const emitRecordingState = useCallback((payload: RecordingStatePayload) => {
    emit('recording-state-changed', payload);
  }, [emit]);

  const emitMobileDeviceStatus = useCallback((payload: MobileDeviceStatusPayload) => emit('mobile-device-status', payload), [emit]);

  const emitCaseUpdate = useCallback((payload: CaseUpdatePayload) => {
    emit('case-update', payload);
  }, [emit]);

  const emitFreezeStudioState = useCallback((payload: FreezeStudioStatePayload) => {
    if (institutionIdRef.current) emit('freeze-studio-state', payload);
  }, [emit]);

  const emitInstitutionSnapshotSync = useCallback((payload: InstitutionSnapshotSyncPayload) => {
    if (institutionIdRef.current) emit('institution-snapshot-sync', payload);
  }, [emit]);

  const emitInstitutionPreviewFrame = useCallback((payload: InstitutionPreviewFramePayload) => {
    if (institutionIdRef.current) emit('institution-preview-frame', payload);
  }, [emit]);

  const getPeerConnections = useCallback((): PeerStatsSource[] => {
    return Array.from(peersRef.current.values())
      .filter((c) => !c.closed)
      .map((c) => ({ peerId: c.socketId, participantId: c.participantId, role: c.role, pc: c.pc }));
  }, []);

  const getSocket = useCallback(() => socketRef.current, []);

  // ---- derived -------------------------------------------------------------
  const infos = useMemo(() => Object.values(peerConnectionStates), [peerConnectionStates]);
  const iceConnectionState = useMemo(() => aggregateIce(infos), [infos]);
  const seniorLinkState = useMemo(() => pickLink(infos, 'senior-doctor'), [infos]);
  const mobileLinkState = useMemo(() => pickLink(infos, 'mobile-cam'), [infos]);

  const feedOf = useCallback((t: RemoteFeed['feedType']) => {
    for (const f of Array.from(remoteFeeds.values())) if (f.feedType === t) return f.stream;
    return null;
  }, [remoteFeeds]);
  const remoteIntraoral = useMemo(() => feedOf('intraoral'), [feedOf]);
  const remoteWebcam = useMemo(() => feedOf('webcam'), [feedOf]);
  const remoteSenior = useMemo(() => feedOf('senior-cam'), [feedOf]);
  const remoteSeniors = useMemo(
    () => Array.from(remoteFeeds.values()).filter((f) => f.feedType === 'senior-cam'),
    [remoteFeeds]
  );
  const remoteMobile = useMemo(() => feedOf('mobile'), [feedOf]);
  const remoteScreen = useMemo(() => feedOf('screen'), [feedOf]);

  const sendHelpRequest = useCallback((checkpoint: string, targetStaffId?: string | null) => {
    socketRef.current?.emit('junior-help-request', { checkpoint, targetStaffId: targetStaffId ?? null });
  }, []);

  const cancelHelpRequest = useCallback(() => {
    socketRef.current?.emit('junior-help-cancel', {});
  }, []);

  const respondChairProposal = useCallback((proposalId: string, decision: 'co-consult' | 'handover' | 'decline') => {
    socketRef.current?.emit('staff-chair-decision', { proposalId, decision });
    setChairProposal(null);
  }, []);

  return {
    socket,
    getSocket,
    isConnected,
    self,
    role: self?.role ?? null,
    joinError,
    isLiveKitAvailable,
    participants,
    remoteFeeds,
    remoteIntraoral,
    remoteWebcam,
    remoteSenior,
    remoteSeniors,
    remoteMobile,
    remoteAudioStreams,
    webcamStream,
    setWebcamStream,
    intraoralStream,
    setIntraoralStream,
    audioStream,
    setAudioStream,
    screenStream,
    setScreenStream,
    remoteScreen,
    isAudioMuted,
    toggleAudio,
    isVideoEnabled,
    toggleVideo,
    publishMediaState,
    remoteMediaStates,
    speakingPeers,
    triggerSnapshot,
    shareSnapshot: sendSnapshot,
    broadcastStroke,
    broadcastClear,
    sendChatMessage,
    broadcastTier,
    broadcastStageState,
    remoteTier,
    remoteProtectionBy,
    remotePausedFeeds,
    remoteRequestedPauses,
    remoteRecvLossPct,
    applySenderTier,
    getPeerConnections,
    peerConnectionStates,
    seniorLinkState,
    mobileLinkState,
    iceConnectionState,
    forceReconnect,
    recordingState,
    emitRecordingState,
    mobileDeviceStatus,
    emitMobileDeviceStatus,
    connectionWarning,
    serverConfig,
    isMobileBackgrounded,
    institutionId,
    departmentLabel,
    departmentName,
    chairLabel,
    previewActive,
    previewIntervalMs,
    institutionFeatures,
    lanUltraHdEnabled,
    allowSpecificStaffRequest,
    checkpoints,
    helpRequest,
    onlineStaff,
    chairProposal,
    handoverExitEvent,
    sendHelpRequest,
    cancelHelpRequest,
    respondChairProposal,
    emitCaseUpdate,
    emitFreezeStudioState,
    emitInstitutionSnapshotSync,
    emitInstitutionPreviewFrame,
  };
}

export type UseWebRTCReturn = ReturnType<typeof useWebRTC>;
