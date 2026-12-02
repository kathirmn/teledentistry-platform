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

/** Contextual fix card for camera/microphone access issues. */
export function HardwareFixCard({ error, device = 'camera', onRetry, retrying = false, compact = false, className = '' }: HardwareFixCardProps) {
  const info = isInfo(error) ? error : classifyMediaError(error, device);
  return (
    <div role="alert" className={`rounded-xl border border-warning/60 bg-warning-soft p-3.5 text-left ${className}`}>
      <div className="flex items-start gap-2.5">
        <CameraOff className="w-5 h-5 text-warning shrink-0 mt-0.5" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-fg">{info.title}</p>
          {!compact && (
            <ol className="mt-1.5 space-y-1 list-decimal list-inside text-xs text-fg-muted">
              {info.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          )}
          {compact && <p className="mt-1 text-xs text-fg-muted">{info.hint}</p>}
          {info.name && (
            <details className="mt-1.5 text-xs text-fg-subtle">
              <summary className="cursor-pointer underline underline-offset-2">Technical error code</summary>
              <p className="mt-1 font-mono text-fg-muted">{info.name}</p>
            </details>
          )}
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="mt-3 min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-surface hover:bg-elevated border border-line text-fg text-xs font-semibold disabled:opacity-60 transition cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${retrying ? 'animate-spin' : ''}`} aria-hidden />
          <span>{retrying ? 'Checking...' : 'Check again'}</span>
        </button>
      )}
    </div>
  );
}
