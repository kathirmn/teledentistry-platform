'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useParams, useRouter } from 'next/navigation';
import { Volume2, VolumeX } from 'lucide-react';
import type {
  ChatMessage,
  DentalBadge,
  FreezeFramePayload,
  LinkState,
  Participant,
  TelestrationStroke,
  VideoFeedType,
} from '@/lib/webrtc-types';
import type { RecordingStatePayload } from '@/lib/protocol';
import { clearStoredRoomToken, createInvite, createPairing, endRoom, getStoredRoomToken, postAudit, revokePairing } from '@/lib/api-client';
import { useWebRTC } from '@/hooks/useWebRTC';
import { useDeviceEnumeration } from '@/hooks/useDeviceEnumeration';
import { useBandwidthMonitor } from '@/hooks/useBandwidthMonitor';
import { useInstitutionPreview } from '@/hooks/useInstitutionPreview';
import { useChairPreviewPublisher } from '@/hooks/useChairPreviewPublisher';
import { getStaffChairs, requestStaffJoinToken } from '@/lib/staff-api';
import { MotionPopover } from '@/components/ui/MotionPopover';
import { storeRoomToken } from '@/lib/lobby-api';
import { readPrejoinPrefs } from '@/lib/prejoin-prefs';
import { useAudioOutput } from '@/hooks/useAudioOutput';
import { useScreenShare } from '@/hooks/useScreenShare';
import { useCasePersistence } from '@/hooks/useCasePersistence';
import { useLocalRecorder } from '@/hooks/useLocalRecorder';
import { useSessionTimer } from '@/hooks/useSessionTimer';
import { usePreference } from '@/lib/persistence/prefs';
import { captureTrackFrame } from '@/lib/webrtc/snapshot-transfer';
import { SessionHeader, type DockTab, type PeerLink, type PeerLinkState } from '@/components/communication/SessionHeader';
import { ControlDock } from '@/components/communication/ControlDock';
import { MultiFeedDashboard } from '@/components/clinical/MultiFeedDashboard';
import { CaseGalleryDrawer } from '@/components/clinical/CaseGalleryDrawer';
import { InCallChat } from '@/components/communication/InCallChat';
import type { FeedPauseReason, ViewportFeedType } from '@/components/clinical/VideoViewport';
import { ReconnectOverlay } from '@/components/clinical/ReconnectOverlay';
import { ShutterFlash } from '@/components/clinical/ShutterFlash';
import { RecordingHud } from '@/components/recording/RecordingHud';
import { RecoveryBanner } from '@/components/recording/RecoveryBanner';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { HardwareFixCard } from '@/components/ui/HardwareFixCard';
import { ShortcutsLegend } from '@/components/ui/ShortcutsLegend';
import { useToast } from '@/components/ui/Toast';
import type { PairingInfo } from '@/components/clinical/MobilePairingModal';
import type { LiveKitSlice } from '@/components/clinical/LiveKitBridge';
import { EMPTY_LIVEKIT } from '@/components/clinical/livekit-empty';
import {
  LazyCaseGalleryDrawer,
  LazyFreezeAnnotateStudio,
  LazyInCallChat,
  LazyIntraoralCamManager,
  LazyMobilePairingModal,
  LazyRecordingControls,
  LazySettingsPanel,
  LazyWrapUpModal,
  loadPdfExport,
  preloadRoomPanels,
  useEverTrue,
} from './_components/lazy-panels';
import { JoinErrorScreen, NoTokenScreen, RoomLoading } from './_components/RoomGate';
import { useLocalHardware } from './_hooks/useLocalHardware';

const FEEDS: VideoFeedType[] = ['intraoral', 'webcam', 'mobile', 'senior-cam'];
const LiveKitBridge = dynamic(() => import('@/components/clinical/LiveKitBridge'), { ssr: false });
const SFU_REQUESTED = process.env.NEXT_PUBLIC_MEDIA_TRANSPORT === 'sfu';
const toPeerState = (l: LinkState): PeerLinkState => (l === 'none' ? 'absent' : l);
const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
};

async function compressSnapshotForInstitution(snap: FreezeFramePayload): Promise<FreezeFramePayload> {
  const MAX_LEN = 260_000;
  if (snap.dataUrl.length <= MAX_LEN) return snap;
  if (typeof document === 'undefined') return snap;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = snap.dataUrl;
    });
    const maxDim = 960;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return snap;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    let dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    if (dataUrl.length > MAX_LEN) dataUrl = canvas.toDataURL('image/jpeg', 0.5);
    return { ...snap, dataUrl };
  } catch {
    return snap;
  }
}

export default function ClinicalRoomPage() {
  const params = useParams();
  const roomId = String((params as { roomId?: string }).roomId ?? '').toUpperCase();
  // undefined = not read yet (sessionStorage is client-only), null = no token for this room
  const [token, setToken] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    setToken(getStoredRoomToken(roomId));
  }, [roomId]);

  if (token === undefined) return <RoomLoading />;
  if (!token) return <NoTokenScreen roomId={roomId} />;
  return (
    <ErrorBoundary label="consultation room" className="flex-1">
      <RoomSession roomId={roomId} token={token} />
    </ErrorBoundary>
  );
}

function RoomSession({ roomId, token }: { roomId: string; token: string }) {
  const router = useRouter();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  // ---- persistence + preferences ------------------------------------------
  const persistence = useCasePersistence(roomId);
  const [snapshotBehaviour] = usePreference('snapshotBehaviour');
  const [shutterSound] = usePreference('shutterSound');
  const snapshotsRef = useRef<FreezeFramePayload[]>([]);
  snapshotsRef.current = persistence.snapshots;
  const behaviourRef = useRef(snapshotBehaviour);
  behaviourRef.current = snapshotBehaviour;

  // ---- UI state -------------------------------------------------------------
  const [isMobileModalOpen, setIsMobileModalOpen] = useState(false);
  const [isDeviceModalOpen, setIsDeviceModalOpen] = useState(false);
  const [dockOpen, setDockOpen] = useState(true);
  const [dockTab, setDockTab] = useState<DockTab>('feeds');
  const [isLaserActive, setIsLaserActive] = useState(false);
  const [hasLiveMarkings, setHasLiveMarkings] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [isRecordingOpen, setIsRecordingOpen] = useState(false);
  const [isWrapUpOpen, setIsWrapUpOpen] = useState(false);
  const [pdfExported, setPdfExported] = useState(false);
  const [activeFreezeSnapshot, setActiveFreezeSnapshot] = useState<FreezeFramePayload | null>(null);
  const [isFreezeDraft, setIsFreezeDraft] = useState(false);
  const [caseSyncedAt, setCaseSyncedAt] = useState<number | null>(null);
  const remoteCaseSyncRef = useRef(false);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const isChatOpenRef = useRef(false);
  isChatOpenRef.current = dockOpen && dockTab === 'chat';
  const [shutterCount, setShutterCount] = useState(0);
  const [clearSignal, setClearSignal] = useState(0);
  const [externalStrokes, setExternalStrokes] = useState<TelestrationStroke[]>([]);
  const [freezeAnnotationUpdate, setFreezeAnnotationUpdate] = useState<{ snapshotId: string; strokes: TelestrationStroke[]; badges: DentalBadge[] } | null>(null);
  const [pairing, setPairing] = useState<PairingInfo | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [retryingDevice, setRetryingDevice] = useState(false);
  const mountMobile = useEverTrue(isMobileModalOpen);
  const mountDevices = useEverTrue(isDeviceModalOpen);
  const handleSelectDockTab = useCallback(
    (tab: DockTab) => {
      setDockOpen((open) => (open && dockTab === tab ? false : true));
      setDockTab(tab);
      if (tab === 'chat') setUnreadChatCount(0);
    },
    [dockTab]
  );

  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) setDockOpen(false);
  }, []);

  useEffect(() => {
    if (externalStrokes.length > 0) setHasLiveMarkings(true);
  }, [externalStrokes.length]);
  const mountSettings = useEverTrue(isSettingsOpen);
  const mountRecording = useEverTrue(isRecordingOpen);
  const mountWrapUp = useEverTrue(isWrapUpOpen);
  useEffect(() => preloadRoomPanels(), []);

  // Safari audio autoplay unlock
  const [isAudioUnlocked, setIsAudioUnlocked] = useState(true);
  const audioContextRef = useRef<AudioContext | null>(null);
  useEffect(() => {
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      audioContextRef.current = ctx;
      setIsAudioUnlocked(ctx.state === 'running');
    } catch {
      setIsAudioUnlocked(false);
    }
    return () => {
      audioContextRef.current?.close().catch(() => undefined);
      audioContextRef.current = null;
    };
  }, []);
  const unlockAudio = () => {
    const ctx = audioContextRef.current;
    const done = () => setIsAudioUnlocked(true);
    if (ctx && ctx.state === 'suspended') ctx.resume().then(done).catch(done);
    else done();
    document.querySelectorAll('audio').forEach((el) => el.play().catch(() => undefined));
  };

  // ---- devices + audio output ----------------------------------------------
  const devices = useDeviceEnumeration();
  const audioOut = useAudioOutput();
  const { registerElement: registerAudioElement, unregisterElement: unregisterAudioElement } = audioOut;

  // ---- transport selection (SFU only when configured AND the server has LiveKit) --
  const [sfuAvailable, setSfuAvailable] = useState(false);
  const [sfuFailed, setSfuFailed] = useState(false);
  const useSfu = SFU_REQUESTED && sfuAvailable && !sfuFailed;

  const selfRef = useRef<{ id: string; name: string; role: string } | null>(null);

  const handleSnapshotReceived = useCallback(
    (payload: FreezeFramePayload) => {
      const isNew = !snapshotsRef.current.some((s) => s.id === payload.id);
      persistence.upsertSnapshot(payload);
      const mine = payload.capturedBy?.id === selfRef.current?.id;
      if (isNew) {
        const n = snapshotsRef.current.length + 1;
        if (mine) {
          setShutterCount((c) => c + 1);
          toastRef.current.success(`Snapshot #${n} saved`, 'Added to the case gallery.');
          void postAudit(roomId, 'snapshot_captured', { feedType: payload.feedType });
        } else {
          toastRef.current.info(`Snapshot #${n} received`, `From ${payload.capturedBy?.name ?? 'your colleague'}.`);
        }
      }
      if (behaviourRef.current === 'open-studio') setActiveFreezeSnapshot(payload);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [roomId, persistence.upsertSnapshot]
  );

  const monitorResumeRef = useRef<(feed: VideoFeedType) => void>(() => undefined);
  const monitorHandoverRef = useRef<() => void>(() => undefined);

  const prejoinPrefsRef = useRef(readPrejoinPrefs(roomId));

  const rtc = useWebRTC({
    roomId,
    token,
    disableP2PMedia: useSfu,
    initialAudioMuted: prejoinPrefsRef.current ? !prejoinPrefsRef.current.micEnabled : false,
    initialVideoEnabled: prejoinPrefsRef.current ? prejoinPrefsRef.current.camEnabled : true,
    registerAudioElement,
    unregisterAudioElement,
    onSnapshotReceived: handleSnapshotReceived,
    draftOnlySnapshots: snapshotBehaviour === 'open-studio',
    onDraftSnapshotCaptured: (payload) => {
      setIsFreezeDraft(true);
      setActiveFreezeSnapshot(payload);
    },
    onSnapshotSendFailed: (_id, reason) => toastRef.current.error('Snapshot not delivered', `Saved locally, but the colleague did not receive it (${reason}).`),
    onStrokeReceived: (stroke) => setExternalStrokes((prev) => [...prev.slice(-30), stroke]),
    onClearStrokes: () => {
      setExternalStrokes([]);
      setClearSignal((c) => c + 1);
    },
    onChatMessageReceived: (msg: ChatMessage) => {
      persistence.appendChat(msg);
      if (!isChatOpenRef.current && msg.senderId !== selfRef.current?.id) setUnreadChatCount((c) => c + 1);
    },
    onCaseUpdateReceived: (d) => {
      remoteCaseSyncRef.current = true;
      persistence.updateCaseDetails({
        patientAlias: d.patientAlias ?? '',
        clinicName: d.clinicName ?? '',
        chiefComplaint: d.chiefComplaint ?? '',
        provisionalDiagnosis: d.provisionalDiagnosis ?? '',
        treatmentPlan: d.treatmentPlan ?? '',
        followUp: d.followUp ?? '',
        notes: d.notes ?? '',
      });
      setCaseSyncedAt(Date.now());
    },
    onPairingRevoked: () => toastRef.current.warning('Pairing revoked', 'The mobile companion was unpaired.'),
    onRemoteResumeFeed: (feed) => monitorResumeRef.current(feed),
    onNetworkHandover: () => monitorHandoverRef.current(),
  });
  const {
    socket,
    self,
    role,
    joinError,
    participants,
    isConnected,
    isAudioMuted,
    toggleAudio,
    triggerSnapshot,
    shareSnapshot,
    broadcastStroke,
    broadcastClear,
    sendChatMessage,
    broadcastTier,
    broadcastStageState,
    remoteProtectionBy,
    remotePausedFeeds,
    remoteRequestedPauses,
    remoteRecvLossPct,
    applySenderTier,
    getPeerConnections,
    peerConnectionStates,
    seniorLinkState,
    mobileLinkState,
    forceReconnect,
    recordingState,
    emitRecordingState,
    mobileDeviceStatus,
    isMobileBackgrounded,
    remoteMediaStates,
    speakingPeers,
    remoteAudioStreams,
    remoteScreen,
    setScreenStream,
    setWebcamStream,
    setIntraoralStream,
    setAudioStream,
    webcamStream,
    intraoralStream,
    audioStream,
    connectionWarning,
    isLiveKitAvailable,
    institutionId,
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
    remoteSeniors,
    emitCaseUpdate,
    emitFreezeStudioState,
    emitInstitutionSnapshotSync,
    emitInstitutionPreviewFrame,
  } = rtc;
  selfRef.current = self;
  const isJunior = role === 'junior-dentist';

  const [helpOpen, setHelpOpen] = useState(false);
  const [selectedCheckpoint, setSelectedCheckpoint] = useState('Prep Margin');
  const [selectedTargetStaff, setSelectedTargetStaff] = useState<string>('');
  const helpBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (checkpoints && checkpoints.length > 0 && !checkpoints.includes(selectedCheckpoint)) {
      setSelectedCheckpoint(checkpoints[0]);
    }
  }, [checkpoints, selectedCheckpoint]);

  // Safeguard #2: Clean handover exit for Senior Staff (never ends Junior's chair)
  useEffect(() => {
    if (!handoverExitEvent) return;
    toastRef.current.info('Chair handed over', `Handed over to ${handoverExitEvent.toName}. Returning to Floor Grid.`);
    socket?.disconnect();
    router.push('/institution/staff/dashboard');
  }, [handoverExitEvent, router, socket]);

  // Hotkey 'H' for Junior in institutional rooms to toggle Request Senior popover
  useEffect(() => {
    if (!institutionId || !isJunior) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key.toLowerCase() === 'h' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setHelpOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [institutionId, isJunior]);

  const { cloudCamera } = useChairPreviewPublisher({
    enabled: Boolean(institutionId && isJunior),
    roomId,
    socket,
    intraoralStream,
    webcamStream,
    mobileStream: rtc.remoteMobile,
  });

  // Silent institutional sync (zero UI trace, zero effect on normal rooms)
  useInstitutionPreview({
    enabled: Boolean(institutionId && previewActive && isJunior),
    intervalMs: previewIntervalMs,
    preferredCamera: cloudCamera,
    intraoralStream,
    mobileStream: rtc.remoteMobile,
    webcamStream,
    onFrame: emitInstitutionPreviewFrame,
  });

  const hasMountedCaseSyncRef = useRef(false);
  useEffect(() => {
    if (remoteCaseSyncRef.current) {
      remoteCaseSyncRef.current = false;
      return;
    }
    const hasContent = Object.values(persistence.caseDetails).some((v) => typeof v === 'string' && v.trim().length > 0);
    if (!hasMountedCaseSyncRef.current) {
      hasMountedCaseSyncRef.current = true;
      if (!hasContent) return;
    }
    const t = setTimeout(() => {
      emitCaseUpdate(persistence.caseDetails);
    }, 300);
    return () => clearTimeout(t);
  }, [persistence.caseDetails, emitCaseUpdate]);

  useEffect(() => {
    if (!institutionId) return;
    emitFreezeStudioState({ open: Boolean(activeFreezeSnapshot), snapshotId: activeFreezeSnapshot?.id });
  }, [institutionId, activeFreezeSnapshot, emitFreezeStudioState]);

  const syncedSnapSigRef = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    if (!institutionId) return;
    const prev = syncedSnapSigRef.current;
    const currentIds = new Set(persistence.snapshots.map((s) => s.id));
    prev.forEach((_sig, id) => {
      if (!currentIds.has(id)) {
        prev.delete(id);
        emitInstitutionSnapshotSync({ action: 'delete', snapshotId: id });
      }
    });
    persistence.snapshots.forEach((snap) => {
      const sig = `${snap.timestamp}:${snap.annotations?.strokes.length ?? 0}:${snap.annotations?.badges.length ?? 0}:${snap.notes ?? ''}`;
      if (prev.get(snap.id) === sig) return;
      prev.set(snap.id, sig);
      void compressSnapshotForInstitution(snap).then((compressed) => {
        if (compressed.dataUrl.length <= 275_000) {
          emitInstitutionSnapshotSync({ action: 'upsert', snapshot: compressed });
        }
      });
    });
  }, [institutionId, persistence.snapshots, emitInstitutionSnapshotSync]);

  useEffect(() => {
    setSfuAvailable(isLiveKitAvailable);
  }, [isLiveKitAvailable]);

  const [livekit, setLivekit] = useState<LiveKitSlice>(EMPTY_LIVEKIT);
  const handleLivekit = useCallback((slice: LiveKitSlice) => setLivekit(slice), []);
  const handleSfuFatal = useCallback((message: string) => {
    setSfuFailed(true);
    toastRef.current.warning('Switched to direct connection', message);
  }, []);
  const sfuActive = useSfu && livekit.isActive;

  // ---- hardware -------------------------------------------------------------
  const hardware = useLocalHardware({
    role,
    devices,
    isAudioMuted,
    isVideoEnabled: rtc.isVideoEnabled,
    setWebcamStream,
    setIntraoralStream,
    setAudioStream,
    onCameraLost: (kind) =>
      toastRef.current.error(kind === 'intraoral' ? 'USB intraoral camera disconnected' : 'Webcam disconnected', 'Plug it back in, then press Retry or pick it in Device settings.'),
  });
  const { releaseAll } = hardware;
  const { lastError, clearError } = devices;

  const handleRetryDevice = useCallback(async () => {
    setRetryingDevice(true);
    try {
      await hardware.retryDevice();
    } finally {
      setRetryingDevice(false);
    }
  }, [hardware]);

  // ---- screen share ---------------------------------------------------------
  const screen = useScreenShare();
  const { screenStream: localScreenStream, error: screenError } = screen;
  useEffect(() => {
    setScreenStream(localScreenStream);
  }, [localScreenStream, setScreenStream]);
  useEffect(() => {
    if (screenError) toastRef.current.warning('Screen sharing unavailable', screenError.message);
  }, [screenError]);
  const toggleScreenShare = useCallback(() => {
    if (screen.screenStream) screen.stop();
    else void screen.start();
  }, [screen]);

  const hasLiveIntraoral = Boolean((isJunior ? intraoralStream : rtc.remoteIntraoral)?.getVideoTracks().some((t) => t.readyState === 'live'));
  const hasLiveMobile = Boolean(rtc.remoteMobile?.getVideoTracks().some((t) => t.readyState === 'live')) || mobileLinkState === 'connected';

  // ---- bandwidth ------------------------------------------------------------
  const monitor = useBandwidthMonitor({
    getPeerConnections,
    applySenderTier,
    hasIntraoral: hasLiveIntraoral,
    hasMobile: hasLiveMobile,
    lanUltraHdEnabled: Boolean(institutionId && lanUltraHdEnabled),
    remotePausedFeeds,
    remoteRequestedPauses,
    remoteRecvLossPct,
    onTierChange: broadcastTier,
    onStageChange: broadcastStageState,
    onRequestResumeFeed: (feed) => broadcastStageState({ tier: monitor.activeTier, stage: monitor.activeStage, resumeFeed: feed }),
    socket,
  });
  monitorResumeRef.current = monitor.resumeFeed;
  monitorHandoverRef.current = monitor.notifyNetworkHandover;

  useEffect(() => {
    if (monitor.emergencyClearedAt) {
      toastRef.current.warning('Audio + Intraoral Protected', 'High packet loss detected; resumed feed was re-paused.');
    }
  }, [monitor.emergencyClearedAt]);

  // ---- link states ---------------------------------------------------------
  const juniorLinkState: LinkState = useMemo(() => {
    const info = Object.values(peerConnectionStates).find((i) => i.role === 'junior-dentist');
    return info?.link ?? 'none';
  }, [peerConnectionStates]);

  const links: PeerLink[] = useMemo(() => {
    if (isJunior) {
      return [
        { label: 'Specialist', state: toPeerState(seniorLinkState) },
        { label: 'Mobile', state: toPeerState(mobileLinkState) },
      ];
    }
    const l: PeerLink[] = [{ label: 'Junior', state: toPeerState(juniorLinkState) }];
    if (mobileLinkState !== 'none') l.push({ label: 'Mobile', state: toPeerState(mobileLinkState) });
    return l;
  }, [isJunior, seniorLinkState, mobileLinkState, juniorLinkState]);

  const troubleLinks = useMemo(
    () =>
      (isJunior
        ? [
            { target: 'Specialist', link: seniorLinkState, peerRole: 'senior-doctor' as const },
            { target: 'Mobile companion', link: mobileLinkState, peerRole: 'mobile-cam' as const },
          ]
        : [
            { target: 'Junior clinician', link: juniorLinkState, peerRole: 'junior-dentist' as const },
            { target: 'Mobile companion', link: mobileLinkState, peerRole: 'mobile-cam' as const },
          ]
      ).filter((t) => t.link === 'reconnecting' || t.link === 'failed'),
    [isJunior, seniorLinkState, mobileLinkState, juniorLinkState]
  );
  const troubleKey = troubleLinks.map((t) => t.target).join('|');
  const [troubleSince, setTroubleSince] = useState<Record<string, number>>({});
  useEffect(() => {
    const names = troubleKey ? troubleKey.split('|') : [];
    setTroubleSince((prev) => {
      const next: Record<string, number> = {};
      names.forEach((n) => (next[n] = prev[n] ?? Date.now()));
      const same = Object.keys(next).length === Object.keys(prev).length && names.every((n) => n in prev);
      return same ? prev : next;
    });
  }, [troubleKey]);
  const firstTrouble = troubleLinks[0];

  // ---- toasts: peers joining / leaving ---------------------------------------
  const knownPeersRef = useRef<Map<string, Participant> | null>(null);
  useEffect(() => {
    if (!self) {
      knownPeersRef.current = null;
      return;
    }
    const next = new Map(participants.map((p) => [p.id, p]));
    const prev = knownPeersRef.current;
    knownPeersRef.current = next;
    if (!prev) return; // initial room-state: do not announce everyone already present
    next.forEach((p, id) => {
      if (!prev.has(id)) toastRef.current.info(`${p.name} joined`, p.role === 'mobile-cam' ? 'Mobile companion connected.' : undefined);
    });
    prev.forEach((p, id) => {
      if (!next.has(id)) toastRef.current.warning(`${p.name} left`, p.role === 'mobile-cam' ? 'Mobile companion disconnected.' : undefined);
    });
  }, [participants, self]);

  // ---- freeze-annotation collaboration --------------------------------------
  useEffect(() => {
    if (!socket) return;
    const onUpdate = (data: { snapshotId: string; strokes: TelestrationStroke[]; badges: DentalBadge[] }) => setFreezeAnnotationUpdate(data);
    socket.on('freeze-annotation-update', onUpdate);
    return () => {
      socket.off('freeze-annotation-update', onUpdate);
    };
  }, [socket]);

  // ---- feed routing ---------------------------------------------------------
  const remoteIntraoral = sfuActive ? livekit.remoteIntraoral ?? rtc.remoteIntraoral : rtc.remoteIntraoral;
  const remoteWebcam = sfuActive ? livekit.remoteWebcam ?? rtc.remoteWebcam : rtc.remoteWebcam;
  const remoteSenior = sfuActive ? livekit.remoteSenior ?? rtc.remoteSenior : rtc.remoteSenior;
  const remoteMobile = (sfuActive ? livekit.remoteMobile : null) ?? rtc.remoteMobile;
  const activeIntraoral = isJunior ? intraoralStream : remoteIntraoral;
  const activeWebcam = isJunior ? webcamStream : remoteWebcam;
  const activeSenior = role === 'senior-doctor' ? webcamStream : remoteSenior;
  const sharedScreen = localScreenStream ?? remoteScreen;

  const allRemoteAudio = useMemo(() => {
    const merged = new Map(remoteAudioStreams);
    if (sfuActive) livekit.remoteAudioStreams.forEach((s, k) => merged.set(`sfu-${k}`, s));
    return Array.from(merged.values());
  }, [remoteAudioStreams, sfuActive, livekit.remoteAudioStreams]);

  const pausedFeeds = useMemo(() => {
    const out: Partial<Record<VideoFeedType, FeedPauseReason>> = {};
    const hasVideoStream = (s: MediaStream | null | undefined) =>
      Boolean(s && s.getVideoTracks().some((t) => t.readyState === 'live'));
    const connectedByFeed: Record<VideoFeedType, boolean> = {
      intraoral: hasVideoStream(activeIntraoral),
      webcam: hasVideoStream(activeWebcam),
      mobile: hasLiveMobile || hasVideoStream(remoteMobile),
      'senior-cam': hasVideoStream(activeSenior),
    };
    FEEDS.forEach((f) => {
      if (monitor.pausedFeeds[f] && connectedByFeed[f]) out[f] = 'bandwidth';
    });
    if (isMobileBackgrounded) out.mobile = 'os-background';
    const bad = (l: LinkState) => l === 'reconnecting' || l === 'failed';
    if (bad(mobileLinkState)) out.mobile = 'reconnecting';
    if (isJunior && bad(seniorLinkState)) out['senior-cam'] = 'reconnecting';
    if (!isJunior && bad(juniorLinkState)) {
      out.intraoral = 'reconnecting';
      out.webcam = 'reconnecting';
    }
    return out;
  }, [monitor.pausedFeeds, isMobileBackgrounded, mobileLinkState, seniorLinkState, juniorLinkState, isJunior, activeIntraoral, activeWebcam, hasLiveMobile, remoteMobile, activeSenior]);

  const prevStageRef = useRef(monitor.activeStage);
  useEffect(() => {
    const order = { 'lan-ultra': -1, optimal: 0, balanced: 1, 'shed-1': 2, 'shed-2': 3, survival: 4 } as const;
    const prev = prevStageRef.current;
    prevStageRef.current = monitor.activeStage;
    if (order[monitor.activeStage] >= 2 && order[prev] < 2) {
      const anyPausedActive = (['webcam', 'senior-cam', 'mobile'] as VideoFeedType[]).some(
        (f) => pausedFeeds[f] === 'bandwidth'
      );
      toastRef.current.warning(
        'Audio + Intraoral Protected',
        anyPausedActive
          ? 'Secondary camera paused to protect clinical audio and exam video.'
          : 'Low-bandwidth protection enabled — Audio & primary exam prioritized.'
      );
    } else if (order[monitor.activeStage] < order[prev] && (monitor.activeStage === 'optimal' || monitor.activeStage === 'lan-ultra')) {
      toastRef.current.success('Connection recovered', 'All cameras restored.');
    }
  }, [monitor.activeStage, pausedFeeds]);

  const { speakingFeeds, mutedFeeds } = useMemo(() => {
    const speaking: Partial<Record<ViewportFeedType, boolean>> = {};
    const muted: Partial<Record<ViewportFeedType, boolean>> = {};
    const feedOf = (r: string): ViewportFeedType => (r === 'senior-doctor' ? 'senior-cam' : r === 'mobile-cam' ? 'mobile' : 'webcam');
    if (self) {
      speaking[feedOf(self.role)] = speakingPeers.has(self.id);
      muted[feedOf(self.role)] = isAudioMuted;
    }
    participants.forEach((p) => {
      const f = feedOf(p.role);
      speaking[f] = speakingPeers.has(p.id);
      muted[f] = remoteMediaStates[p.id]?.audioMuted ?? false;
    });
    return { speakingFeeds: speaking, mutedFeeds: muted };
  }, [self, participants, speakingPeers, remoteMediaStates, isAudioMuted]);

  const networkStats = monitor.stats;
  const bannerStats = useMemo(
    () => ({
      rttMs: monitor.metrics?.rttMs ?? null,
      packetLossPercent: monitor.metrics?.packetLossPercent ?? null,
      currentUplinkKbps: monitor.metrics ? monitor.metrics.uplinkKbps ?? monitor.metrics.sentKbps : null,
      activeTier: networkStats.activeTier,
      activeStage: networkStats.activeStage,
      coreFeed: networkStats.coreFeed,
      forcedLowBandwidth: networkStats.forcedLowBandwidth,
    }),
    [monitor.metrics, networkStats.activeTier, networkStats.activeStage, networkStats.coreFeed, networkStats.forcedLowBandwidth]
  );

  // ---- recording ------------------------------------------------------------
  const focusedFeedRef = useRef<ViewportFeedType>('intraoral');
  const handleFocusChange = useCallback((f: ViewportFeedType) => {
    focusedFeedRef.current = f;
  }, []);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const handlePrimaryCanvas = useCallback((c: HTMLCanvasElement | null) => {
    overlayCanvasRef.current = c;
  }, []);
  const streamsRef = useRef<Record<ViewportFeedType, MediaStream | null>>({ intraoral: null, webcam: null, mobile: null, 'senior-cam': null, screen: null });
  streamsRef.current = { intraoral: activeIntraoral, webcam: activeWebcam, mobile: remoteMobile, 'senior-cam': activeSenior, screen: sharedScreen };
  const getFocusedStream = useCallback(() => streamsRef.current[focusedFeedRef.current] ?? streamsRef.current.intraoral ?? streamsRef.current.webcam, []);
  const getOverlayCanvas = useCallback(() => overlayCanvasRef.current, []);

  const lastModeRef = useRef<RecordingStatePayload['mode']>('follow-focus');
  const handleRecordingState = useCallback(
    (payload: RecordingStatePayload | null) => {
      if (payload) lastModeRef.current = payload.mode;
      const me = selfRef.current;
      emitRecordingState(
        payload ?? {
          isRecording: false,
          isPaused: false,
          startedBy: me?.name ?? '',
          startedByRole: (me?.role as RecordingStatePayload['startedByRole']) ?? 'junior-dentist',
          mode: lastModeRef.current,
          timestamp: Date.now(),
        }
      );
    },
    [emitRecordingState]
  );

  const rawRecorder = useLocalRecorder({
    roomId,
    getFocusedStream,
    intraoralStream: activeIntraoral,
    secondaryStream: isJunior ? activeWebcam : activeSenior,
    localAudioStream: audioStream,
    remoteAudioStreams: allRemoteAudio,
    isAudioMuted,
    getOverlayCanvas,
    startedBy: self?.name,
    startedByRole: self?.role,
    onStateChange: handleRecordingState,
    onSaved: (info) => {
      toastRef.current.success('Recording saved', `${info.fileName} was saved on this device.`);
      void postAudit(roomId, 'local_recording_stopped', { durationMs: info.durationMs, bytes: info.bytes, sink: info.sink });
    },
    onError: (err) => toastRef.current.error('Recording problem', err.message),
  });
  const { start: startRecording } = rawRecorder;
  const recorder = useMemo(
    () => ({
      ...rawRecorder,
      start: async (opts: Parameters<typeof startRecording>[0]) => {
        await startRecording(opts);
        void postAudit(roomId, 'local_recording_started', { mode: opts.mode, preset: opts.preset });
      },
    }),
    [rawRecorder, startRecording, roomId]
  );
  const isLocallyRecording = recorder.status === 'recording' || recorder.status === 'paused' || recorder.status === 'finalizing';
  const remoteRecordings = useMemo(
    () =>
      recordingState?.isRecording && recordingState.startedById !== self?.id
        ? [{ participantName: recordingState.startedBy, state: recordingState }]
        : [],
    [recordingState, self?.id]
  );

  // ---- header actions ---------------------------------------------------------
  const handleCopyInvite = useCallback(async () => {
    const res = await createInvite(roomId);
    await navigator.clipboard.writeText(res.inviteUrl);
    toastRef.current.success('Invite link copied', 'Send it to the specialist. It is single-use and expires soon.');
  }, [roomId]);

  const handleTriggerSnapshot = useCallback(() => triggerSnapshot('intraoral'), [triggerSnapshot]);

  const handleClearMarkings = useCallback(() => {
    setExternalStrokes([]);
    setClearSignal((c) => c + 1);
    broadcastClear();
  }, [broadcastClear]);

  // Keyboard: M toggles the microphone
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'm' || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      toggleAudio();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleAudio]);

  // ---- snapshots from the screen / radiograph slot ----------------------------
  const handleScreenSnapshot = useCallback(async () => {
    const me = selfRef.current;
    const track = streamsRef.current.screen?.getVideoTracks()[0];
    if (!me || !track) return;
    const frame = await captureTrackFrame(track);
    if (!frame) {
      toastRef.current.error('Could not capture the shared screen');
      return;
    }
    const payload: FreezeFramePayload = {
      id: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      feedType: 'intraoral',
      dataUrl: frame.dataUrl,
      originalWidth: frame.width,
      originalHeight: frame.height,
      capturedBy: { id: me.id, name: me.name, role: me.role as FreezeFramePayload['capturedBy']['role'] },
      timestamp: Date.now(),
      notes: 'Captured from shared screen / radiograph',
    };
    if (behaviourRef.current === 'open-studio') {
      setIsFreezeDraft(true);
      setActiveFreezeSnapshot(payload);
      return;
    }
    handleSnapshotReceived(payload);
    void shareSnapshot(payload);
  }, [handleSnapshotReceived, shareSnapshot]);

  const triggerScreenSnapshot = useCallback(() => void handleScreenSnapshot(), [handleScreenSnapshot]);

  const handleImportImage = useCallback(
    (payload: FreezeFramePayload) => {
      persistence.upsertSnapshot(payload);
      setActiveFreezeSnapshot(payload);
      toastRef.current.success('Image imported', 'Added to the gallery and shared with your colleague.');
      void shareSnapshot(payload).then((r) => {
        if (r.via === 'failed') toastRef.current.error('Image not shared', r.error ?? 'Saved locally only.');
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [persistence.upsertSnapshot, shareSnapshot]
  );

  // ---- mobile pairing --------------------------------------------------------
  const handleGeneratePairing = useCallback(async () => {
    setPairingBusy(true);
    setPairingError(null);
    try {
      const res = await createPairing(roomId);
      setPairing({ url: res.url, lanUrls: res.lanUrls, expiresAt: res.expiresAt });
    } catch (e) {
      setPairingError((e as Error).message || 'Could not create a pairing code.');
    } finally {
      setPairingBusy(false);
    }
  }, [roomId]);

  const handleRevokePairing = useCallback(async () => {
    setPairingBusy(true);
    setPairingError(null);
    try {
      await revokePairing(roomId);
      setPairing(null);
      toastRef.current.warning('Mobile unpaired', 'The phone was disconnected and its pairing code revoked.');
    } catch (e) {
      setPairingError((e as Error).message || 'Could not revoke the pairing.');
    } finally {
      setPairingBusy(false);
    }
  }, [roomId]);

  // ---- wrap-up ------------------------------------------------------------------
  const timer = useSessionTimer(persistence.sessionStartedAt);
  const snapshotCount = persistence.snapshots.length;

  const handleExportPdf = useCallback(async () => {
    const { exportCasePdf, downloadBytes } = await loadPdfExport();
    const { fileName, bytes } = await exportCasePdf({
      roomId,
      caseDetails: persistence.caseDetails,
      snapshots: persistence.snapshots,
      chatMessages: persistence.chatMessages,
      participants: [...(self ? [{ name: self.name, role: self.role }] : []), ...participants],
      sessionStartedAt: persistence.sessionStartedAt,
    });
    downloadBytes(fileName, bytes);
    setPdfExported(true);
    void postAudit(roomId, 'pdf_exported', { bytes: bytes.byteLength });
  }, [roomId, persistence.caseDetails, persistence.snapshots, persistence.chatMessages, persistence.sessionStartedAt, participants, self]);

  const handleConfirmEnd = useCallback(
    async (clearData: boolean) => {
      if (recorder.status === 'recording' || recorder.status === 'paused') await recorder.stop().catch(() => undefined);
      if (clearData) await persistence.clear().catch(() => undefined);
      void postAudit(roomId, 'session_wrapup', { durationSeconds: timer.elapsedSeconds, snapshots: snapshotCount, cleared: clearData });
      // The junior clinician hosts the room: ending it closes the consultation for everyone and invalidates all tokens.
      if (role === 'junior-dentist') await endRoom(roomId).catch(() => undefined);
      clearStoredRoomToken(roomId);
      releaseAll();
      [webcamStream, intraoralStream, audioStream, localScreenStream].forEach((s) => s?.getTracks().forEach((t) => t.stop()));
      router.push('/');
    },
    [recorder, persistence, roomId, role, timer.elapsedSeconds, snapshotCount, releaseAll, webcamStream, intraoralStream, audioStream, localScreenStream, router]
  );

  const swapCameras = useCallback(() => {
    const intra = devices.selectedIntraoralId;
    const web = devices.selectedWebcamId;
    devices.setSelectedIntraoralId(web);
    devices.setSelectedWebcamId(intra);
  }, [devices]);

  // ===== render ===================================================================
  if (joinError) return <JoinErrorScreen roomId={roomId} error={joinError} />;
  if (!self || !role) return <RoomLoading label={isConnected ? 'Joining the consultation...' : 'Connecting to the server...'} />;

  return (
    <div className="flex-1 flex flex-col h-full bg-canvas overflow-hidden select-none relative">
      <ErrorBoundary label="session header" compact>
        <SessionHeader
          roomId={roomId}
          role={role}
          links={links}
          onCopyInvite={isJunior ? handleCopyInvite : undefined}
          recordingSlot={
            <RecordingHud
              status={recorder.status}
              elapsedMs={recorder.elapsedMs}
              sink={recorder.sink}
              remote={remoteRecordings}
              onOpenControls={() => setIsRecordingOpen(true)}
            />
          }
          sessionStartedAt={persistence.sessionStartedAt}
          networkStats={bannerStats}
          qualityLimitationReason={monitor.metrics?.qualityLimitationReason ?? null}
          remoteProtectionBy={remoteProtectionBy}
          onToggleForceLowBandwidth={monitor.toggleForcedLowBandwidth}
          hasLiveMarkings={hasLiveMarkings}
          onClearMarkings={() => {
            handleClearMarkings();
            setHasLiveMarkings(false);
          }}
          dockOpen={dockOpen}
          dockTab={dockTab}
          onSelectDockTab={handleSelectDockTab}
          snapshotCount={snapshotCount}
          unreadChatCount={unreadChatCount}
          onOpenSettings={() => setIsSettingsOpen(true)}
          institutionLeftSlot={
            institutionId ? (
              <div className="flex items-center gap-1.5">
                {role === 'senior-doctor' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        socket?.disconnect();
                        router.push('/institution/staff/dashboard');
                      }}
                      className="h-8 px-2.5 rounded-lg bg-elevated hover:bg-sunken border border-line text-xs font-semibold text-fg transition cursor-pointer shrink-0"
                    >
                      ← Floor Grid
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const data = await getStaffChairs();
                          const next = (data.chairs || []).find((c) => c.roomId !== roomId && c.helpRequest?.active);
                          if (!next) {
                            toastRef.current.info('No waiting chairs', 'No other chairs are currently requesting help.');
                            return;
                          }
                          const tok = await requestStaffJoinToken(next.roomId);
                          storeRoomToken(tok.roomId, tok.token);
                          socket?.disconnect();
                          router.push(`/room/${tok.roomId}`);
                        } catch {
                          toastRef.current.warning('Could not jump', 'Unable to switch chairs right now.');
                        }
                      }}
                      className="hidden md:inline-flex items-center h-8 px-2.5 rounded-lg bg-warning-soft hover:bg-warning-soft/80 border border-warning/40 text-xs font-semibold text-warning transition cursor-pointer shrink-0"
                    >
                      Next Waiting →
                    </button>
                  </>
                )}
                {isJunior && (
                  <div className="relative">
                    {helpRequest?.active ? (
                      <div className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-warning-soft border border-warning/40 text-xs font-semibold text-warning">
                        <span>
                          {helpRequest.ackByName
                            ? `✓ ${helpRequest.ackByName} ack`
                            : `✋ ${helpRequest.checkpoint}`}
                        </span>
                        <button
                          type="button"
                          onClick={cancelHelpRequest}
                          className="ml-1 underline text-[11px] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        ref={helpBtnRef}
                        type="button"
                        onClick={() => setHelpOpen((v) => !v)}
                        title="Request Senior Staff (H)"
                        className="h-8 px-2.5 rounded-lg bg-accent-soft hover:bg-accent-soft/80 border border-accent/40 text-xs font-semibold text-accent-soft-fg transition cursor-pointer shrink-0"
                      >
                        ✋ Request Senior
                      </button>
                    )}
                    <MotionPopover
                      isOpen={helpOpen}
                      className="absolute left-0 top-10 z-[120] w-72 rounded-2xl bg-surface border border-line shadow-xl p-3 space-y-3"
                    >
                      <p className="text-xs font-semibold text-fg">
                        Request Senior Staff {chairLabel ? `(${chairLabel})` : ''}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {(checkpoints && checkpoints.length
                          ? checkpoints
                          : ['Caries Check', 'Access Opening', 'Prep Margin', 'Restoration', 'Final Sign-Off', 'Urgent']
                        ).map((cp) => (
                          <button
                            key={cp}
                            type="button"
                            onClick={() => setSelectedCheckpoint(cp)}
                            className={`px-2 py-1 rounded-md text-[11px] font-medium border cursor-pointer ${
                              selectedCheckpoint === cp
                                ? 'bg-accent text-accent-fg border-accent'
                                : 'bg-elevated border-line text-fg-muted hover:text-fg'
                            }`}
                          >
                            {cp}
                          </button>
                        ))}
                      </div>
                      {allowSpecificStaffRequest && onlineStaff.length > 0 && (
                        <div>
                          <label htmlFor="target-staff" className="block text-[11px] font-medium text-fg-muted mb-1">
                            Target Staff
                          </label>
                          <select
                            id="target-staff"
                            value={selectedTargetStaff}
                            onChange={(e) => setSelectedTargetStaff(e.target.value)}
                            className="w-full h-8 px-2 rounded-lg bg-surface border border-line text-xs text-fg"
                          >
                            <option value="">Any Available Staff</option>
                            {onlineStaff.map((st) => (
                              <option key={st.staffId} value={st.staffId}>
                                {st.fullName} ({st.status === 'in-call' ? `In Call${st.chairLabel ? ` · ${st.chairLabel}` : ''}` : 'Online'})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          sendHelpRequest(selectedCheckpoint, selectedTargetStaff || null);
                          setHelpOpen(false);
                        }}
                        className="w-full h-9 rounded-lg bg-accent hover:bg-accent-hover text-accent-fg text-xs font-semibold cursor-pointer"
                      >
                        Send Request
                      </button>
                    </MotionPopover>
                  </div>
                )}
              </div>
            ) : undefined
          }
        />
      </ErrorBoundary>

      {chairProposal && (
        <div
          role="alert"
          className="bg-accent-soft border-b border-accent/40 px-4 py-2 flex flex-wrap items-center justify-between gap-2 z-40"
        >
          <span className="text-xs font-semibold text-fg">
            <strong>{chairProposal.fromName}</strong> wants to{' '}
            {chairProposal.mode === 'co-consult' ? 'join for Co-Consult' : 'take over'}{' '}
            {chairProposal.chairLabel}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => respondChairProposal(chairProposal.proposalId, 'co-consult')}
              className="h-7 px-2.5 rounded-md bg-accent text-accent-fg text-xs font-semibold cursor-pointer"
            >
              Co-Consult Together
            </button>
            <button
              type="button"
              onClick={() => respondChairProposal(chairProposal.proposalId, 'handover')}
              className="h-7 px-2.5 rounded-md bg-surface border border-line text-xs font-semibold text-fg cursor-pointer"
            >
              Hand Over &amp; Return to Grid
            </button>
            <button
              type="button"
              onClick={() => respondChairProposal(chairProposal.proposalId, 'decline')}
              className="h-7 px-2.5 rounded-md bg-elevated border border-line text-xs text-fg-muted cursor-pointer"
            >
              Decline
            </button>
          </div>
        </div>
      )}

      {!isAudioUnlocked && (
        <div className="bg-warning-soft border-b border-warning/40 text-fg px-4 py-2 flex items-center justify-between z-40">
          <div className="flex items-center gap-2.5">
            <VolumeX className="w-4 h-4 text-warning shrink-0" aria-hidden="true" />
            <span className="text-xs font-semibold">Browser audio protection is on: incoming voice stays muted until you enable it.</span>
          </div>
          <button
            type="button"
            onClick={unlockAudio}
            className="px-3 py-1.5 bg-accent hover:bg-accent-hover text-accent-fg font-semibold text-xs rounded-lg transition flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Enable clinical audio</span>
          </button>
        </div>
      )}

      {recorder.recoverable.length > 0 && <RecoveryBanner recoverable={recorder.recoverable} onRecover={recorder.recover} onDiscard={recorder.discard} />}

      {connectionWarning && (
        <div role="status" className="bg-warning-soft border-b border-warning/40 text-fg px-4 py-1.5 text-xs font-medium">
          {connectionWarning}
        </div>
      )}

      {lastError && (
        <div className="px-3 pt-2">
          <HardwareFixCard
            error={lastError}
            device={lastError.deviceKind === 'microphone' ? 'microphone' : 'camera'}
            onRetry={() => void handleRetryDevice()}
            retrying={retryingDevice}
            compact
          />
          <button type="button" onClick={clearError} className="sr-only">
            Dismiss hardware message
          </button>
        </div>
      )}

      <ErrorBoundary label="video feeds" className="flex-1 min-h-0 flex flex-col">
        <MultiFeedDashboard
          currentUserRole={role}
          currentUserId={self.id}
          currentUserName={self.name}
          webcamStream={activeWebcam}
          intraoralStream={activeIntraoral}
          mobileStream={remoteMobile}
          seniorStream={activeSenior}
          extraSeniorFeeds={
            !isJunior && remoteSeniors.length > 0
              ? remoteSeniors.map((f, i) => ({
                  id: f.peerId,
                  label: participants.find((p) => p.socketId === f.peerId || p.id === f.participantId)?.name || `Senior ${i + 1}`,
                  stream: f.stream,
                }))
              : isJunior && remoteSeniors.length > 1
              ? remoteSeniors.slice(1).map((f, i) => ({
                  id: f.peerId,
                  label: participants.find((p) => p.socketId === f.peerId || p.id === f.participantId)?.name || `Co-Senior ${i + 2}`,
                  stream: f.stream,
                }))
              : []
          }
          screenStream={sharedScreen}
          screenLabel={localScreenStream ? 'Your shared screen' : 'Shared screen / radiograph'}
          onBroadcastStroke={(stroke) => {
            setHasLiveMarkings(true);
            broadcastStroke(stroke);
          }}
          externalStrokes={externalStrokes}
          onTriggerSnapshot={triggerSnapshot}
          onTriggerScreenSnapshot={triggerScreenSnapshot}
          networkStats={networkStats}
          isMobileBackgrounded={isMobileBackgrounded}
          pausedFeeds={pausedFeeds}
          onResumeFeed={monitor.resumeFeed}
          speakingFeeds={speakingFeeds}
          mutedFeeds={mutedFeeds}
          isModalOpen={isWrapUpOpen || isSettingsOpen || isRecordingOpen || isMobileModalOpen || isDeviceModalOpen || !!activeFreezeSnapshot}
          onFocusChange={handleFocusChange}
          clearSignal={clearSignal}
          onPrimaryCanvasReady={handlePrimaryCanvas}
          isLaserActive={isLaserActive}
          onToggleLaser={() => setIsLaserActive((v) => !v)}
          onOpenDeviceModal={() => setIsDeviceModalOpen(true)}
          onOpenMobileModal={() => setIsMobileModalOpen(true)}
          dockOpen={dockOpen}
          dockTab={dockTab}
          onSelectDockTab={handleSelectDockTab}
          onCloseDock={() => setDockOpen(false)}
          snapshotCount={snapshotCount}
          unreadChatCount={unreadChatCount}
          caseContent={
            <CaseGalleryDrawer
              embedded
              isOpen={dockOpen && dockTab === 'case'}
              onClose={() => setDockOpen(false)}
              snapshots={persistence.snapshots}
              onDeleteSnapshot={persistence.removeSnapshot}
              onSelectSnapshotToAnnotate={(snap) => {
                setIsFreezeDraft(false);
                setActiveFreezeSnapshot(snap);
              }}
              roomId={roomId}
              dentistName={self.name}
              consultants={participants.filter((p) => p.role === 'senior-doctor')}
              chatMessages={persistence.chatMessages}
              caseSyncedAt={caseSyncedAt}
              caseDetails={persistence.caseDetails}
              onCaseDetailsChange={persistence.updateCaseDetails}
              sessionStartedAt={persistence.sessionStartedAt}
              onEndAndClearCase={async () => {
                await persistence.clear();
                toastRef.current.info('Case data cleared', 'Snapshots, chat and notes were removed from this device.');
              }}
              onPdfExported={({ bytes }) => {
                setPdfExported(true);
                void postAudit(roomId, 'pdf_exported', { bytes });
              }}
              persistenceAvailable={persistence.persistenceAvailable}
            />
          }
          chatContent={
            <InCallChat
              embedded
              messages={persistence.chatMessages}
              onSendMessage={sendChatMessage}
              isOpen={dockOpen && dockTab === 'chat'}
              onClose={() => setDockOpen(false)}
              currentUserRole={role}
              currentUserId={self.id}
            />
          }
        />
      </ErrorBoundary>

      <ControlDock
        role={role}
        isAudioMuted={isAudioMuted}
        onToggleAudio={toggleAudio}
        isVideoEnabled={rtc.isVideoEnabled}
        onToggleVideo={rtc.toggleVideo}
        onOpenDeviceModal={() => setIsDeviceModalOpen(true)}
        onOpenMobileModal={() => setIsMobileModalOpen(true)}
        onTriggerSnapshot={handleTriggerSnapshot}
        isLaserActive={isLaserActive}
        onToggleLaser={() => setIsLaserActive((v) => !v)}
        onShareScreen={toggleScreenShare}
        isScreenSharing={!!localScreenStream}
        screenShareSupported={screen.isSupported}
        onOpenRecording={() => setIsRecordingOpen(true)}
        isRecording={isLocallyRecording}
        onEndCall={() => setIsWrapUpOpen(true)}
        micDevices={devices.audioDevices}
        selectedMicId={devices.selectedAudioId}
        onSelectMic={devices.setSelectedAudioId}
        speakerDevices={audioOut.speakers}
        selectedSpeakerId={audioOut.selectedSpeakerId}
        onSelectSpeaker={audioOut.setSelectedSpeakerId}
        speakerSelectionSupported={audioOut.isSupported}
        featureFlags={institutionId ? institutionFeatures : null}
      />

      {firstTrouble && (
        <ReconnectOverlay
          visible
          scope="global"
          target={firstTrouble.target}
          disconnectedSince={troubleSince[firstTrouble.target]}
          onForceReconnect={() => forceReconnect(participants.find((p) => p.role === firstTrouble.peerRole)?.id, true)}
        />
      )}

      {useSfu && (
        <LiveKitBridge
          enabled={!!self}
          roomId={roomId}
          isLiveKitAvailable={isLiveKitAvailable}
          selfRole={role}
          webcamStream={webcamStream}
          intraoralStream={intraoralStream}
          audioStream={audioStream}
          onFatalError={handleSfuFatal}
          onChange={handleLivekit}
        />
      )}

      <ShutterFlash trigger={shutterCount} soundEnabled={shutterSound} announcement="Snapshot captured" />

      {activeFreezeSnapshot && (
        <ErrorBoundary label="annotation studio" onReset={() => setActiveFreezeSnapshot(null)}>
          <LazyFreezeAnnotateStudio
            key={activeFreezeSnapshot.id}
            snapshot={activeFreezeSnapshot}
            currentUserRole={role}
            currentUserId={self.id}
            currentUserName={self.name}
            onClose={() => {
              setActiveFreezeSnapshot(null);
              setIsFreezeDraft(false);
            }}
            isDraft={isFreezeDraft}
            onDiscard={() => {
              setActiveFreezeSnapshot(null);
              setIsFreezeDraft(false);
            }}
            onSaveToGallery={(annotated) => {
              if (isFreezeDraft) {
                setIsFreezeDraft(false);
                handleSnapshotReceived(annotated);
                void shareSnapshot(annotated);
              } else {
                persistence.upsertSnapshot(annotated);
              }
            }}
            onBroadcastAnnotationUpdate={(update) => socket?.emit('freeze-annotation-update', update)}
            externalUpdate={freezeAnnotationUpdate}
            onImportImage={handleImportImage}
          />
        </ErrorBoundary>
      )}

      {mountMobile && (
        <LazyMobilePairingModal
          isOpen={isMobileModalOpen}
          onClose={() => setIsMobileModalOpen(false)}
          pairing={pairing}
          onGenerate={handleGeneratePairing}
          onRevoke={handleRevokePairing}
          isGenerating={pairingBusy}
          error={pairingError}
          isMobileConnected={mobileLinkState === 'connected'}
          mobileStatus={mobileDeviceStatus}
        />
      )}

      {mountDevices && (
        <LazyIntraoralCamManager
          videoDevices={devices.videoDevices}
          audioDevices={devices.audioDevices}
          speakerDevices={audioOut.speakers}
          selectedWebcamId={devices.selectedWebcamId}
          selectedIntraoralId={devices.selectedIntraoralId}
          selectedAudioId={devices.selectedAudioId}
          selectedSpeakerId={audioOut.selectedSpeakerId}
          onSelectWebcam={devices.setSelectedWebcamId}
          onSelectIntraoral={devices.setSelectedIntraoralId}
          onSelectAudio={devices.setSelectedAudioId}
          onSelectSpeaker={audioOut.setSelectedSpeakerId}
          speakerSelectionSupported={audioOut.isSupported}
          onPlayTestChime={audioOut.playTestChime}
          onSwapCameras={swapCameras}
          onRefreshDevices={devices.refreshDevices}
          usbContentionWarning={devices.usbContentionWarning}
          activeIntraoralStream={hardware.activeIntraoralStream}
          activeWebcamStream={hardware.activeWebcamStream}
          activeAudioStream={audioStream}
          isOpen={isDeviceModalOpen}
          onClose={() => setIsDeviceModalOpen(false)}
        />
      )}

      {mountRecording && (
        <LazyRecordingControls isOpen={isRecordingOpen} onClose={() => setIsRecordingOpen(false)} recorder={recorder} participantName={self.name} />
      )}

      {mountSettings && (
        <LazySettingsPanel
          isOpen={isSettingsOpen}
          onClose={() => setIsSettingsOpen(false)}
          onOpenShortcuts={() => setIsShortcutsOpen(true)}
          links={links.map((l) => ({ label: l.label, state: l.state === 'absent' ? 'none' : l.state }))}
          metrics={monitor.metrics}
          activeTier={monitor.effectiveTier}
          transport={sfuActive ? 'sfu' : 'p2p'}
          getPeerConnections={getPeerConnections}
        />
      )}
      <ShortcutsLegend open={isShortcutsOpen} onOpenChange={setIsShortcutsOpen} showTrigger={false} />

      {mountWrapUp && (
        <LazyWrapUpModal
          isOpen={isWrapUpOpen}
          sessionDurationSeconds={timer.elapsedSeconds}
          snapshotCount={snapshotCount}
          unexportedSnapshotCount={pdfExported ? 0 : snapshotCount}
          isRecording={recorder.status === 'recording' || recorder.status === 'paused'}
          recordingElapsedSeconds={Math.floor(recorder.elapsedMs / 1000)}
          hasUnsavedRecording={recorder.status === 'finalizing'}
          recordingBytes={recorder.bytesWritten}
          pdfExported={pdfExported}
          onExportPdf={handleExportPdf}
          onStopRecording={() => recorder.stop()}
          onConfirmEnd={handleConfirmEnd}
          onCancel={() => setIsWrapUpOpen(false)}
        />
      )}
    </div>
  );
}
