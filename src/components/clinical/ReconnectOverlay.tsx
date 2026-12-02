'use client';

import React, { useEffect, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';

interface ReconnectOverlayProps {
  visible: boolean;
  scope?: 'global' | 'viewport';
  target?: string;
  disconnectedSince?: number;
  onForceReconnect: () => void;
}

const SHOW_AFTER_MS = 5000;
const COUNTDOWN_SECONDS = 15;

export function ReconnectOverlay({
  visible,
  scope = 'viewport',
  target = 'Specialist',
  disconnectedSince,
  onForceReconnect,
}: ReconnectOverlayProps) {
  const [elapsedMs, setElapsedMs] = useState(0);
  const [reconnecting, setReconnecting] = useState(false);

  useEffect(() => {
    if (!visible) {
      setElapsedMs(0);
      setReconnecting(false);
      return;
    }
    const since = disconnectedSince ?? Date.now();
    const tick = () => setElapsedMs(Date.now() - since);
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [visible, disconnectedSince]);

  if (!visible || elapsedMs < SHOW_AFTER_MS) return null;

  const remaining = Math.max(0, COUNTDOWN_SECONDS - Math.floor((elapsedMs - SHOW_AFTER_MS) / 1000));
  const trigger = () => {
    setReconnecting(true);
    onForceReconnect();
    setTimeout(() => setReconnecting(false), 3000);
  };

  const pos =
    scope === 'global'
      ? 'fixed top-16 left-1/2 -translate-x-1/2 z-40 max-w-md w-[calc(100%-2rem)] rounded-xl shadow-xl'
      : 'absolute inset-0 z-30 rounded-xl';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`${pos} bg-surface/95 backdrop-blur-md border border-warning/60 flex flex-col items-center justify-center p-4 text-center`}
    >
      <div className="flex items-center gap-2 text-warning font-semibold text-sm">
        <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>Reconnecting to {target}...</span>
      </div>
      <p className="text-xs text-fg-muted mt-1 font-mono clinical-nums">
        {remaining > 0 ? `Auto-retrying in ${remaining}s` : 'Network still unreachable — retry manually'}
      </p>
      <button
        type="button"
        onClick={trigger}
        disabled={reconnecting}
        className="mt-2.5 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-accent-fg text-xs font-semibold transition cursor-pointer"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${reconnecting ? 'animate-spin' : ''}`} aria-hidden="true" />
        <span>{reconnecting ? 'Reconnecting...' : 'Reconnect media'}</span>
      </button>
    </div>
  );
}
