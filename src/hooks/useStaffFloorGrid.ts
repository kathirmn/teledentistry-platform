'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { FloorPolicies, OnlineStaffInfo, StaffChairSummary } from '@/lib/protocol';
import type { VideoFeedType } from '@/lib/webrtc-types';
import {
  FLOOR_GRID_LAN_TIMEOUT_MS,
  LAN_GRID_RTC_CONFIG,
  adaptiveGridFps,
  decodeFloorFrame,
} from '@/lib/webrtc/floor-grid-codec';
import type { TileCameraChoice } from './useChairPreviewPublisher';

export interface TilePreviewState {
  url: string;
  feedType: VideoFeedType;
  capturedAt: number;
  transport: 'lan' | 'cloud';
  isObjectUrl: boolean;
}

interface LanPeerCtx {
  roomId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel;
  watchdog: ReturnType<typeof setTimeout>;
  closed: boolean;
}

export interface UseStaffFloorGridOptions {
  enabled: boolean;
  onUnauthorized?: () => void;
  onProposalResult?: (res: { proposalId?: string; roomId: string; accepted: boolean; mode?: string; approvalId?: string; reason?: string }) => void;
  onPolicyUpdated?: (payload: { policies: FloorPolicies; canViewAllDepartments: boolean; departmentIds: string[] }) => void;
}

/**
 * Senior Staff 1-to-20 Auto-Hybrid LAN/Cloud Floor Grid manager.
 * Prefers zero-TURN direct LAN DataChannels (<= 3 viewers/chair) with automatic 3.5s Cloud fallback.
 */
export function useStaffFloorGrid({
  enabled,
  onUnauthorized,
  onProposalResult,
  onPolicyUpdated,
}: UseStaffFloorGridOptions) {
  const [chairs, setChairs] = useState<StaffChairSummary[]>([]);
  const [onlineStaff, setOnlineStaff] = useState<OnlineStaffInfo[]>([]);
  const [policies, setPolicies] = useState<FloorPolicies | null>(null);
  const [previews, setPreviews] = useState<Record<string, TilePreviewState>>({});
  const [tileTransports, setTileTransports] = useState<Record<string, 'lan' | 'cloud'>>({});
  const [tileCameras, setTileCameras] = useState<Record<string, TileCameraChoice>>({});
  const [globalCamera, setGlobalCameraState] = useState<TileCameraChoice>('auto');

  const socketRef = useRef<Socket | null>(null);
  const lanPeersRef = useRef<Map<string, LanPeerCtx>>(new Map());
  const visibleRoomsRef = useRef<Set<string>>(new Set());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const tileElsRef = useRef<Map<string, Element>>(new Map());
  const previewsRef = useRef<Record<string, TilePreviewState>>({});
  previewsRef.current = previews;

  const cbRef = useRef({ onUnauthorized, onProposalResult, onPolicyUpdated });
  cbRef.current = { onUnauthorized, onProposalResult, onPolicyUpdated };

  const closeLanPeer = useCallback((roomId: string) => {
    const ctx = lanPeersRef.current.get(roomId);
    if (!ctx) return;
    ctx.closed = true;
    clearTimeout(ctx.watchdog);
    try {
      ctx.dc.close();
    } catch {
      /* ignore */
    }
    try {
      ctx.pc.close();
    } catch {
      /* ignore */
    }
    lanPeersRef.current.delete(roomId);
    setTileTransports((prev) => ({ ...prev, [roomId]: 'cloud' }));
  }, []);

  const suspendGrid = useCallback(() => {
    for (const rid of Array.from(lanPeersRef.current.keys())) {
      closeLanPeer(rid);
    }
  }, [closeLanPeer]);

  const sendDcControl = useCallback((roomId: string, overrideCamera?: TileCameraChoice) => {
    const ctx = lanPeersRef.current.get(roomId);
    if (!ctx || ctx.closed || ctx.dc.readyState !== 'open') return;
    const visible = visibleRoomsRef.current.has(roomId);
    const visibleCount = Math.max(1, visibleRoomsRef.current.size);
    const targetFps = adaptiveGridFps(visibleCount);
    const camera = overrideCamera ?? tileCameras[roomId] ?? globalCamera;
    try {
      ctx.dc.send(JSON.stringify({ visible, targetFps, camera }));
    } catch {
      /* ignore */
    }
  }, [globalCamera, tileCameras]);

  // IntersectionObserver for viewport visibility gating
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const rid = entry.target.getAttribute('data-room-id');
          if (!rid) continue;
          if (entry.isIntersecting) visibleRoomsRef.current.add(rid);
          else visibleRoomsRef.current.delete(rid);
          sendDcControl(rid);
        }
      },
      { threshold: 0.1 }
    );
    observerRef.current = obs;
    for (const el of tileElsRef.current.values()) obs.observe(el);
    return () => {
      obs.disconnect();
      observerRef.current = null;
    };
  }, [sendDcControl]);

  const registerTileRef = useCallback((roomId: string) => (el: HTMLElement | null) => {
    const prev = tileElsRef.current.get(roomId);
    if (prev && observerRef.current) observerRef.current.unobserve(prev);
    if (el) {
      el.setAttribute('data-room-id', roomId);
      tileElsRef.current.set(roomId, el);
      visibleRoomsRef.current.add(roomId);
      observerRef.current?.observe(el);
    } else {
      tileElsRef.current.delete(roomId);
      visibleRoomsRef.current.delete(roomId);
    }
  }, []);

  const startLanConnection = useCallback(
    async (chair: StaffChairSummary) => {
      const sock = socketRef.current;
      if (!sock || !chair.sameLanHint || !chair.lanAllowed) return;
      if (lanPeersRef.current.has(chair.roomId)) return;

      const pc = new RTCPeerConnection(LAN_GRID_RTC_CONFIG);
      const dc = pc.createDataChannel('floor-preview', { ordered: false, maxRetransmits: 0 });
      dc.binaryType = 'arraybuffer';

      const watchdog = setTimeout(() => {
        if (dc.readyState !== 'open') {
          closeLanPeer(chair.roomId);
        }
      }, FLOOR_GRID_LAN_TIMEOUT_MS);

      const ctx: LanPeerCtx = { roomId: chair.roomId, pc, dc, watchdog, closed: false };
      lanPeersRef.current.set(chair.roomId, ctx);

      dc.onopen = () => {
        clearTimeout(watchdog);
        setTileTransports((prev) => ({ ...prev, [chair.roomId]: 'lan' }));
        sendDcControl(chair.roomId);
      };

      dc.onmessage = (ev) => {
        if (!(ev.data instanceof ArrayBuffer)) return;
        const decoded = decodeFloorFrame(ev.data);
        if (!decoded) return;
        const blob = new Blob([decoded.bytes.slice()], { type: 'image/webp' });
        const url = URL.createObjectURL(blob);
        setPreviews((prev) => {
          const old = prev[chair.roomId];
          if (old?.isObjectUrl) URL.revokeObjectURL(old.url);
          return {
            ...prev,
            [chair.roomId]: {
              url,
              feedType: decoded.feedType,
              capturedAt: decoded.capturedAt,
              transport: 'lan',
              isObjectUrl: true,
            },
          };
        });
      };

      dc.onclose = () => closeLanPeer(chair.roomId);
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          closeLanPeer(chair.roomId);
        }
      };

      // Need juniorSocketId target? Server relays floor-grid-signal by roomId to juniorSocketId!
      pc.onicecandidate = (e) => {
        if (ctx.closed || !e.candidate) return;
        sock.emit('floor-grid-signal', {
          roomId: chair.roomId,
          targetId: 'junior',
          signal: e.candidate.toJSON(),
        });
      };

      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        sock.emit('floor-grid-signal', {
          roomId: chair.roomId,
          targetId: 'junior',
          signal: { type: offer.type, sdp: offer.sdp },
        });
      } catch {
        closeLanPeer(chair.roomId);
      }
    },
    [closeLanPeer, sendDcControl]
  );

  useEffect(() => {
    if (!enabled) return;
    const s = io({ transports: ['websocket', 'polling'], reconnectionAttempts: 10 });
    socketRef.current = s;

    s.on('connect', () => {
      s.emit('staff-floor-join', {});
    });

    s.on('staff-error', (err: { code?: string }) => {
      if (err?.code === 'UNAUTHORIZED' || err?.code === 'REVOKED') cbRef.current.onUnauthorized?.();
    });

    s.on('staff-floor-state', (d: { chairs: StaffChairSummary[]; onlineStaff: OnlineStaffInfo[]; policies: FloorPolicies }) => {
      setChairs(d.chairs || []);
      setOnlineStaff(d.onlineStaff || []);
      if (d.policies) setPolicies(d.policies);
      for (const c of d.chairs || []) {
        if (c.sameLanHint && c.lanAllowed && d.policies?.hybridGridMode === 'auto') {
          void startLanConnection(c);
        } else {
          setTileTransports((prev) => ({ ...prev, [c.roomId]: 'cloud' }));
        }
      }
    });

    s.on('staff-floor-update', (d: { chair?: StaffChairSummary; removedRoomId?: string }) => {
      if (d?.removedRoomId) {
        const rid = d.removedRoomId;
        closeLanPeer(rid);
        setChairs((prev) => prev.filter((c) => c.roomId !== rid));
        return;
      }
      if (d?.chair) {
        const updated = d.chair;
        setChairs((prev) => {
          const idx = prev.findIndex((c) => c.roomId === updated.roomId);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = { ...updated, preview: updated.preview ?? prev[idx].preview };
            return next;
          }
          return [updated, ...prev];
        });
        if (updated.sameLanHint && updated.lanAllowed) {
          void startLanConnection(updated);
        }
      }
    });

    s.on('staff-online-directory', (d: { onlineStaff: OnlineStaffInfo[] }) => {
      if (d?.onlineStaff) setOnlineStaff(d.onlineStaff);
    });

    s.on('staff-policy-updated', (d: { policies: FloorPolicies; canViewAllDepartments: boolean; departmentIds: string[] }) => {
      setPolicies(d.policies);
      if (d.policies.hybridGridMode === 'cloud-only') {
        suspendGrid();
      }
      cbRef.current.onPolicyUpdated?.(d);
    });

    s.on('floor-grid-teardown', (d: { roomId: string }) => {
      if (d?.roomId) closeLanPeer(d.roomId);
    });

    s.on('floor-grid-signal', async (d: { roomId: string; signal: RTCSessionDescriptionInit | RTCIceCandidateInit }) => {
      const ctx = lanPeersRef.current.get(d?.roomId);
      if (!ctx || ctx.closed) return;
      const sig = d.signal as RTCSessionDescriptionInit & RTCIceCandidateInit;
      try {
        if (sig.type === 'answer') {
          await ctx.pc.setRemoteDescription(new RTCSessionDescription(sig));
        } else if (sig.candidate !== undefined) {
          await ctx.pc.addIceCandidate(new RTCIceCandidate(sig)).catch(() => undefined);
        }
      } catch {
        closeLanPeer(d.roomId);
      }
    });

    s.on('institution-room-preview', (d: { roomId: string; preview: { dataUrl: string; feedType: VideoFeedType; capturedAt: number } }) => {
      if (!d?.roomId || !d.preview) return;
      // Only overwrite preview if not actively receiving LAN frames
      if (lanPeersRef.current.get(d.roomId)?.dc.readyState === 'open') return;
      setPreviews((prev) => {
        const old = prev[d.roomId];
        if (old?.isObjectUrl) URL.revokeObjectURL(old.url);
        return {
          ...prev,
          [d.roomId]: {
            url: d.preview.dataUrl,
            feedType: d.preview.feedType,
            capturedAt: d.preview.capturedAt,
            transport: 'cloud',
            isObjectUrl: false,
          },
        };
      });
    });

    s.on('staff-chair-proposal-result', (res) => {
      cbRef.current.onProposalResult?.(res);
    });

    return () => {
      suspendGrid();
      for (const p of Object.values(previewsRef.current)) {
        if (p.isObjectUrl) URL.revokeObjectURL(p.url);
      }
      s.removeAllListeners();
      s.disconnect();
      socketRef.current = null;
    };
  }, [enabled, closeLanPeer, startLanConnection, suspendGrid]);

  const setGlobalCamera = useCallback(
    (camera: TileCameraChoice) => {
      setGlobalCameraState(camera);
      socketRef.current?.emit('staff-tile-camera', { roomId: 'all', camera });
      for (const rid of lanPeersRef.current.keys()) {
        sendDcControl(rid, camera);
      }
    },
    [sendDcControl]
  );

  const setTileCamera = useCallback(
    (roomId: string, camera: TileCameraChoice) => {
      setTileCameras((prev) => ({ ...prev, [roomId]: camera }));
      socketRef.current?.emit('staff-tile-camera', { roomId, camera });
      sendDcControl(roomId, camera);
    },
    [sendDcControl]
  );

  const ackHelpRequest = useCallback((roomId: string) => {
    socketRef.current?.emit('staff-help-ack', { roomId });
  }, []);

  const reassignHelpRequest = useCallback((roomId: string, targetStaffId: string | null) => {
    socketRef.current?.emit('staff-help-reassign', { roomId, targetStaffId });
  }, []);

  const proposeChairAction = useCallback((roomId: string, mode: 'co-consult' | 'handover') => {
    socketRef.current?.emit('staff-chair-propose', { roomId, mode });
  }, []);

  return {
    chairs,
    onlineStaff,
    policies,
    previews,
    tileTransports,
    tileCameras,
    globalCamera,
    setGlobalCamera,
    setTileCamera,
    registerTileRef,
    ackHelpRequest,
    reassignHelpRequest,
    proposeChairAction,
    suspendGrid,
  };
}
