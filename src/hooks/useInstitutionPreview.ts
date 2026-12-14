'use client';

import { useEffect, useRef } from 'react';
import type { InstitutionPreviewFramePayload } from '@/lib/protocol';
import type { VideoFeedType } from '@/lib/webrtc-types';

const PREVIEW_INTERVAL_MS = 4500;
const PREVIEW_WIDTH = 320;
const PREVIEW_HEIGHT = 180;
const MAX_DATA_URL_LEN = 55_000;

function pickLiveStream(streams: {
  intraoral: MediaStream | null;
  mobile: MediaStream | null;
  webcam: MediaStream | null;
}): { feedType: VideoFeedType; stream: MediaStream } | null {
  const order: Array<[VideoFeedType, MediaStream | null]> = [
    ['intraoral', streams.intraoral],
    ['mobile', streams.mobile],
    ['webcam', streams.webcam],
  ];
  for (const [feedType, s] of order) {
    if (s && s.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled !== false)) {
      return { feedType, stream: s };
    }
  }
  return null;
}

export interface UseInstitutionPreviewOptions {
  enabled: boolean;
  intervalMs?: number;
  intraoralStream: MediaStream | null;
  mobileStream: MediaStream | null;
  webcamStream: MediaStream | null;
  onFrame: (payload: InstitutionPreviewFramePayload) => void;
}

/**
 * Silent Tier-A preview emitter for institutional rooms.
 * Emits zero frames unless `enabled` is true (institutional room + >=1 admin watching the Command Wall).
 */
export function useInstitutionPreview({
  enabled,
  intervalMs = PREVIEW_INTERVAL_MS,
  intraoralStream,
  mobileStream,
  webcamStream,
  onFrame,
}: UseInstitutionPreviewOptions) {
  const streamsRef = useRef({ intraoral: intraoralStream, mobile: mobileStream, webcam: webcamStream });
  streamsRef.current = { intraoral: intraoralStream, mobile: mobileStream, webcam: webcamStream };
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;

  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return;

    const canvas = document.createElement('canvas');
    canvas.width = PREVIEW_WIDTH;
    canvas.height = PREVIEW_HEIGHT;
    const ctx = canvas.getContext('2d');
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    let activeStreamId: string | null = null;
    let cancelled = false;

    const captureOnce = async () => {
      if (cancelled || !ctx) return;
      const picked = pickLiveStream(streamsRef.current);
      if (!picked) return;
      try {
        if (activeStreamId !== picked.stream.id) {
          video.srcObject = picked.stream;
          activeStreamId = picked.stream.id;
          await video.play().catch(() => undefined);
        }
        if (video.readyState < 2) return;
        ctx.drawImage(video, 0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);
        let dataUrl = canvas.toDataURL('image/webp', 0.62);
        if (!dataUrl.startsWith('data:image/webp') || dataUrl.length > MAX_DATA_URL_LEN) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.6);
        }
        if (dataUrl.length <= MAX_DATA_URL_LEN) {
          onFrameRef.current({
            dataUrl,
            feedType: picked.feedType,
            width: PREVIEW_WIDTH,
            height: PREVIEW_HEIGHT,
            capturedAt: Date.now(),
          });
        }
      } catch {
        /* ignore transient capture error */
      }
    };

    const initialTimer = setTimeout(() => void captureOnce(), 800);
    const id = setInterval(() => void captureOnce(), Math.max(3000, intervalMs));

    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      clearInterval(id);
      video.srcObject = null;
    };
  }, [enabled, intervalMs]);
}
