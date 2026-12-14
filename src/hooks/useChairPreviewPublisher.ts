'use client';

import { useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import type { VideoFeedType } from '@/lib/webrtc-types';
import {
  FLOOR_GRID_DC_BUFFERED_LIMIT,
  FLOOR_GRID_MAX_LAN_VIEWERS,
  LAN_GRID_RTC_CONFIG,
  chairStaggerMs,
  encodeFloorFrame,
} from '@/lib/webrtc/floor-grid-codec';

export type TileCameraChoice = 'auto' | 'intraoral' | 'webcam' | 'mobile';

interface GridViewerCtx {
  targetId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  iceQueue: RTCIceCandidateInit[];
  visible: boolean;
  targetFps: number;
  camera: TileCameraChoice;
  lastSentAt: number;
  closed: boolean;
}

export interface UseChairPreviewPublisherProps {
  enabled: boolean;
  roomId: string;
  socket: Socket | null;
  intraoralStream: MediaStream | null;
  webcamStream: MediaStream | null;
  mobileStream: MediaStream | null;
}

function resolveStream(
  choice: TileCameraChoice,
  streams: { intraoral: MediaStream | null; webcam: MediaStream | null; mobile: MediaStream | null }
): { stream: MediaStream | null; feedType: VideoFeedType } {
  const hasLive = (s: MediaStream | null) => Boolean(s && s.getVideoTracks().some((t) => t.readyState === 'live'));
  if (choice === 'intraoral' && hasLive(streams.intraoral)) return { stream: streams.intraoral, feedType: 'intraoral' };
  if (choice === 'mobile' && hasLive(streams.mobile)) return { stream: streams.mobile, feedType: 'mobile' };
  if (choice === 'webcam' && hasLive(streams.webcam)) return { stream: streams.webcam, feedType: 'webcam' };
  if (hasLive(streams.intraoral)) return { stream: streams.intraoral, feedType: 'intraoral' };
  if (hasLive(streams.mobile)) return { stream: streams.mobile, feedType: 'mobile' };
  if (hasLive(streams.webcam)) return { stream: streams.webcam, feedType: 'webcam' };
  return { stream: null, feedType: 'intraoral' };
}

/**
 * Publishes lightweight 480x270 binary WebP/JPEG frames over direct zero-TURN LAN DataChannels
 * to up to 3 Senior Staff grid viewers, with staggered pacing and 64KB backpressure protection.
 */
export function useChairPreviewPublisher({
  enabled,
  roomId,
  socket,
  intraoralStream,
  webcamStream,
  mobileStream,
}: UseChairPreviewPublisherProps) {
  const [cloudCamera, setCloudCamera] = useState<TileCameraChoice>('auto');
  const viewersRef = useRef<Map<string, GridViewerCtx>>(new Map());
  const streamsRef = useRef({ intraoral: intraoralStream, webcam: webcamStream, mobile: mobileStream });
  streamsRef.current = { intraoral: intraoralStream, webcam: webcamStream, mobile: mobileStream };
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const capturingRef = useRef(false);

  useEffect(() => {
    if (!enabled || !socket) return;

    const closeViewer = (targetId: string) => {
      const ctx = viewersRef.current.get(targetId);
      if (!ctx) return;
      ctx.closed = true;
      try {
        ctx.dc?.close();
      } catch {
        /* ignore */
      }
      try {
        ctx.pc.close();
      } catch {
        /* ignore */
      }
      viewersRef.current.delete(targetId);
    };

    const getOrCreateViewer = (targetId: string): GridViewerCtx | null => {
      const existing = viewersRef.current.get(targetId);
      if (existing) return existing;
      if (viewersRef.current.size >= FLOOR_GRID_MAX_LAN_VIEWERS) return null;

      const pc = new RTCPeerConnection(LAN_GRID_RTC_CONFIG);
      const ctx: GridViewerCtx = {
        targetId,
        pc,
        dc: null,
        iceQueue: [],
        visible: true,
        targetFps: 1.5,
        camera: 'auto',
        lastSentAt: 0,
        closed: false,
      };
      viewersRef.current.set(targetId, ctx);

      pc.onicecandidate = (e) => {
        if (ctx.closed || !e.candidate) return;
        socket.emit('floor-grid-signal', {
          roomId,
          targetId,
          signal: e.candidate.toJSON(),
        });
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          closeViewer(targetId);
        }
      };

      pc.ondatachannel = (ev) => {
        const dc = ev.channel;
        dc.binaryType = 'arraybuffer';
        ctx.dc = dc;
        dc.onmessage = (msgEv) => {
          if (typeof msgEv.data !== 'string') return;
          try {
            const cmd = JSON.parse(msgEv.data) as { visible?: boolean; targetFps?: number; camera?: TileCameraChoice };
            if (typeof cmd.visible === 'boolean') ctx.visible = cmd.visible;
            if (typeof cmd.targetFps === 'number' && cmd.targetFps >= 0.5 && cmd.targetFps <= 5) {
              ctx.targetFps = cmd.targetFps;
            }
            if (cmd.camera) ctx.camera = cmd.camera;
          } catch {
            /* ignore malformed control msg */
          }
        };
        dc.onclose = () => closeViewer(targetId);
      };

      return ctx;
    };

    const onSignal = async (d: { roomId: string; senderId: string; signal: RTCSessionDescriptionInit | RTCIceCandidateInit }) => {
      if (!d || d.roomId !== roomId || !d.senderId) return;
      const ctx = getOrCreateViewer(d.senderId);
      if (!ctx || ctx.closed) return;

      const sig = d.signal as RTCSessionDescriptionInit & RTCIceCandidateInit;
      try {
        if (sig.type === 'offer') {
          await ctx.pc.setRemoteDescription(new RTCSessionDescription(sig));
          while (ctx.iceQueue.length > 0) {
            const cand = ctx.iceQueue.shift();
            if (cand) await ctx.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => undefined);
          }
          const answer = await ctx.pc.createAnswer();
          await ctx.pc.setLocalDescription(answer);
          socket.emit('floor-grid-signal', {
            roomId,
            targetId: d.senderId,
            signal: { type: answer.type, sdp: answer.sdp },
          });
        } else if (sig.candidate !== undefined) {
          if (ctx.pc.remoteDescription) {
            await ctx.pc.addIceCandidate(new RTCIceCandidate(sig)).catch(() => undefined);
          } else {
            ctx.iceQueue.push(sig);
          }
        }
      } catch {
        closeViewer(d.senderId);
      }
    };

    const onTeardown = (d: { roomId: string; targetId?: string }) => {
      if (d?.roomId !== roomId) return;
      if (d.targetId) closeViewer(d.targetId);
    };

    const onCameraRequest = (d: { camera: TileCameraChoice; targetId?: string }) => {
      if (!d?.camera) return;
      if (d.targetId && viewersRef.current.has(d.targetId)) {
        const ctx = viewersRef.current.get(d.targetId);
        if (ctx) ctx.camera = d.camera;
      } else {
        setCloudCamera(d.camera);
      }
    };

    socket.on('floor-grid-signal', onSignal);
    socket.on('floor-grid-teardown', onTeardown);
    socket.on('floor-camera-request', onCameraRequest);

    // Staggered capture loop
    let loopTimer: ReturnType<typeof setInterval> | null = null;
    const staggerTimer = setTimeout(() => {
      loopTimer = setInterval(async () => {
        if (capturingRef.current) return;
        const activeViewers = Array.from(viewersRef.current.values()).filter(
          (v) => !v.closed && v.visible && v.dc && v.dc.readyState === 'open' && v.dc.bufferedAmount <= FLOOR_GRID_DC_BUFFERED_LIMIT
        );
        if (activeViewers.length === 0) return;

        const now = Date.now();
        const dueViewers = activeViewers.filter((v) => now - v.lastSentAt >= Math.round(1000 / v.targetFps));
        if (dueViewers.length === 0) return;

        capturingRef.current = true;
        try {
          if (!videoElRef.current) {
            const v = document.createElement('video');
            v.muted = true;
            v.playsInline = true;
            videoElRef.current = v;
          }
          if (!canvasRef.current) {
            const c = document.createElement('canvas');
            c.width = 480;
            c.height = 270;
            canvasRef.current = c;
          }
          const video = videoElRef.current;
          const canvas = canvasRef.current;
          const ctx2d = canvas.getContext('2d');
          if (!ctx2d) return;

          // Group due viewers by resolved feedType so we only encode once per camera choice
          const byFeed = new Map<VideoFeedType, { stream: MediaStream; viewers: GridViewerCtx[] }>();
          for (const vw of dueViewers) {
            const resolved = resolveStream(vw.camera, streamsRef.current);
            if (!resolved.stream) continue;
            const entry = byFeed.get(resolved.feedType);
            if (entry) entry.viewers.push(vw);
            else byFeed.set(resolved.feedType, { stream: resolved.stream, viewers: [vw] });
          }

          for (const [feedType, group] of byFeed.entries()) {
            if (video.srcObject !== group.stream) {
              video.srcObject = group.stream;
              await video.play().catch(() => undefined);
            }
            if (video.readyState < 2 || video.videoWidth === 0) continue;
            ctx2d.drawImage(video, 0, 0, canvas.width, canvas.height);

            const blob = await new Promise<Blob | null>((resolve) =>
              canvas.toBlob((b) => resolve(b), 'image/webp', 0.68)
            );
            if (!blob) continue;
            const rawBytes = new Uint8Array(await blob.arrayBuffer());
            const framed = encodeFloorFrame(feedType, canvas.width, canvas.height, Date.now(), rawBytes);
            for (const vw of group.viewers) {
              if (!vw.closed && vw.dc && vw.dc.readyState === 'open' && vw.dc.bufferedAmount <= FLOOR_GRID_DC_BUFFERED_LIMIT) {
                vw.dc.send(framed);
                vw.lastSentAt = Date.now();
              }
            }
          }
        } finally {
          capturingRef.current = false;
        }
      }, 200);
    }, chairStaggerMs(roomId));

    const currentViewers = viewersRef.current;
    return () => {
      clearTimeout(staggerTimer);
      if (loopTimer) clearInterval(loopTimer);
      socket.off('floor-grid-signal', onSignal);
      socket.off('floor-grid-teardown', onTeardown);
      socket.off('floor-camera-request', onCameraRequest);
      for (const id of Array.from(currentViewers.keys())) {
        closeViewer(id);
      }
      if (videoElRef.current) {
        videoElRef.current.srcObject = null;
        videoElRef.current = null;
      }
      canvasRef.current = null;
    };
  }, [enabled, roomId, socket]);

  return { cloudCamera };
}
