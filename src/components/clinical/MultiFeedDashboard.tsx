'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  VideoFeedType,
  ParticipantRole,
  TelestrationStroke,
  NetworkHealthStats,
} from '@/lib/webrtc-types';
import { VideoViewport, FeedPauseReason, ViewportFeedType } from './VideoViewport';
import { WorkspaceDock } from './WorkspaceDock';
import type { DockTab } from '@/components/communication/SessionHeader';
import { useFootPedalHotkey } from '@/hooks/useFootPedalHotkey';
import { Plus, Smartphone, UserPlus, Video } from 'lucide-react';

interface FeedSlot {
  id: string;
  type: ViewportFeedType;
  label: string;
  stream: MediaStream | null;
  pausedReason: FeedPauseReason | null;
}

export interface FeedLinkMetrics {
  bitrateKbps?: number | null;
  packetLossPercent?: number | null;
}

export interface MultiFeedDashboardProps {
  currentUserRole: ParticipantRole;
  currentUserId: string;
  currentUserName: string;
  webcamStream: MediaStream | null;
  intraoralStream: MediaStream | null;
  mobileStream: MediaStream | null;
  seniorStream: MediaStream | null;
  extraSeniorFeeds?: Array<{ id: string; label: string; stream: MediaStream }>;
  screenStream?: MediaStream | null;
  screenLabel?: string;
  onBroadcastStroke: (stroke: TelestrationStroke) => void;
  externalStrokes?: TelestrationStroke[];
  onTriggerSnapshot: (feedType: VideoFeedType) => void;
  onTriggerScreenSnapshot?: () => void;
  networkStats: NetworkHealthStats;
  isMobileBackgrounded?: boolean;
  pausedFeeds?: Partial<Record<VideoFeedType, FeedPauseReason>>;
  onResumeFeed?: (feed: VideoFeedType) => void;
  speakingFeeds?: Partial<Record<ViewportFeedType, boolean>>;
  mutedFeeds?: Partial<Record<ViewportFeedType, boolean>>;
  feedMetrics?: Partial<Record<ViewportFeedType, FeedLinkMetrics>>;
  isModalOpen?: boolean;
  autoFocusScreen?: boolean;
  onFocusChange?: (feed: ViewportFeedType) => void;
  clearSignal?: number;
  onPrimaryCanvasReady?: (canvas: HTMLCanvasElement | null) => void;
  isLaserActive?: boolean;
  onToggleLaser?: () => void;
  onOpenDeviceModal?: () => void;
  onOpenMobileModal?: () => void;
  onCopyInvite?: () => void | Promise<void>;
  dockOpen: boolean;
  dockTab: DockTab;
  onSelectDockTab: (tab: DockTab) => void;
  onCloseDock: () => void;
  snapshotCount: number;
  unreadChatCount: number;
  caseContent: React.ReactNode;
  chatContent: React.ReactNode;
  readOnly?: boolean;
}

const NO_STROKES: TelestrationStroke[] = [];
const NO_PAUSES: Partial<Record<VideoFeedType, FeedPauseReason>> = {};
const NO_FLAGS: Partial<Record<ViewportFeedType, boolean>> = {};
const NO_METRICS: Partial<Record<ViewportFeedType, FeedLinkMetrics>> = {};

const AUTO_PRIORITY: ViewportFeedType[] = ['screen', 'intraoral', 'mobile', 'webcam', 'senior-cam'];

function isLiveStream(s: MediaStream | null | undefined): boolean {
  return Boolean(s && s.getVideoTracks().some((t) => t.readyState === 'live'));
}

function MultiFeedDashboardImpl({
  currentUserRole,
  currentUserId,
  currentUserName,
  webcamStream,
  intraoralStream,
  mobileStream,
  seniorStream,
  extraSeniorFeeds = [],
  screenStream = null,
  screenLabel = 'Shared Screen / Radiograph',
  onBroadcastStroke,
  externalStrokes = NO_STROKES,
  onTriggerSnapshot,
  onTriggerScreenSnapshot,
  networkStats,
  isMobileBackgrounded = false,
  pausedFeeds = NO_PAUSES,
  onResumeFeed,
  speakingFeeds = NO_FLAGS,
  mutedFeeds = NO_FLAGS,
  feedMetrics = NO_METRICS,
  isModalOpen = false,
  autoFocusScreen = true,
  onFocusChange,
  clearSignal,
  onPrimaryCanvasReady,
  isLaserActive = false,
  onToggleLaser,
  onOpenDeviceModal,
  onOpenMobileModal,
  onCopyInvite,
  dockOpen,
  dockTab,
  onSelectDockTab,
  onCloseDock,
  snapshotCount,
  unreadChatCount,
  caseContent,
  chatContent,
  readOnly = false,
}: MultiFeedDashboardProps) {
  const [pinnedFeed, setPinnedFeed] = useState<ViewportFeedType | null>(null);
  const hasScreen = Boolean(screenStream);
  const prevHadScreen = useRef(false);
  const prevHadIntraoral = useRef(isLiveStream(intraoralStream));

  useEffect(() => {
    if (hasScreen && !prevHadScreen.current && autoFocusScreen) setPinnedFeed('screen');
    if (!hasScreen && prevHadScreen.current) setPinnedFeed((p) => (p === 'screen' ? null : p));
    prevHadScreen.current = hasScreen;
  }, [hasScreen, autoFocusScreen]);

  // Auto-promote USB intraoral camera when newly plugged in
  const hasIntraoral = isLiveStream(intraoralStream);
  useEffect(() => {
    if (hasIntraoral && !prevHadIntraoral.current) setPinnedFeed('intraoral');
    prevHadIntraoral.current = hasIntraoral;
  }, [hasIntraoral]);

  const baseFeeds: FeedSlot[] = [
    { id: 'intraoral', type: 'intraoral', label: 'USB Intraoral Camera', stream: intraoralStream, pausedReason: pausedFeeds.intraoral ?? null },
    { id: 'webcam', type: 'webcam', label: 'Clinician / Face Webcam', stream: webcamStream, pausedReason: pausedFeeds.webcam ?? null },
    {
      id: 'mobile',
      type: 'mobile',
      label: 'Mobile Companion',
      stream: mobileStream,
      pausedReason: pausedFeeds.mobile ?? (isMobileBackgrounded ? 'os-background' : null),
    },
    { id: 'senior-cam', type: 'senior-cam', label: 'Senior Specialist', stream: seniorStream, pausedReason: pausedFeeds['senior-cam'] ?? null },
  ];
  if (hasScreen) {
    baseFeeds.push({ id: 'screen', type: 'screen', label: screenLabel, stream: screenStream, pausedReason: null });
  }
  for (const extra of extraSeniorFeeds) {
    baseFeeds.push({ id: extra.id, type: 'senior-cam', label: extra.label, stream: extra.stream, pausedReason: pausedFeeds['senior-cam'] ?? null });
  }

  // Smart Auto-Stage: use pinnedFeed if its stream is live (or if no other stream is live);
  // otherwise auto-promote the highest-priority active stream.
  const effectivePrimary: ViewportFeedType = (() => {
    if (pinnedFeed) {
      const pinnedSlot = baseFeeds.find((f) => f.type === pinnedFeed);
      if (pinnedSlot && (isLiveStream(pinnedSlot.stream) || !baseFeeds.some((f) => isLiveStream(f.stream)))) {
        return pinnedFeed;
      }
    }
    for (const candidate of AUTO_PRIORITY) {
      const slot = baseFeeds.find((f) => f.type === candidate);
      if (slot && isLiveStream(slot.stream)) return candidate;
    }
    return 'intraoral';
  })();

  // Never bandwidth-pause the currently focused primary feed
  const feeds: FeedSlot[] = baseFeeds.map((f) => {
    if (f.type === effectivePrimary && f.pausedReason === 'bandwidth') {
      return { ...f, pausedReason: null };
    }
    return f;
  });

  useEffect(() => {
    onFocusChange?.(effectivePrimary);
  }, [effectivePrimary, onFocusChange]);

  const latest = useRef({ onTriggerSnapshot, onTriggerScreenSnapshot });
  latest.current = { onTriggerSnapshot, onTriggerScreenSnapshot };
  const handlers = useMemo(() => {
    const mk = (t: ViewportFeedType) => ({
      swap: () => setPinnedFeed(t),
      snap: () => (t === 'screen' ? latest.current.onTriggerScreenSnapshot?.() : latest.current.onTriggerSnapshot(t)),
    });
    return {
      intraoral: mk('intraoral'),
      webcam: mk('webcam'),
      mobile: mk('mobile'),
      'senior-cam': mk('senior-cam'),
      screen: mk('screen'),
    } as const;
  }, []);

  useFootPedalHotkey({
    onTriggerSnapshot: () => {
      if (effectivePrimary === 'screen') onTriggerScreenSnapshot?.();
      else onTriggerSnapshot(effectivePrimary);
    },
    enabled: !readOnly,
    isModalOpen,
  });

  const primaryFeed = feeds.find((f) => f.type === effectivePrimary) || feeds[0];
  const carouselFeeds = feeds.filter((f) => f.id !== primaryFeed.id);

  const renderViewport = (feed: FeedSlot, isPrimary: boolean) => (
    <VideoViewport
      feedType={feed.type}
      label={feed.label}
      stream={feed.stream}
      isPrimary={isPrimary}
      currentUserRole={currentUserRole}
      currentUserId={currentUserId}
      currentUserName={currentUserName}
      onSwapFocus={isPrimary ? undefined : handlers[feed.type].swap}
      onBroadcastStroke={onBroadcastStroke}
      externalStrokes={externalStrokes}
      pausedReason={feed.pausedReason}
      onResumeBandwidthPause={
        !readOnly && feed.pausedReason === 'bandwidth' && feed.type !== 'screen' && onResumeFeed
          ? () => onResumeFeed(feed.type as VideoFeedType)
          : undefined
      }
      isSpeaking={Boolean(speakingFeeds[feed.type])}
      isAudioMuted={Boolean(mutedFeeds[feed.type])}
      bitrateKbps={feedMetrics[feed.type]?.bitrateKbps ?? null}
      packetLossPercent={feedMetrics[feed.type]?.packetLossPercent ?? null}
      onSnapshot={readOnly ? undefined : handlers[feed.type].snap}
      enableTelestration={feed.type !== 'screen'}
      clearSignal={clearSignal}
      onCanvasReady={isPrimary ? onPrimaryCanvasReady : undefined}
      isLaserActive={!readOnly && isPrimary ? isLaserActive : false}
      onToggleLaser={!readOnly && isPrimary ? onToggleLaser : undefined}
      readOnly={readOnly}
    />
  );

  // Disconnected optional feeds render as compact inline action chips instead of giant empty dark boxes
  const feedsContent = (
    <>
      {carouselFeeds.map((feed) => {
        const active = isLiveStream(feed.stream) || Boolean(feed.pausedReason);
        if (!active && feed.type === 'intraoral') {
          return (
            <div key="chip-intraoral" data-feed="intraoral" className="rounded-xl border border-dashed border-line bg-elevated/60 p-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Video className="w-4 h-4 text-fg-subtle shrink-0" aria-hidden />
                <span className="text-xs font-medium text-fg-muted truncate">USB Intraoral Camera</span>
              </div>
              {!readOnly && currentUserRole === 'junior-dentist' && onOpenDeviceModal ? (
                <button
                  type="button"
                  onClick={onOpenDeviceModal}
                  className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface hover:bg-sunken border border-line text-xs font-semibold text-fg transition cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 text-accent" aria-hidden />
                  <span>Connect</span>
                </button>
              ) : (
                <span className="text-xs text-fg-subtle">Not connected</span>
              )}
            </div>
          );
        }
        if (!active && feed.type === 'mobile') {
          return (
            <div key="chip-mobile" data-feed="mobile" className="rounded-xl border border-dashed border-line bg-elevated/60 p-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Smartphone className="w-4 h-4 text-fg-subtle shrink-0" aria-hidden />
                <span className="text-xs font-medium text-fg-muted truncate">Mobile Companion</span>
              </div>
              {!readOnly && currentUserRole === 'junior-dentist' && onOpenMobileModal ? (
                <button
                  type="button"
                  onClick={onOpenMobileModal}
                  className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface hover:bg-sunken border border-line text-xs font-semibold text-fg transition cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 text-accent" aria-hidden />
                  <span>Pair</span>
                </button>
              ) : (
                <span className="text-xs text-fg-subtle">Not paired</span>
              )}
            </div>
          );
        }
        if (!active && feed.type === 'senior-cam') {
          return (
            <div key="chip-senior" data-feed="senior-cam" className="rounded-xl border border-dashed border-line bg-elevated/60 p-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-warning motion-safe:animate-pulse shrink-0" aria-hidden />
                <span className="text-xs font-medium text-fg-muted truncate">Waiting for specialist</span>
              </div>
              {!readOnly && currentUserRole === 'junior-dentist' && onCopyInvite && (
                <button
                  type="button"
                  onClick={() => void onCopyInvite()}
                  className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface hover:bg-sunken border border-line text-xs font-semibold text-fg transition cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5 text-accent" aria-hidden />
                  <span>Copy Invite</span>
                </button>
              )}
            </div>
          );
        }
        return (
          <div key={feed.id} className="w-full">
            {renderViewport(feed, false)}
          </div>
        );
      })}
    </>
  );

  return (
    <div className="flex-1 flex min-h-0 bg-canvas overflow-hidden">
      {/* Primary Clinical Video Stage */}
      <div className="flex-1 min-w-0 min-h-0 p-2 sm:p-3 flex flex-col">
        <div className="flex-1 min-h-0 rounded-xl overflow-hidden">{renderViewport(primaryFeed, true)}</div>
      </div>

      {/* Unified Collapsible Right Workspace Dock (Feeds | Case | Chat) */}
      <WorkspaceDock
        isOpen={dockOpen}
        activeTab={dockTab}
        onSelectTab={onSelectDockTab}
        onClose={onCloseDock}
        snapshotCount={snapshotCount}
        unreadChatCount={unreadChatCount}
        feedsContent={feedsContent}
        caseContent={caseContent}
        chatContent={chatContent}
      />
    </div>
  );
}

export const MultiFeedDashboard = React.memo(MultiFeedDashboardImpl);
