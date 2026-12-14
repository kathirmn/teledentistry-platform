'use client';

import React, { useRef, useState, useEffect, useCallback } from 'react';
import { VideoFeedType, ParticipantRole, TelestrationStroke } from '@/lib/webrtc-types';
import { LiveTelestrator } from '../telestration/LiveTelestrator';
import { formatResolution, formatBitrate } from '@/lib/format';
import {
  Maximize2,
  Minimize2,
  FlipHorizontal,
  Eye,
  VideoOff,
  Crosshair,
  AlertCircle,
  MicOff,
  Loader2,
  Camera,
} from 'lucide-react';

/** Feed type plus the locally-extended screen / radiograph slot. */
export type ViewportFeedType = VideoFeedType | 'screen';
export type FeedPauseReason = 'bandwidth' | 'os-background' | 'reconnecting';

type TrackState = 'none' | 'live' | 'disabled' | 'muted' | 'ended';
type FallbackKind = FeedPauseReason | 'off' | 'inactive';

export interface VideoViewportProps {
  stream: MediaStream | null;
  feedType: ViewportFeedType;
  label: string;
  isPrimary?: boolean;
  currentUserRole: ParticipantRole;
  currentUserId: string;
  currentUserName: string;
  onSwapFocus?: () => void;
  onBroadcastStroke: (stroke: TelestrationStroke) => void;
  externalStrokes?: TelestrationStroke[];
  /** Explicit pause reason from the page/dashboard. Takes precedence over detected track state. */
  pausedReason?: FeedPauseReason | null;
  /** Manual override callback when paused for bandwidth. */
  onResumeBandwidthPause?: () => void;
  /** @deprecated use pausedReason='bandwidth' */
  isPausedForBandwidth?: boolean;
  /** @deprecated use pausedReason='os-background' */
  isPausedByOS?: boolean;
  /** Active-speaker cyan glow ring. */
  isSpeaking?: boolean;
  /** Remote participant's mic is muted (shows muted icon). */
  isAudioMuted?: boolean;
  /** Optional live link metrics for the status chip dot. */
  bitrateKbps?: number | null;
  packetLossPercent?: number | null;
  /** Optional: adds a snapshot button to the action bar. */
  onSnapshot?: () => void;
  /** Slot rendered above the video (e.g. a custom annotation layer for the screen feed). */
  overlaySlot?: React.ReactNode;
  /** Disable the built-in live telestrator (always off for 'screen' feeds). */
  enableTelestration?: boolean;
  /** Increment to wipe every live marking on this feed. */
  clearSignal?: number;
  /** Receives the telestration overlay canvas (null on unmount) so the recorder can burn it in. */
  onCanvasReady?: (canvas: HTMLCanvasElement | null) => void;
  /** Controlled laser/telestration toggle (defaults to false for pointer pass-through). */
  isLaserActive?: boolean;
  onToggleLaser?: () => void;
  /** Strictly read-only observer mode: hides Resume, Snapshot, and Telestrate controls. */
  readOnly?: boolean;
}

function readTrackState(stream: MediaStream | null): TrackState {
  const tracks = stream?.getVideoTracks() ?? [];
  if (tracks.length === 0) return 'none';
  const live = tracks.find((t) => t.readyState === 'live');
  if (!live) return 'ended';
  if (live.enabled === false) return 'disabled';
  if (live.muted) return 'muted';
  return 'live';
}

type RvfcVideo = HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number; cancelVideoFrameCallback?: (h: number) => void };

const ACTION_BTN =
  'p-1.5 [@media_(hover:none)]:p-2.5 rounded transition focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400';

const NO_STROKES: TelestrationStroke[] = [];

function VideoViewportImpl({
  stream,
  feedType,
  label,
  isPrimary = false,
  currentUserRole,
  currentUserId,
  currentUserName,
  onSwapFocus,
  onBroadcastStroke,
  externalStrokes = NO_STROKES,
  pausedReason = null,
  onResumeBandwidthPause,
  isPausedForBandwidth = false,
  isPausedByOS = false,
  isSpeaking = false,
  isAudioMuted = false,
  bitrateKbps = null,
  packetLossPercent = null,
  onSnapshot,
  overlaySlot,
  enableTelestration = true,
  clearSignal,
  onCanvasReady,
  isLaserActive,
  onToggleLaser,
  readOnly = false,
}: VideoViewportProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isMirrored, setIsMirrored] = useState(false);
  const [localTelestrate, setLocalTelestrate] = useState(false);
  const isTelestrateActive = isLaserActive ?? localTelestrate;
  const toggleTelestrate = () => {
    if (onToggleLaser) onToggleLaser();
    else setLocalTelestrate((v) => !v);
  };
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isCssFullscreen, setIsCssFullscreen] = useState(false);
  const [trackState, setTrackState] = useState<TrackState>(() => readTrackState(stream));
  const [metrics, setMetrics] = useState<{ width: number; height: number; fps?: number }>({ width: 0, height: 0 });

  const explicitPause: FeedPauseReason | null =
    pausedReason ?? (isPausedByOS ? 'os-background' : isPausedForBandwidth ? 'bandwidth' : null);

  // Track state: events (mute/unmute/ended, add/remove track) + 1 s poll, because `track.enabled` fires no event.
  useEffect(() => {
    const update = () => {
      const next = readTrackState(stream);
      setTrackState((prev) => (prev === next ? prev : next));
    };
    update();
    const cleanups: Array<() => void> = [];
    if (stream) {
      stream.getVideoTracks().forEach((t) => {
        t.addEventListener('mute', update);
        t.addEventListener('unmute', update);
        t.addEventListener('ended', update);
        cleanups.push(() => {
          t.removeEventListener('mute', update);
          t.removeEventListener('unmute', update);
          t.removeEventListener('ended', update);
        });
      });
      stream.addEventListener('addtrack', update);
      stream.addEventListener('removetrack', update);
      cleanups.push(() => {
        stream.removeEventListener('addtrack', update);
        stream.removeEventListener('removetrack', update);
      });
    }
    const id = setInterval(update, 1000);
    return () => {
      clearInterval(id);
      cleanups.forEach((fn) => fn());
    };
  }, [stream]);

  const hasActiveStream = Boolean(stream) && !explicitPause && trackState === 'live';

  const fallback: FallbackKind = explicitPause
    ? explicitPause
    : trackState === 'disabled'
    ? 'off'
    : trackState === 'muted'
    ? 'reconnecting'
    : 'inactive';

  // Persistent <video>: attach the stream whenever there is one and we are not deliberately paused.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (stream && !explicitPause) {
      if (video.srcObject !== stream) video.srcObject = stream;
      video.play().catch((e) => {
        if ((e as Error)?.name !== 'AbortError') console.warn('Autoplay prevented or interrupted', e);
      });
    } else if (video.srcObject) {
      video.srcObject = null;
    }
  }, [stream, explicitPause]);

  // Real resolution + FPS: measured frame cadence (requestVideoFrameCallback) with getSettings() as fallback.
  const sampleSettings = useCallback(
    (measuredFps?: number) => {
      const video = videoRef.current;
      const track = stream?.getVideoTracks()[0];
      if (!video || !track) return;
      const s = track.getSettings?.() ?? {};
      const width = s.width || video.videoWidth || 0;
      const height = s.height || video.videoHeight || 0;
      const settingsFps = typeof s.frameRate === 'number' && Number.isFinite(s.frameRate) && s.frameRate > 0 ? s.frameRate : undefined;
      const raw = measuredFps ?? settingsFps;
      const fps = raw !== undefined && Number.isFinite(raw) && raw > 0 ? Math.round(raw) : undefined;
      setMetrics((prev) => (prev.width === width && prev.height === height && prev.fps === fps ? prev : { width, height, fps }));
    },
    [stream]
  );

  useEffect(() => {
    const video = videoRef.current as RvfcVideo | null;
    if (!video || !stream || !hasActiveStream) {
      setMetrics((prev) => (prev.width === 0 && prev.height === 0 && prev.fps === undefined ? prev : { width: 0, height: 0 }));
      return;
    }
    let frames = 0;
    let windowStart = performance.now();
    let handle: number | undefined;
    const canMeasure = typeof video.requestVideoFrameCallback === 'function';
    const onFrame = () => {
      frames++;
      handle = video.requestVideoFrameCallback!(onFrame);
    };
    if (canMeasure) handle = video.requestVideoFrameCallback!(onFrame);
    sampleSettings();
    const id = setInterval(() => {
      const now = performance.now();
      const dt = (now - windowStart) / 1000;
      const measured = canMeasure && frames > 0 && dt > 0 ? frames / dt : undefined;
      frames = 0;
      windowStart = now;
      sampleSettings(measured);
    }, 2000);
    return () => {
      clearInterval(id);
      if (canMeasure && handle !== undefined) video.cancelVideoFrameCallback?.(handle);
    };
  }, [stream, hasActiveStream, sampleSettings]);

  const toggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (isCssFullscreen) {
      setIsCssFullscreen(false);
      setIsFullscreen(false);
      return;
    }
    if (typeof el.requestFullscreen === 'function') {
      if (!document.fullscreenElement) {
        el.requestFullscreen()
          .then(() => setIsFullscreen(true))
          .catch(() => {
            setIsCssFullscreen(true);
            setIsFullscreen(true);
          });
      } else {
        document.exitFullscreen().then(() => setIsFullscreen(false)).catch(console.warn);
      }
    } else {
      // iPhone Safari: no Element.requestFullscreen() on arbitrary divs -> CSS fullscreen
      setIsCssFullscreen(true);
      setIsFullscreen(true);
    }
  };

  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement) setIsFullscreen((f) => (isCssFullscreen ? f : false));
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [isCssFullscreen]);

  useEffect(() => {
    if (!isCssFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsCssFullscreen(false);
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isCssFullscreen]);

  // ---- Status chip ----
  const chipState: { text: string; dot: string } = hasActiveStream
    ? { text: 'LIVE', dot: 'bg-emerald-400 motion-safe:animate-pulse' }
    : fallback === 'bandwidth'
    ? { text: 'Protected pause', dot: 'bg-slate-400' }
    : fallback === 'os-background'
    ? { text: 'Paused · phone', dot: 'bg-amber-400' }
    : fallback === 'reconnecting'
    ? { text: 'Reconnecting', dot: 'bg-amber-400 motion-safe:animate-pulse' }
    : fallback === 'off'
    ? { text: 'Camera off', dot: 'bg-slate-500' }
    : { text: 'Inactive', dot: 'bg-rose-500' };

  const resText = hasActiveStream ? formatResolution(metrics.width, metrics.height, metrics.fps) : '';
  const bitrateText = hasActiveStream ? formatBitrate(bitrateKbps) : '';
  const hasLinkMetrics = hasActiveStream && (bitrateText !== '' || (packetLossPercent !== null && Number.isFinite(packetLossPercent)));
  const lossDot =
    packetLossPercent === null || !Number.isFinite(packetLossPercent)
      ? 'bg-slate-500'
      : packetLossPercent > 5
      ? 'bg-rose-500'
      : packetLossPercent > 2
      ? 'bg-amber-400'
      : 'bg-emerald-400';

  const showTelestrator = hasActiveStream && enableTelestration && feedType !== 'screen';

  return (
    <div
      ref={containerRef}
      data-feed={feedType}
      className={`relative group bg-sunken border rounded-xl overflow-hidden flex items-center justify-center transition-all duration-200 select-none ${
        isCssFullscreen
          ? 'fixed inset-0 z-[9999] w-screen h-screen bg-black rounded-none border-none'
          : isSpeaking && !isAudioMuted
          ? 'w-full h-full border-accent ring-2 ring-accent/70 shadow-[0_0_0_3px_rgba(20,184,166,0.22)]'
          : isPrimary
          ? 'w-full h-full border-line ring-1 ring-inset ring-white/10'
          : 'w-full aspect-video border-line ring-1 ring-inset ring-white/10 hover:border-accent/70 cursor-pointer'
      }`}
      onClick={!isPrimary && onSwapFocus ? onSwapFocus : undefined}
    >
      {/* Persistent <video>: never unmounted, only hidden, so there is no black flash on swap/resume. */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        aria-label={`${label} video`}
        className={`w-full h-full object-contain transition-transform duration-150 ${isMirrored ? 'scale-x-[-1]' : ''} ${
          hasActiveStream ? 'block' : 'hidden'
        }`}
      />

      {/* Fallback state: never a frozen frame */}
      {!hasActiveStream && (
        <div className="flex flex-col items-center justify-center p-6 text-slate-400 text-center animate-fadeIn" role="status">
          {fallback === 'os-background' ? (
            <>
              <AlertCircle className="w-10 h-10 mb-2 text-amber-400 motion-safe:animate-pulse" aria-hidden="true" />
              <p className="text-sm font-bold uppercase tracking-wider text-amber-300">Paused (phone backgrounded)</p>
              <p className="text-xs text-slate-400 mt-0.5">The phone switched apps or locked. Video resumes when it returns.</p>
            </>
          ) : fallback === 'bandwidth' ? (
            <div className="flex flex-col items-center gap-2 max-w-[260px]">
              <p className="text-xs font-semibold text-fg">Paused to protect intraoral &amp; audio</p>
              <p className="text-[11px] text-fg-muted leading-snug">Automatically resumes when link headroom returns.</p>
              {!readOnly && onResumeBandwidthPause && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onResumeBandwidthPause();
                  }}
                  className="mt-1 px-3 py-1.5 rounded-lg bg-elevated hover:bg-surface border border-line text-xs font-semibold text-fg transition cursor-pointer"
                >
                  Resume
                </button>
              )}
            </div>
          ) : fallback === 'reconnecting' ? (
            <>
              <Loader2 className="w-10 h-10 mb-2 text-amber-400 motion-safe:animate-spin" aria-hidden="true" />
              <p className="text-sm font-bold uppercase tracking-wider text-amber-300">Reconnecting</p>
              <p className="text-xs text-slate-400 mt-0.5">Waiting for video frames from {label}.</p>
            </>
          ) : fallback === 'off' ? (
            <>
              <VideoOff className="w-10 h-10 mb-2 text-slate-500" aria-hidden="true" />
              <p className="text-sm font-semibold uppercase tracking-wider text-slate-300">{label} camera off</p>
            </>
          ) : (
            <>
              <VideoOff className="w-10 h-10 mb-2 opacity-40 text-slate-500" aria-hidden="true" />
              <p className="text-sm font-semibold uppercase tracking-wider text-slate-400">{label} inactive</p>
              <p className="text-xs text-slate-500 mt-0.5">Camera disconnected or awaiting device stream</p>
            </>
          )}
        </div>
      )}

      {showTelestrator && (
        <LiveTelestrator
          feedType={feedType as VideoFeedType}
          videoRef={videoRef}
          containerRef={containerRef}
          isMirrored={isMirrored}
          canDraw={isTelestrateActive}
          currentUserRole={currentUserRole}
          currentUserId={currentUserId}
          currentUserName={currentUserName}
          onBroadcastStroke={onBroadcastStroke}
          externalStrokes={externalStrokes}
          clearSignal={clearSignal}
          onCanvasReady={onCanvasReady}
        />
      )}

      {overlaySlot}

      {/* Always-visible status chip (white-on-dark-glass via media tokens) */}
      <div className="absolute top-2 left-2 z-30 max-w-[calc(100%-1rem)] flex items-center gap-1.5 bg-media-scrim/80 backdrop-blur-md px-2.5 py-1 rounded-md border border-media-border/20 text-xs text-media-fg">
        <span className={`w-2 h-2 rounded-full shrink-0 ${chipState.dot}`} aria-hidden="true" />
        <span className="font-semibold tracking-wide truncate">{label}</span>
        {isPrimary && (
          <>
            <span className={`shrink-0 font-bold ${hasActiveStream ? 'text-emerald-300' : 'text-amber-300'}`}>{chipState.text}</span>
            {resText && <span className="shrink-0 text-teal-300 font-mono font-bold clinical-nums">{resText}</span>}
            {bitrateText && <span className="hidden sm:inline shrink-0 text-media-fg-muted font-mono clinical-nums">{bitrateText}</span>}
          </>
        )}
        {hasLinkMetrics && (
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${lossDot}`}
            title={
              packetLossPercent !== null && Number.isFinite(packetLossPercent)
                ? `Packet loss ${packetLossPercent.toFixed(1)}%`
                : 'Link quality'
            }
            role="img"
            aria-label={
              packetLossPercent !== null && Number.isFinite(packetLossPercent)
                ? `Packet loss ${packetLossPercent.toFixed(1)} percent`
                : 'Link quality unknown'
            }
          />
        )}
      </div>

      {/* Remote muted icon */}
      {isAudioMuted && (
        <div
          className="absolute bottom-2 left-2 z-30 flex items-center gap-1 bg-rose-950/90 border border-rose-800 text-rose-200 px-2 py-1 rounded-md text-xs font-semibold"
          role="img"
          aria-label={`${label} microphone is muted`}
        >
          <MicOff className="w-3.5 h-3.5" aria-hidden="true" /> Muted
        </div>
      )}

      {/* Action bar: hover/focus on desktop, persistent + larger targets on touch */}
      {(hasActiveStream || (!isPrimary && onSwapFocus)) && (
        <div
          className="absolute bottom-2 right-2 z-30 flex items-center gap-1 bg-media-scrim/80 backdrop-blur-md p-1 rounded-md border border-media-border/20 text-media-fg opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media_(hover:none)]:opacity-100 transition-opacity"
          role="toolbar"
          aria-label={`${label} controls`}
          onClick={(e) => e.stopPropagation()}
        >
          {hasActiveStream && (
            <>
              <div className="relative group/btn">
                <button
                  type="button"
                  aria-label="Toggle horizontal mirror"
                  aria-pressed={isMirrored}
                  onClick={() => setIsMirrored((m) => !m)}
                  className={`${ACTION_BTN} ${isMirrored ? 'bg-accent/30 text-media-fg' : 'text-media-fg-muted hover:text-media-fg'}`}
                >
                  <FlipHorizontal className="w-4 h-4" />
                </button>
                <span role="tooltip" className="pointer-events-none opacity-0 group-hover/btn:opacity-100 transition-opacity duration-150 absolute bottom-full mb-1.5 right-0 whitespace-nowrap rounded-md bg-media-scrim/95 border border-media-border/20 px-2 py-1 text-[11px] font-medium text-media-fg shadow-lg">
                  Mirror
                </span>
              </div>
              {!readOnly && showTelestrator && (
                <div className="relative group/btn">
                  <button
                    type="button"
                    aria-label={isTelestrateActive ? 'Telestration on - click to turn off' : 'Telestration off - click to turn on'}
                    aria-pressed={isTelestrateActive}
                    onClick={toggleTelestrate}
                    className={`${ACTION_BTN} ${isTelestrateActive ? 'bg-accent/30 text-media-fg' : 'text-media-fg-muted hover:text-media-fg'}`}
                  >
                    <Crosshair className="w-4 h-4" />
                  </button>
                  <span role="tooltip" className="pointer-events-none opacity-0 group-hover/btn:opacity-100 transition-opacity duration-150 absolute bottom-full mb-1.5 right-0 whitespace-nowrap rounded-md bg-media-scrim/95 border border-media-border/20 px-2 py-1 text-[11px] font-medium text-media-fg shadow-lg">
                    {isTelestrateActive ? 'Telestrate: On' : 'Telestrate'}
                  </span>
                </div>
              )}
              {!readOnly && onSnapshot && (
                <div className="relative group/btn">
                  <button
                    type="button"
                    aria-label={`Capture snapshot of ${label}`}
                    onClick={onSnapshot}
                    className={`${ACTION_BTN} text-media-fg-muted hover:text-media-fg`}
                  >
                    <Camera className="w-4 h-4" />
                  </button>
                  <span role="tooltip" className="pointer-events-none opacity-0 group-hover/btn:opacity-100 transition-opacity duration-150 absolute bottom-full mb-1.5 right-0 whitespace-nowrap rounded-md bg-media-scrim/95 border border-media-border/20 px-2 py-1 text-[11px] font-medium text-media-fg shadow-lg">
                    Freeze frame
                  </span>
                </div>
              )}
            </>
          )}
          {!isPrimary && onSwapFocus && (
            <div className="relative group/btn">
              <button
                type="button"
                aria-label={`Make ${label} the primary view`}
                onClick={onSwapFocus}
                className={`${ACTION_BTN} text-media-fg-muted hover:text-media-fg`}
              >
                <Eye className="w-4 h-4" />
              </button>
              <span role="tooltip" className="pointer-events-none opacity-0 group-hover/btn:opacity-100 transition-opacity duration-150 absolute bottom-full mb-1.5 right-0 whitespace-nowrap rounded-md bg-media-scrim/95 border border-media-border/20 px-2 py-1 text-[11px] font-medium text-media-fg shadow-lg">
                Make primary
              </span>
            </div>
          )}
          {hasActiveStream && (
            <div className="relative group/btn">
              <button
                type="button"
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                onClick={toggleFullscreen}
                className={`${ACTION_BTN} text-media-fg-muted hover:text-media-fg`}
              >
                {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>
              <span role="tooltip" className="pointer-events-none opacity-0 group-hover/btn:opacity-100 transition-opacity duration-150 absolute bottom-full mb-1.5 right-0 whitespace-nowrap rounded-md bg-media-scrim/95 border border-media-border/20 px-2 py-1 text-[11px] font-medium text-media-fg shadow-lg">
                {isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Memoized: re-renders only when its own feed's props change (callbacks from the dashboard are stable). */
export const VideoViewport = React.memo(VideoViewportImpl);
