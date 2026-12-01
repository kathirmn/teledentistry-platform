'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export interface ScreenShareOptions {
  audio?: boolean;
}

/** getDisplayMedia wrapper for sharing a radiograph viewer / document window. */
export function useScreenShare() {
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<{ name: string; message: string } | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const isSupported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia;

  const stop = useCallback(() => {
    const s = streamRef.current;
    streamRef.current = null;
    if (s) {
      s.getTracks().forEach((t) => {
        t.onended = null;
        try {
          t.stop();
        } catch {
          /* already stopped */
        }
      });
    }
    setScreenStream(null);
  }, []);

  const start = useCallback(
    async (opts: ScreenShareOptions = {}): Promise<MediaStream | null> => {
      if (!isSupported) {
        setError({ name: 'NotSupportedError', message: 'Screen sharing is not supported in this browser.' });
        return null;
      }
      if (streamRef.current) return streamRef.current;
      setError(null);
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 10, max: 15 } },
          audio: !!opts.audio,
        });
        const vt = stream.getVideoTracks()[0];
        if (vt) {
          // Optimise encoder for sharp text / radiograph detail rather than motion
          try {
            (vt as MediaStreamTrack & { contentHint: string }).contentHint = 'detail';
          } catch {
            /* unsupported */
          }
          vt.onended = () => stop(); // user clicked the browser's "Stop sharing"
        }
        streamRef.current = stream;
        setScreenStream(stream);
        return stream;
      } catch (e) {
        const err = e as Error;
        // User dismissing the picker is not an error worth surfacing
        if (err?.name !== 'NotAllowedError' || !/dismiss|cancel/i.test(err.message || '')) {
          setError({ name: err?.name || 'Error', message: err?.message || 'Could not start screen sharing.' });
        }
        return null;
      }
    },
    [isSupported, stop]
  );

  useEffect(() => () => stop(), [stop]);

  return { screenStream, start, stop, isSupported, error };
}
