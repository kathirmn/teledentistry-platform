'use client';

import React, { useEffect, useRef, useState } from 'react';

interface ShutterFlashProps {
  /** Increment (e.g. snapshot counter or Date.now()) to fire the flash. The initial value never fires. */
  trigger: number;
  /** Subtle synthesized click via WebAudio. Default false. */
  soundEnabled?: boolean;
  /** Message announced to screen readers on capture. */
  announcement?: string;
}

function playShutterClick() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const len = Math.floor(ctx.sampleRate * 0.06);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 2200;
    const gain = ctx.createGain();
    gain.gain.value = 0.25;
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start();
    src.onended = () => void ctx.close();
  } catch {
    /* audio blocked - flash only */
  }
}

/** Full-viewport pointer-transparent white flash (+ optional click) as snapshot feedback. */
export function ShutterFlash({ trigger, soundEnabled = false, announcement = 'Snapshot captured' }: ShutterFlashProps) {
  const [flashing, setFlashing] = useState(false);
  const [announce, setAnnounce] = useState('');
  const prev = useRef(trigger);

  useEffect(() => {
    if (trigger === prev.current) return;
    prev.current = trigger;
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!reduced) {
      setFlashing(true);
    }
    if (soundEnabled) playShutterClick();
    setAnnounce(announcement);
    const t1 = setTimeout(() => setFlashing(false), 140);
    const t2 = setTimeout(() => setAnnounce(''), 2000);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [trigger, soundEnabled, announcement]);

  return (
    <>
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-[10000] bg-white"
        style={{ opacity: flashing ? 0.85 : 0, transition: flashing ? 'none' : 'opacity 220ms ease-out' }}
      />
      <span role="status" aria-live="polite" className="sr-only">
        {announce}
      </span>
    </>
  );
}
