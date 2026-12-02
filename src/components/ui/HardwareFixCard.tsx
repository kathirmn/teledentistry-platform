'use client';

import React from 'react';
import { CameraOff, RefreshCw } from 'lucide-react';
import { classifyMediaError, type MediaDeviceKind, type MediaErrorInfo } from '@/lib/media-errors';

export interface HardwareFixCardProps {
  /** Raw error from getUserMedia, or an already-classified MediaErrorInfo. */
  error: unknown;
  device?: MediaDeviceKind;
  onRetry?: () => void;
  retrying?: boolean;
  compact?: boolean;
  className?: string;
}

function isInfo(e: unknown): e is MediaErrorInfo {
  return !!e && typeof e === 'object' && 'steps' in e && 'kind' in e && 'title' in e;
}

/** Contextual fix card for NotAllowedError / NotFoundError / NotReadableError / OverconstrainedError. */
export function HardwareFixCard({ error, device = 'camera', onRetry, retrying = false, compact = false, className = '' }: HardwareFixCardProps) {
  const info = isInfo(error) ? error : classifyMediaError(error, device);
  return (
    <div role="alert" className={`rounded-xl border border-amber-600/60 bg-amber-950/40 p-3 text-left ${className}`}>
      <div className="flex items-start gap-2.5">
        <CameraOff className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-amber-200">{info.title}</p>
          {!compact && (
            <ol className="mt-1.5 space-y-1 list-decimal list-inside text-xs text-slate-300">
              {info.steps.map((s, i) => <li key={i}>{s}</li>)}
            </ol>
          )}
          {compact && <p className="mt-1 text-xs text-slate-300">{info.hint}</p>}
          <p className="mt-1.5 text-xs text-slate-500 font-mono">{info.name}</p>
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="mt-2.5 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 text-sm font-bold"
        >
          <RefreshCw className={`w-4 h-4 ${retrying ? 'animate-spin' : ''}`} aria-hidden />
          {retrying ? 'Retrying...' : 'Retry'}
        </button>
      )}
    </div>
  );
}
