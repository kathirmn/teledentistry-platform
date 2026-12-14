'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Eye,
  FolderOpen,
  LayoutGrid,
  LogOut,
  Maximize2,
  MessageSquare,
  ShieldCheck,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { FreezeFramePayload, VideoFeedType } from '@/lib/webrtc-types';
import { getInstitutionById } from '@/lib/institutions';
import { getInstitutionMe } from '@/lib/institution-api';
import { useObserverSession } from '@/hooks/useObserverSession';
import { useSessionTimer } from '@/hooks/useSessionTimer';
import { MultiFeedDashboard } from '@/components/clinical/MultiFeedDashboard';
import { CaseGalleryDrawer } from '@/components/clinical/CaseGalleryDrawer';
import { InCallChat } from '@/components/communication/InCallChat';
import { FreezeAnnotateStudio } from '@/components/telestration/FreezeAnnotateStudio';
import type { FeedPauseReason, ViewportFeedType } from '@/components/clinical/VideoViewport';
import type { DockTab } from '@/components/communication/SessionHeader';
import { ThemeSwitcher } from '@/components/ui/ThemeProvider';

const FEEDS: VideoFeedType[] = ['intraoral', 'webcam', 'mobile', 'senior-cam'];

export default function InstitutionObserverRoomPage() {
  const params = useParams();
  const router = useRouter();
  const roomId = String((params as { roomId?: string }).roomId ?? '').toUpperCase();

  const [authReady, setAuthReady] = useState(false);
  const [institutionName, setInstitutionName] = useState('Vinayaka Missions');
  const [dockOpen, setDockOpen] = useState(true);
  const [dockTab, setDockTab] = useState<DockTab>('feeds');
  const [selectedSnap, setSelectedSnap] = useState<FreezeFramePayload | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    getInstitutionMe()
      .then((me) => {
        if (cancelled) return;
        setInstitutionName(me.institutionName);
        setAuthReady(true);
      })
      .catch(() => {
        if (!cancelled) router.replace('/institution/admin');
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  const obs = useObserverSession(roomId, authReady);
  const timer = useSessionTimer(obs.sessionStartedAt);

  useEffect(() => {
    if (obs.status === 'error' && (obs.error?.code === 'REVOKED' || obs.error?.code === 'UNAUTHORIZED')) {
      router.replace('/institution/admin');
    }
  }, [obs.status, obs.error, router]);

  const handleSelectDockTab = useCallback(
    (tab: DockTab) => {
      setDockOpen((open) => (open && dockTab === tab ? false : true));
      setDockTab(tab);
    },
    [dockTab]
  );

  const handleToggleFullscreen = useCallback(() => {
    const el = stageRef.current;
    if (!el || typeof document === 'undefined') return;
    if (!document.fullscreenElement) {
      void el.requestFullscreen?.().catch(() => undefined);
    } else {
      void document.exitFullscreen?.().catch(() => undefined);
    }
  }, []);

  const handleLeave = useCallback(() => {
    obs.leave();
    router.push('/institution/admin/dashboard');
  }, [obs, router]);

  const pausedFeeds = useMemo(() => {
    const out: Partial<Record<VideoFeedType, FeedPauseReason>> = {};
    FEEDS.forEach((f) => {
      if (obs.pausedFeeds[f]) out[f] = 'bandwidth';
    });
    if (obs.isMobileBackgrounded) out.mobile = 'os-background';
    return out;
  }, [obs.pausedFeeds, obs.isMobileBackgrounded]);

  const mutedFeeds = useMemo(() => {
    const out: Partial<Record<ViewportFeedType, boolean>> = {};
    obs.participants.forEach((p) => {
      const f: ViewportFeedType = p.role === 'senior-doctor' ? 'senior-cam' : p.role === 'mobile-cam' ? 'mobile' : 'webcam';
      out[f] = obs.remoteMediaStates[p.id]?.audioMuted ?? false;
    });
    return out;
  }, [obs.participants, obs.remoteMediaStates]);

  // Neutral loading skeleton while checking /api/institution/me
  if (!authReady) {
    return (
      <div className="flex-1 flex flex-col bg-canvas">
        <div className="h-14 border-b border-line/70 px-6 flex items-center justify-between">
          <div className="h-5 w-52 bg-elevated rounded animate-pulse" />
          <div className="h-7 w-32 bg-elevated rounded-full animate-pulse" />
        </div>
        <div className="flex-1 p-6">
          <div className="h-full rounded-2xl bg-elevated animate-pulse" />
        </div>
      </div>
    );
  }

  if (obs.status === 'error' && obs.error) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-canvas px-6 text-center">
        <div className="max-w-md space-y-4">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-warning-soft text-warning border border-warning/30 text-xs font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden />
            <span>{obs.error.code === 'OBSERVER_LIMIT' ? 'Monitor Limit Reached' : 'Monitor Unavailable'}</span>
          </div>
          <h1 className="font-display text-2xl font-semibold text-fg">{obs.error.message}</h1>
          <Link
            href="/institution/admin/dashboard"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-accent hover:bg-accent-hover text-accent-fg text-sm font-semibold transition"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden />
            <span>Back to Command Wall</span>
          </Link>
        </div>
      </div>
    );
  }

  if (obs.status === 'ended') {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-canvas px-6 text-center">
        <div className="max-w-md space-y-4">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-elevated border border-line text-xs font-semibold text-fg-muted">
            {roomId} · {institutionName}
          </span>
          <h1 className="font-display text-2xl font-semibold text-fg">Consultation ended</h1>
          <p className="text-sm text-fg-muted">
            The clinical team has concluded this session. Live streams have been closed.
          </p>
          <Link
            href="/institution/admin/dashboard"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-accent hover:bg-accent-hover text-accent-fg text-sm font-semibold transition"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden />
            <span>Return to Command Wall</span>
          </Link>
        </div>
      </div>
    );
  }

  const instLabel = getInstitutionById(obs.institutionId)?.name ?? institutionName;
  const junior = obs.participants.find((p) => p.role === 'junior-dentist');
  const consultants = obs.participants.filter((p) => p.role === 'senior-doctor');
  const displayedFreeze = selectedSnap ?? obs.activeFreezeSnapshot;

  return (
    <div ref={stageRef} className="flex-1 flex flex-col h-full bg-canvas overflow-hidden select-none relative">
      {/* Slim 56px Read-Only Inspector Header */}
      <header className="h-14 shrink-0 border-b border-line/70 px-3 sm:px-5 flex items-center justify-between gap-2 bg-canvas">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={handleLeave}
            className="h-8 px-2.5 rounded-lg bg-elevated hover:bg-sunken border border-line text-xs font-semibold text-fg inline-flex items-center gap-1.5 transition cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden />
            <span className="hidden sm:inline">Command Wall</span>
          </button>

          <span className="hidden md:inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-accent-soft text-accent-soft-fg border border-accent/30 truncate">
            {instLabel}
          </span>

          <div className="flex items-center gap-2 min-w-0 text-xs">
            <span className="font-mono font-bold text-fg clinical-nums">{roomId}</span>
            {obs.departmentLabel && <span className="hidden sm:inline text-fg-muted truncate">· {obs.departmentLabel}</span>}
            <span className="font-mono text-fg-muted clinical-nums">{timer.formatted}</span>
          </div>

          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-elevated border border-line text-[11px] font-semibold text-fg-muted shrink-0">
            <Eye className="w-3 h-3 text-accent" aria-hidden />
            <span>Read-Only Monitor</span>
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <div className="flex items-center gap-1 bg-elevated p-1 rounded-lg border border-line">
            {(
              [
                { id: 'feeds', label: 'Feeds', icon: LayoutGrid },
                { id: 'case', label: 'Case', icon: FolderOpen, count: obs.snapshots.length },
                { id: 'chat', label: 'Chat', icon: MessageSquare, count: obs.chatMessages.length },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              const active = dockOpen && dockTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => handleSelectDockTab(t.id)}
                  className={`h-7 px-2.5 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
                    active ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden />
                  <span className="hidden sm:inline">{t.label}</span>
                  {'count' in t && t.count > 0 && (
                    <span className="text-[10px] font-mono clinical-nums px-1 rounded bg-elevated text-fg-muted">{t.count}</span>
                  )}
                </button>
              );
            })}
          </div>
          <ThemeSwitcher />
        </div>
      </header>

      {/* Main 3-Zone Read-Only Operatory Stage */}
      <div className="flex-1 min-h-0 flex flex-col">
        <MultiFeedDashboard
          readOnly
          currentUserRole="senior-doctor"
          currentUserId="institution-observer"
          currentUserName={instLabel}
          webcamStream={obs.webcamStream}
          intraoralStream={obs.intraoralStream}
          mobileStream={obs.mobileStream}
          seniorStream={obs.seniorStream}
          screenStream={obs.screenStream}
          onBroadcastStroke={() => undefined}
          externalStrokes={obs.externalStrokes}
          onTriggerSnapshot={() => undefined}
          networkStats={obs.networkStats}
          isMobileBackgrounded={obs.isMobileBackgrounded}
          pausedFeeds={pausedFeeds}
          mutedFeeds={mutedFeeds}
          clearSignal={obs.clearSignal}
          dockOpen={dockOpen}
          dockTab={dockTab}
          onSelectDockTab={handleSelectDockTab}
          onCloseDock={() => setDockOpen(false)}
          snapshotCount={obs.snapshots.length}
          unreadChatCount={0}
          caseContent={
            <CaseGalleryDrawer
              embedded
              readOnly
              isOpen={dockOpen && dockTab === 'case'}
              onClose={() => setDockOpen(false)}
              snapshots={obs.snapshots}
              onDeleteSnapshot={() => undefined}
              onSelectSnapshotToAnnotate={(snap) => setSelectedSnap(snap)}
              roomId={roomId}
              dentistName={junior?.name ?? 'Clinician'}
              consultants={consultants}
              chatMessages={obs.chatMessages}
              caseDetails={obs.caseDetails}
              sessionStartedAt={obs.sessionStartedAt}
            />
          }
          chatContent={
            <InCallChat
              embedded
              readOnly
              messages={obs.chatMessages}
              onSendMessage={() => undefined}
              isOpen={dockOpen && dockTab === 'chat'}
              onClose={() => setDockOpen(false)}
              currentUserRole="senior-doctor"
            />
          }
        />
      </div>

      {/* Safe Observer-Only Bottom Dock */}
      <footer className="h-14 shrink-0 border-t border-line/70 bg-surface/90 backdrop-blur-md px-4 flex items-center justify-center gap-3">
        {obs.observerAudioAllowed ? (
          <button
            type="button"
            onClick={obs.toggleListening}
            aria-pressed={obs.isListening}
            className={`h-9 px-3.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 transition cursor-pointer ${
              obs.isListening
                ? 'bg-accent text-accent-fg border-accent'
                : 'bg-elevated hover:bg-sunken text-fg border-line'
            }`}
          >
            {obs.isListening ? <Volume2 className="w-4 h-4" aria-hidden /> : <VolumeX className="w-4 h-4" aria-hidden />}
            <span>{obs.isListening ? 'Audio Live (Mute)' : 'Audio (Muted — click to listen)'}</span>
          </button>
        ) : (
          <span className="h-9 px-3.5 rounded-xl bg-elevated border border-line text-xs font-medium text-fg-muted inline-flex items-center gap-2">
            <VolumeX className="w-4 h-4" aria-hidden />
            <span>Audio disabled by institution policy</span>
          </span>
        )}

        <button
          type="button"
          onClick={handleToggleFullscreen}
          className="h-9 px-3.5 rounded-xl bg-elevated hover:bg-sunken border border-line text-xs font-semibold text-fg inline-flex items-center gap-2 transition cursor-pointer"
        >
          <Maximize2 className="w-4 h-4" aria-hidden />
          <span>Fullscreen</span>
        </button>

        <button
          type="button"
          onClick={handleLeave}
          className="h-9 px-3.5 rounded-xl bg-danger-soft hover:bg-danger/20 border border-danger/30 text-danger text-xs font-semibold inline-flex items-center gap-2 transition cursor-pointer"
        >
          <LogOut className="w-4 h-4" aria-hidden />
          <span>Leave Monitor</span>
        </button>
      </footer>

      {displayedFreeze && (
        <FreezeAnnotateStudio
          key={displayedFreeze.id}
          readOnly
          snapshot={displayedFreeze}
          currentUserRole="senior-doctor"
          currentUserId="institution-observer"
          currentUserName={instLabel}
          onClose={() => setSelectedSnap(null)}
          onSaveToGallery={() => undefined}
          externalUpdate={obs.freezeAnnotationUpdate}
        />
      )}
    </div>
  );
}
