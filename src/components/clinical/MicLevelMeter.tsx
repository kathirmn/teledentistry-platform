'use client';

import React, { useEffect, useRef, useState } from 'react';

interface MicLevelMeterProps {
  /** Existing stream to meter (preferred - never opens a second capture). */
  stream?: MediaStream | null;
  /** If no stream is given, opens a short-lived capture of this device and stops it on unmount/change. */
  deviceId?: string;
  /** Pause metering (e.g. muted or modal closed). */
  active?: boolean;
  compact?: boolean;
  className?: string;
}

/** Real-time input level bar (RMS via AnalyserNode). Flags a dead mic after 5 s of pure silence. */
export function MicLevelMeter({ stream, deviceId, active = true, compact = false, className = '' }: MicLevelMeterProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const [silent, setSilent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const bar = barRef.current;
    if (!active) return;
    let cancelled = false;
    let ownStream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let raf = 0;
    let lastPaint = 0;
    let lastSound = performance.now();
    setSilent(false);
    setError(null);

    (async () => {
      try {
        let src = stream ?? null;
        if (!src || src.getAudioTracks().length === 0) {
          if (!deviceId) return;
          ownStream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: deviceId } }, video: false });
          src = ownStream;
        }
        if (cancelled) {
          ownStream?.getTracks().forEach((t) => t.stop());
          return;
        }
        const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        ctx = new Ctx();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        ctx.createMediaStreamSource(new MediaStream(src.getAudioTracks())).connect(analyser);
        const buf = new Uint8Array(analyser.fftSize);
        const tick = (t: number) => {
          raf = requestAnimationFrame(tick);
          if (t - lastPaint < 66) return;
          lastPaint = t;
          analyser.getByteTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) {
            const v = (buf[i] - 128) / 128;
            sum += v * v;
          }
          const rms = Math.sqrt(sum / buf.length);
          const level = Math.min(1, rms * 4);
          if (barRef.current) barRef.current.style.width = `${Math.round(level * 100)}%`;
          if (rms > 0.004) {
            lastSound = t;
            setSilent((s) => (s ? false : s));
          } else if (t - lastSound > 5000) {
            setSilent((s) => (s ? s : true));
          }
        };
        raf = requestAnimationFrame(tick);
      } catch (e) {
        if (!cancelled) setError((e as Error)?.name === 'NotAllowedError' ? 'Microphone blocked' : 'Mic unavailable');
      }
    })();

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      ownStream?.getTracks().forEach((t) => t.stop());
      void ctx?.close();
      if (bar) bar.style.width = '0%';
    };
  }, [stream, deviceId, active]);

  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <div
        role="progressbar"
        aria-label="Microphone input level"
        aria-valuemin={0}
        aria-valuemax={100}
        className={`flex-1 ${compact ? 'h-1.5' : 'h-2'} rounded-full bg-slate-800 overflow-hidden`}
      >
        <div ref={barRef} className="h-full w-0 rounded-full bg-gradient-to-r from-emerald-400 via-emerald-400 to-amber-400 transition-[width] duration-75" />
      </div>
      {(silent || error) && (
        <span className="text-xs text-amber-300 whitespace-nowrap">{error ?? 'No signal'}</span>
      )}
    </div>
  );
}
