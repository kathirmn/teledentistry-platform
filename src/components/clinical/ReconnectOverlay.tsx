'use client';

import React, { useEffect, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';

interface ReconnectOverlayProps {
  visible: boolean;
  /** e.g. "Specialist" | "Mobile companion" */
  target: string;
  /** 'feed' fills its (relative) parent; 'global' covers the viewport below the header. */
  scope?: 'feed' | 'global';
  /** epoch ms when the link dropped; drives the elapsed counter and the force button (default after 5 s). */
  disconnectedSince?: number;
  /** epoch ms of the next automatic retry; shows "Retrying in Ns" when provided. */
  nextRetryAt?: number;
  forceAfterSeconds?: number;
  onForceReconnect: () => void;
}

export function ReconnectOverlay({
  visible,
  target,
  scope = 'feed',
  disconnectedSince,
  nextRetryAt,
  forceAfterSeconds = 5,
  onForceReconnect,
}: ReconnectOverlayProps) {
  const [now, setNow] = useState(() => Date.now());
  const [fallbackSince, setFallbackSince] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!visible) return;
    setFallbackSince(Date.now());
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [visible]);

  if (!visible) return null;

  const since = disconnectedSince ?? fallbackSince;
  const elapsed = Math.max(0, Math.floor((now - since) / 1000));
  const retryIn = nextRetryAt ? Math.max(0, Math.ceil((nextRetryAt - now) / 1000)) : null;
  const canForce = elapsed >= forceAfterSeconds;

  return (
    <div
      role="alert"
      aria-live="assertive"
      className={`${
        scope === 'global' ? 'fixed inset-x-0 bottom-0 top-14 z-[60]' : 'absolute inset-0 z-40'
      } flex flex-col items-center justify-center gap-2 bg-slate-950/70 backdrop-blur-[2px] text-center p-4`}
    >
      <Loader2 className="w-8 h-8 text-amber-400 motion-safe:animate-spin" aria-hidden="true" />
      <p className="text-sm font-semibold text-amber-200">Reconnecting to {target}…</p>
      <p className="text-xs text-slate-300 font-mono">
        {retryIn !== null ? `Retrying in ${retryIn}s · ` : ''}disconnected {elapsed}s
      </p>
      {canForce && (
        <button
          type="button"
          onClick={onForceReconnect}
          className="mt-1 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" /> Force reconnect media
        </button>
      )}
    </div>
  );
}
