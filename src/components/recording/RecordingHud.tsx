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
  /** Recording state announced by other participants (via recording-state-changed). */
  remote?: RemoteRecording[];
  /** Click handler for the local pill (e.g. open RecordingControls). */
  onOpenControls?: () => void;
  className?: string;
}

export function RecordingHud({ status, elapsedMs, sink, remote = [], onOpenControls, className = '' }: RecordingHudProps) {
  const localActive = status === 'recording' || status === 'paused' || status === 'finalizing';
  const paused = status === 'paused';
  const where = sink === 'filesystem' ? 'Local Disk' : sink ? 'Local Browser Storage' : 'Local Disk';
  const activeRemote = remote.filter((r) => r.state?.isRecording);

  if (!localActive && activeRemote.length === 0) return null;

  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      {localActive && (
        <button
          type="button"
          onClick={onOpenControls}
          title="Saved locally on this device and not uploaded to any cloud"
          aria-label={`${status === 'finalizing' ? 'Saving recording' : paused ? 'Recording paused' : 'Recording'}, ${formatElapsed(elapsedMs)}, ${where}. Open recording controls`}
          className={`flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold border focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400 ${
            paused ? 'bg-amber-950/60 border-amber-700 text-amber-200' : 'bg-red-950/70 border-red-700 text-red-100'
          }`}
        >
          <span aria-hidden className={`w-2.5 h-2.5 rounded-full ${paused ? 'bg-amber-400' : 'bg-red-500 animate-pulse'}`} />
          <span>{status === 'finalizing' ? 'SAVING' : paused ? 'PAUSED' : 'REC'}</span>
          <span className="font-mono">{formatElapsed(elapsedMs)}</span>
          <span aria-hidden className="text-slate-400">|</span>
          <span>{where}</span>
        </button>
      )}
      {activeRemote.map((r, i) => (
        <span
          key={`${r.participantName}-${i}`}
          role="status"
          className="flex items-center gap-2 px-3 py-1 rounded-full text-xs bg-slate-900 border border-red-900/70 text-slate-200"
        >
          <span aria-hidden className={`w-2 h-2 rounded-full ${r.state.isPaused ? 'bg-amber-400' : 'bg-red-500 animate-pulse'}`} />
          Recording locally on {r.participantName}&apos;s device &mdash; not uploaded
        </span>
      ))}
    </div>
  );
}
