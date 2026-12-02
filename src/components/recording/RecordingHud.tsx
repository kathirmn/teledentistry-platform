'use client';

import React from 'react';
import type { RecorderStatus, SinkKind } from '../../lib/recording/types';
import type { RecordingStatePayload } from '../../lib/protocol';
import { formatElapsed } from '../../lib/recording/codecs';

export interface RemoteRecording {
  participantName: string;
  state: RecordingStatePayload;
}

export interface RecordingHudProps {
  status: RecorderStatus;
  elapsedMs: number;
  sink: SinkKind | null;
  remote?: RemoteRecording[];
  onOpenControls?: () => void;
  className?: string;
}

export function RecordingHud({ status, elapsedMs, sink, remote = [], onOpenControls, className = '' }: RecordingHudProps) {
  const localActive = status === 'recording' || status === 'paused' || status === 'finalizing';
  const paused = status === 'paused';
  const where = sink === 'filesystem' ? 'Local Disk' : sink ? 'Browser Storage' : 'Local Disk';
  const activeRemote = remote.filter((r) => r.state?.isRecording);

  if (!localActive && activeRemote.length === 0) return null;

  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className}`}>
      {localActive && (
        <button
          type="button"
          onClick={onOpenControls}
          title="Saved locally on this device and not uploaded to any cloud"
          aria-label={`${status === 'finalizing' ? 'Saving recording' : paused ? 'Recording paused' : 'Recording'}, ${formatElapsed(elapsedMs)}, ${where}. Open recording controls`}
          className={`flex items-center gap-1.5 h-7 px-2.5 rounded-full text-xs font-semibold border transition cursor-pointer ${
            paused
              ? 'bg-warning-soft border-warning/50 text-warning'
              : 'bg-danger-soft border-danger/50 text-danger'
          }`}
        >
          <span aria-hidden className={`w-2 h-2 rounded-full ${paused ? 'bg-warning' : 'bg-danger motion-safe:animate-pulse'}`} />
          <span>{status === 'finalizing' ? 'SAVING' : paused ? 'PAUSED' : 'REC'}</span>
          <span className="font-mono clinical-nums">{formatElapsed(elapsedMs)}</span>
          <span aria-hidden className="text-fg-subtle hidden xl:inline">·</span>
          <span className="hidden xl:inline text-fg-muted">{where}</span>
        </button>
      )}
      {activeRemote.map((r, i) => (
        <span
          key={`${r.participantName}-${i}`}
          role="status"
          className="flex items-center gap-1.5 h-7 px-2.5 rounded-full text-xs bg-elevated border border-danger/40 text-fg"
        >
          <span aria-hidden className={`w-2 h-2 rounded-full ${r.state.isPaused ? 'bg-warning' : 'bg-danger motion-safe:animate-pulse'}`} />
          <span className="truncate max-w-[220px]">
            Recording locally on {r.participantName}&apos;s device
          </span>
        </span>
      ))}
    </div>
  );
}
