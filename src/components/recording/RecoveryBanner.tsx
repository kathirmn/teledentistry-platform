'use client';

import React, { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { RecoverableRecording } from '../../lib/recording/types';
import { formatBytes } from '../../lib/recording/codecs';

export interface RecoveryBannerProps {
  recoverable: RecoverableRecording[];
  onRecover: (id: string) => Promise<void> | void;
  onDiscard: (id: string) => Promise<void> | void;
}

export function RecoveryBanner({ recoverable, onRecover, onDiscard }: RecoveryBannerProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  if (recoverable.length === 0) return null;

  const run = async (id: string, fn: (id: string) => Promise<void> | void) => {
    setBusyId(id);
    try { await fn(id); } finally { setBusyId(null); }
  };

  return (
    <div role="region" aria-label="Unsaved recordings" className="space-y-2">
      {recoverable.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center gap-3 bg-warning-soft border border-warning/30 rounded-xl px-4 py-2.5 text-sm text-fg">
          <AlertTriangle className="w-4 h-4 text-warning shrink-0" aria-hidden />
          <span className="flex-1 min-w-[12rem]">
            Recover unsaved recording ({formatBytes(r.bytes)})
            <span className="block text-xs text-fg-muted">
              Room {r.roomId} &middot; started {new Date(r.startedAt).toLocaleString()}
            </span>
          </span>
          <button
            onClick={() => void run(r.id, onRecover)}
            disabled={busyId === r.id}
            className="px-3 py-1.5 text-xs font-medium bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-fg rounded-lg transition active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          >
            {busyId === r.id ? 'Working...' : 'Save'}
          </button>
          <button
            onClick={() => { if (window.confirm('Discard this unsaved recording permanently?')) void run(r.id, onDiscard); }}
            disabled={busyId === r.id}
            className="px-3 py-1.5 text-xs text-fg bg-elevated hover:bg-sunken border border-line disabled:opacity-50 rounded-lg transition active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          >
            Discard
          </button>
        </div>
      ))}
    </div>
  );
}
