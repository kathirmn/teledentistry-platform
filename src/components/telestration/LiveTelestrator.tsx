'use client';

import React, { useRef, useEffect, useCallback } from 'react';
import {
  NormalizedPoint,
  TelestrationStroke,
  VideoFeedType,
  ParticipantRole,
} from '@/lib/webrtc-types';
import { normalizeCoordinates, denormalizeCoordinates } from '@/lib/coordinate-utils';
import { ROLE_COLORS } from '@/lib/annotation-render';

interface LiveTelestratorProps {
  feedType: VideoFeedType;
  videoRef: React.RefObject<HTMLVideoElement>;
  containerRef: React.RefObject<HTMLDivElement>;
  isMirrored?: boolean;
  canDraw?: boolean;
  currentUserRole: ParticipantRole;
  currentUserId: string;
  currentUserName: string;
  onBroadcastStroke: (stroke: TelestrationStroke) => void;
  externalStrokes?: TelestrationStroke[];
  /** Increment (or change) to wipe every live marking on this feed ("Clear all live markings"). */
  clearSignal?: number;
  /** Receives the overlay canvas (and null on unmount) so the recorder can composite it. */
  onCanvasReady?: (canvas: HTMLCanvasElement | null) => void;
  /** Alternative to onCanvasReady: a ref that is kept in sync with the overlay canvas. */
  canvasRef?: React.MutableRefObject<HTMLCanvasElement | null>;
}

interface LiveStroke {
  id: string;
  points: NormalizedPoint[];
  color: string;
  width: number;
  createdAt: number;
  authorName: string;
  authorRole: ParticipantRole;
  /** true while the local user is still drawing it (no fading) */
  active?: boolean;
}

/** Server validation caps a stroke at 5000 points (server/validation.js). */
const MAX_STROKE_POINTS = 5000;
/** Normalized distance below which a new sample adds nothing visible (keeps payloads small). */
const MIN_POINT_DELTA = 0.0004;
const FADE_DURATION = 1200;
const MAX_LIVE_STROKES = 200;
const roleColor = (role: ParticipantRole) => ROLE_COLORS[role] ?? '#06b6d4';

export function LiveTelestrator({
  feedType,
  videoRef,
  containerRef,
  isMirrored = false,
  canDraw = true,
  currentUserRole,
  currentUserId,
  currentUserName,
  onBroadcastStroke,
  externalStrokes,
  clearSignal,
  onCanvasReady,
  canvasRef: externalCanvasRef,
}: LiveTelestratorProps) {
  const canvasEl = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);
  const currentPointsRef = useRef<NormalizedPoint[]>([]);
  const strokesRef = useRef<LiveStroke[]>([]);
  const processedIdsRef = useRef<Set<string>>(new Set());
  const dirtyRef = useRef(false);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const dprRef = useRef(1);

  // Latest props for the rAF loop / handlers (avoids stale closures and loop restarts)
  const live = useRef({ isMirrored, currentUserRole, currentUserId, currentUserName, onBroadcastStroke, feedType, canDraw });
  live.current = { isMirrored, currentUserRole, currentUserId, currentUserName, onBroadcastStroke, feedType, canDraw };

  const setCanvas = useCallback(
    (el: HTMLCanvasElement | null) => {
      canvasEl.current = el;
      if (externalCanvasRef) externalCanvasRef.current = el;
      onCanvasReady?.(el);
    },
    [externalCanvasRef, onCanvasReady],
  );

  const resizeCanvas = useCallback(() => {
    const canvas = canvasEl.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const rect = container.getBoundingClientRect();
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h || dprRef.current !== dpr) {
      canvas.width = w; // resizing resets the context state
      canvas.height = h;
      dprRef.current = dpr;
      dirtyRef.current = true;
    }
  }, [containerRef]);

  useEffect(() => {
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && containerRef.current) {
      ro = new ResizeObserver(resizeCanvas);
      ro.observe(containerRef.current);
    }
    return () => {
      window.removeEventListener('resize', resizeCanvas);
      ro?.disconnect();
    };
  }, [resizeCanvas, containerRef]);

  // Ingest EVERY new external stroke (not just the last one)
  useEffect(() => {
    const list = externalStrokes ?? [];
    const processed = processedIdsRef.current;
    const now = Date.now();
    const present = new Set<string>();
    for (const s of list) {
      present.add(s.id);
      if (processed.has(s.id)) continue;
      processed.add(s.id);
      if (s.feedType !== live.current.feedType || !s.points || s.points.length < 2) continue;
      if (s.authorId && s.authorId === live.current.currentUserId) continue; // own strokes are already drawn locally
      strokesRef.current.push({
        id: s.id,
        points: s.points,
        color: s.color,
        width: s.width || 4,
        createdAt: now,
        authorName: s.authorName,
        authorRole: s.authorRole,
      });
    }
    // Forget ids that left the list so the Set cannot grow forever
    if (processed.size > present.size) {
      processed.forEach((id) => {
        if (!present.has(id)) processed.delete(id);
      });
    }
    if (strokesRef.current.length > MAX_LIVE_STROKES) {
      strokesRef.current = strokesRef.current.slice(-MAX_LIVE_STROKES);
    }
    dirtyRef.current = true;
  }, [externalStrokes]);

  // Clear all live markings
  useEffect(() => {
    if (clearSignal === undefined) return;
    strokesRef.current = [];
    currentPointsRef.current = [];
    dirtyRef.current = true;
  }, [clearSignal]);

  // Render loop (mutates refs only; no React state in the hot path)
  useEffect(() => {
    let animId = 0;
    let wasDrawing = false;

    const render = () => {
      animId = requestAnimationFrame(render);
      const canvas = canvasEl.current;
      const video = videoRef.current;
      if (!canvas) return;

      const now = Date.now();
      const strokes = strokesRef.current;
      // prune faded
      if (strokes.length > 0) {
        const kept = strokes.filter((s) => s.active || now - s.createdAt < FADE_DURATION);
        if (kept.length !== strokes.length) {
          strokesRef.current = kept;
          dirtyRef.current = true;
        }
      }
      const hasLive = strokesRef.current.length > 0;
      if (!hasLive && !dirtyRef.current && !wasDrawing) return;

      // desynchronized: lower-latency presentation where supported (must be requested on the first getContext call)
      const ctx = ctxRef.current ?? (ctxRef.current = canvas.getContext('2d', { desynchronized: true } as CanvasRenderingContext2DSettings));
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const dpr = dprRef.current;
      ctx.scale(dpr, dpr);
      const cssW = canvas.width / dpr;
      const cssH = canvas.height / dpr;
      dirtyRef.current = false;
      wasDrawing = hasLive;
      if (!hasLive) return;

      const vw = video?.videoWidth || cssW;
      const vh = video?.videoHeight || cssH;
      const mirrored = live.current.isMirrored;

      for (const stroke of strokesRef.current) {
        if (stroke.points.length < 2) continue;
        const age = now - stroke.createdAt;
        const opacity = stroke.active ? 1 : Math.max(0, 1 - age / FADE_DURATION);
        ctx.save();
        ctx.beginPath();
        ctx.strokeStyle = stroke.color;
        ctx.lineWidth = stroke.width || 3.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalAlpha = opacity;
        ctx.shadowColor = stroke.color;
        ctx.shadowBlur = 8;

        let last = { x: 0, y: 0 };
        const pts = stroke.points.map((pt) => denormalizeCoordinates(pt, cssW, cssH, vw, vh, mirrored));
        last = pts[pts.length - 1];
        const baseW = stroke.width || 3.5;
        for (let i = 1; i < pts.length; i++) {
          const t = i / (pts.length - 1);
          ctx.beginPath();
          ctx.moveTo(pts[i - 1].x, pts[i - 1].y);
          ctx.lineTo(pts[i].x, pts[i].y);
          ctx.globalAlpha = opacity * (0.15 + 0.85 * t);
          ctx.lineWidth = Math.max(1.2, baseW * (0.35 + 0.65 * t));
          ctx.stroke();
        }
        // Crisp pinpoint laser tip
        ctx.beginPath();
        ctx.arc(last.x, last.y, Math.max(2.5, baseW * 0.85), 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.globalAlpha = opacity;
        ctx.fill();
        ctx.restore();

        // Author name pill at the stroke head
        if (stroke.authorName && opacity > 0.05) {
          const color = roleColor(stroke.authorRole);
          ctx.save();
          ctx.globalAlpha = Math.min(1, opacity * 1.2);
          ctx.font = '600 12px sans-serif';
          const label = stroke.authorName.length > 22 ? `${stroke.authorName.slice(0, 21)}…` : stroke.authorName;
          const w = ctx.measureText(label).width + 14;
          const h = 18;
          const x = Math.min(Math.max(2, last.x + 8), Math.max(2, cssW - w - 2));
          const y = Math.min(Math.max(2, last.y - h - 8), Math.max(2, cssH - h - 2));
          ctx.fillStyle = 'rgba(15,23,42,0.9)';
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.rect(x, y, w, h);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = color;
          ctx.textBaseline = 'middle';
          ctx.fillText(label, x + 7, y + h / 2 + 0.5);
          ctx.restore();
        }
      }
    };

    animId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(animId);
  }, [videoRef]);

  const localStrokeId = useRef<string | null>(null);

  const toNormalized = (e: { clientX: number; clientY: number }): NormalizedPoint | null => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container || !video) return null;
    return normalizeCoordinates(
      e.clientX,
      e.clientY,
      container.getBoundingClientRect(),
      video.videoWidth,
      video.videoHeight,
      live.current.isMirrored,
    );
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (!live.current.canDraw) return;
    const pt = toNormalized(e);
    if (!pt) return;
    isDrawingRef.current = true;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    const pts: NormalizedPoint[] = [pt];
    currentPointsRef.current = pts;
    localStrokeId.current = `stroke-${live.current.currentUserId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    strokesRef.current.push({
      id: localStrokeId.current,
      points: pts,
      color: roleColor(live.current.currentUserRole),
      width: 4,
      createdAt: Date.now(),
      authorName: live.current.currentUserName,
      authorRole: live.current.currentUserRole,
      active: true,
    });
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!isDrawingRef.current) return;
    // getCoalescedEvents() gives every sample the browser merged into this event: smooth curves on fast strokes
    const native = e.nativeEvent as PointerEvent;
    const samples = typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : [];
    const pts = currentPointsRef.current;
    const list = samples.length > 0 ? samples : [native];
    let added = false;
    for (const ev of list) {
      if (pts.length >= MAX_STROKE_POINTS) break;
      const pt = toNormalized(ev);
      if (!pt) continue;
      const prev = pts[pts.length - 1];
      if (prev && Math.abs(pt.x - prev.x) < MIN_POINT_DELTA && Math.abs(pt.y - prev.y) < MIN_POINT_DELTA) continue;
      pts.push(pt);
      added = true;
    }
    if (added) dirtyRef.current = true; // the rAF loop redraws once per frame; the stroke shares the points array
  };

  const handlePointerUp = () => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    const id = localStrokeId.current;
    const pts = currentPointsRef.current;
    const mine = strokesRef.current.find((s) => s.id === id);
    if (mine) {
      mine.active = false;
      mine.createdAt = Date.now(); // start fading now
    }
    if (pts.length > 1 && id) {
      const l = live.current;
      l.onBroadcastStroke({
        id,
        tool: 'laser',
        color: roleColor(l.currentUserRole),
        width: 4,
        points: [...pts],
        feedType: l.feedType,
        authorId: l.currentUserId,
        authorName: l.currentUserName,
        authorRole: l.currentUserRole,
        timestamp: Date.now(),
        isTransient: true,
      });
      // the echoed copy from the server must not be drawn twice
      processedIdsRef.current.add(id);
    }
    currentPointsRef.current = [];
    localStrokeId.current = null;
  };

  return (
    <canvas
      ref={setCanvas}
      style={{ touchAction: 'none' }}
      aria-hidden="true"
      className={`absolute inset-0 w-full h-full z-20 touch-none ${canDraw ? 'pointer-events-auto cursor-crosshair' : 'pointer-events-none'}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    />
  );
}
