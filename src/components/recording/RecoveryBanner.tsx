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
        <div key={r.id} className="flex flex-wrap items-center gap-3 bg-amber-950/40 border border-amber-800/60 rounded-xl px-4 py-2.5 text-sm text-amber-100">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" aria-hidden />
          <span className="flex-1 min-w-[12rem]">
            Recover unsaved recording ({formatBytes(r.bytes)})
            <span className="block text-xs text-amber-200/70">
              Room {r.roomId} &middot; started {new Date(r.startedAt).toLocaleString()}
            </span>
          </span>
          <button
            onClick={() => void run(r.id, onRecover)}
            disabled={busyId === r.id}
            className="px-3 py-1.5 text-xs font-semibold bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400"
          >
            {busyId === r.id ? 'Working...' : 'Save'}
          </button>
          <button
            onClick={() => { if (window.confirm('Discard this unsaved recording permanently?')) void run(r.id, onDiscard); }}
            disabled={busyId === r.id}
            className="px-3 py-1.5 text-xs text-slate-200 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400"
          >
            Discard
          </button>
        </div>
      ))}
    </div>
  );
}
