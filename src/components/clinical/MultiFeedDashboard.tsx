'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  VideoFeedType,
  ParticipantRole,
  TelestrationStroke,
  NetworkHealthStats,
} from '@/lib/webrtc-types';
import { VideoViewport, FeedPauseReason, ViewportFeedType } from './VideoViewport';
import { useFootPedalHotkey } from '@/hooks/useFootPedalHotkey';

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
  /** Screen share / radiograph feed. A 'screen' slot appears in the carousel only while this is non-null. */
  screenStream?: MediaStream | null;
  screenLabel?: string;
  onBroadcastStroke: (stroke: TelestrationStroke) => void;
  externalStrokes?: TelestrationStroke[];
  onTriggerSnapshot: (feedType: VideoFeedType) => void;
  /** Called instead when the primary feed is the screen/radiograph slot. */
  onTriggerScreenSnapshot?: () => void;
  networkStats: NetworkHealthStats;
  isMobileBackgrounded?: boolean;
  /** Explicit per-feed pause reason; overrides the automatic critical-tier / backgrounded derivation. Use `reconnecting` for ICE drops. */
  pausedFeeds?: Partial<Record<VideoFeedType, FeedPauseReason>>;
  /** Active-speaker glow per feed. */
  speakingFeeds?: Partial<Record<ViewportFeedType, boolean>>;
  /** Remote-muted icon per feed. */
  mutedFeeds?: Partial<Record<ViewportFeedType, boolean>>;
  feedMetrics?: Partial<Record<ViewportFeedType, FeedLinkMetrics>>;
  /** Suppress the foot pedal while a page-level modal is open. */
  isModalOpen?: boolean;
  /** Focus the screen slot automatically when sharing starts (default true). */
  autoFocusScreen?: boolean;
  /** Fires with the feed shown in the primary viewport whenever it changes (for follow-focus recording). */
  onFocusChange?: (feed: ViewportFeedType) => void;
  /** Increment to wipe every live marking on every viewport. */
  clearSignal?: number;
  /** Receives the primary viewport's telestration canvas (null while unavailable) for recording burn-in. */
  onPrimaryCanvasReady?: (canvas: HTMLCanvasElement | null) => void;
}

const NO_STROKES: TelestrationStroke[] = [];
const NO_PAUSES: Partial<Record<VideoFeedType, FeedPauseReason>> = {};
const NO_FLAGS: Partial<Record<ViewportFeedType, boolean>> = {};
const NO_METRICS: Partial<Record<ViewportFeedType, FeedLinkMetrics>> = {};

function MultiFeedDashboardImpl({
  currentUserRole,
  currentUserId,
  currentUserName,
  webcamStream,
  intraoralStream,
  mobileStream,
  seniorStream,
  screenStream = null,
  screenLabel = 'Shared Screen / Radiograph',
  onBroadcastStroke,
  externalStrokes = NO_STROKES,
  onTriggerSnapshot,
  onTriggerScreenSnapshot,
  networkStats,
  isMobileBackgrounded = false,
  pausedFeeds = NO_PAUSES,
  speakingFeeds = NO_FLAGS,
  mutedFeeds = NO_FLAGS,
  feedMetrics = NO_METRICS,
  isModalOpen = false,
  autoFocusScreen = true,
  onFocusChange,
  clearSignal,
  onPrimaryCanvasReady,
}: MultiFeedDashboardProps) {
  // Default primary view is 'intraoral' for dental priority
  const [primaryFeedType, setPrimaryFeedType] = useState<ViewportFeedType>('intraoral');
  const hasScreen = Boolean(screenStream);
  const prevHadScreen = useRef(false);

  useEffect(() => {
    if (hasScreen && !prevHadScreen.current && autoFocusScreen) setPrimaryFeedType('screen');
    if (!hasScreen && prevHadScreen.current) setPrimaryFeedType((p) => (p === 'screen' ? 'intraoral' : p));
    prevHadScreen.current = hasScreen;
  }, [hasScreen, autoFocusScreen]);

  const effectivePrimary: ViewportFeedType = primaryFeedType === 'screen' && !hasScreen ? 'intraoral' : primaryFeedType;

  useEffect(() => {
    onFocusChange?.(effectivePrimary);
  }, [effectivePrimary, onFocusChange]);

  // Stable per-feed callbacks (latest props via ref) so memoized viewports do not re-render on unrelated updates
  const latest = useRef({ onTriggerSnapshot, onTriggerScreenSnapshot });
  latest.current = { onTriggerSnapshot, onTriggerScreenSnapshot };
  const handlers = useMemo(() => {
    const mk = (t: ViewportFeedType) => ({
      swap: () => setPrimaryFeedType(t),
      snap: () => (t === 'screen' ? latest.current.onTriggerScreenSnapshot?.() : latest.current.onTriggerSnapshot(t)),
    });
    return { intraoral: mk('intraoral'), webcam: mk('webcam'), mobile: mk('mobile'), 'senior-cam': mk('senior-cam'), screen: mk('screen') } as const;
  }, []);

  useFootPedalHotkey({
    onTriggerSnapshot: () => {
      if (effectivePrimary === 'screen') onTriggerScreenSnapshot?.();
      else onTriggerSnapshot(effectivePrimary);
    },
    enabled: true,
    isModalOpen,
  });

  const isCriticalTier = networkStats.activeTier === 'critical';

  // Same rule for every secondary feed: explicit prop > OS background > critical-tier bandwidth pause.
  // Intraoral (the clinical feed) is never auto-paused.
  const reasonFor = (type: VideoFeedType, bandwidthPausable: boolean, osBackgroundable = false): FeedPauseReason | null =>
    pausedFeeds[type] ?? (osBackgroundable && isMobileBackgrounded ? 'os-background' : bandwidthPausable && isCriticalTier ? 'bandwidth' : null);

  const feeds: FeedSlot[] = [
    { id: 'intraoral', type: 'intraoral', label: 'USB Intraoral Camera', stream: intraoralStream, pausedReason: reasonFor('intraoral', false) },
    { id: 'webcam', type: 'webcam', label: 'Clinician / Face Webcam', stream: webcamStream, pausedReason: reasonFor('webcam', true) },
    { id: 'mobile', type: 'mobile', label: 'Mobile Companion', stream: mobileStream, pausedReason: reasonFor('mobile', true, true) },
    { id: 'senior-cam', type: 'senior-cam', label: 'Senior Specialist Feed', stream: seniorStream, pausedReason: reasonFor('senior-cam', false) },
  ];
  if (hasScreen) {
    feeds.push({ id: 'screen', type: 'screen', label: screenLabel, stream: screenStream, pausedReason: null });
  }

  const primaryFeed = feeds.find((f) => f.type === effectivePrimary) || feeds[0];
  const carouselFeeds = feeds.filter((f) => f.type !== primaryFeed.type);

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
      clearSignal={clearSignal}
      onCanvasReady={isPrimary ? onPrimaryCanvasReady : undefined}
      isSpeaking={speakingFeeds[feed.type] ?? false}
      isAudioMuted={mutedFeeds[feed.type] ?? false}
      bitrateKbps={feedMetrics[feed.type]?.bitrateKbps ?? null}
      packetLossPercent={feedMetrics[feed.type]?.packetLossPercent ?? null}
      onSnapshot={feed.type === 'screen' && !onTriggerScreenSnapshot ? undefined : handlers[feed.type].snap}
    />
  );

  return (
    <div className="flex-1 flex flex-col lg:flex-row gap-3 p-3 bg-clinical-dark overflow-hidden min-h-0">
      {/* Primary viewport: static DOM slot */}
      <div className="flex-1 flex flex-col min-h-0 bg-slate-950/60 rounded-xl overflow-hidden border border-slate-800 shadow-inner">
        <React.Fragment key="static-primary-viewport">{renderViewport(primaryFeed, true)}</React.Fragment>
      </div>

      {/* Secondary carousel: static DOM slots (index keys keep <video> elements mounted across swaps) */}
      <div className="lg:w-80 xl:w-96 flex flex-row lg:flex-col gap-2.5 overflow-x-auto lg:overflow-y-auto shrink-0 pb-1 lg:pb-0">
        <div className="hidden lg:flex items-center justify-between px-1 text-xs font-semibold text-slate-400 uppercase tracking-wider">
          <span>Secondary Feeds</span>
          <span className="text-cyan-400 font-normal normal-case">Click to focus</span>
        </div>
        {carouselFeeds.map((feed, index) => (
          <div key={`static-carousel-slot-${index}`} className="min-w-[200px] sm:min-w-[240px] lg:min-w-0">
            {renderViewport(feed, false)}
          </div>
        ))}
      </div>
    </div>
  );
}

export const MultiFeedDashboard = React.memo(MultiFeedDashboardImpl);
