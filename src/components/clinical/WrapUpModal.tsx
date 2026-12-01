'use client';

import React, { useRef, useState } from 'react';
import { CheckCircle2, AlertTriangle, FileDown, Save, Trash2, X, Loader2 } from 'lucide-react';
import { formatDuration, formatBytes } from '@/lib/format';
import { useModalA11y } from '@/hooks/useModalA11y';

interface WrapUpModalProps {
  isOpen: boolean;
  sessionDurationSeconds: number;
  snapshotCount: number;
  /** Snapshots not yet exported in a PDF report (defaults to snapshotCount until exported). */
  unexportedSnapshotCount?: number;
  isRecording: boolean;
  /** Elapsed recording seconds, shown while recording. */
  recordingElapsedSeconds?: number;
  /** True when a recording finished/was interrupted but has not been saved to disk. */
  hasUnsavedRecording?: boolean;
  recordingBytes?: number;
  pdfExported?: boolean;
  onExportPdf: () => void | Promise<void>;
  /** Stop & save the local recording to disk. */
  onStopRecording: () => void | Promise<void>;
  /** clearData=true means wipe snapshots/chat/IndexedDB case data on this machine. */
  onConfirmEnd: (clearData: boolean) => void | Promise<void>;
  onCancel: () => void;
}

export function WrapUpModal({
  isOpen,
  sessionDurationSeconds,
  snapshotCount,
  unexportedSnapshotCount,
  isRecording,
  recordingElapsedSeconds,
  hasUnsavedRecording = false,
  recordingBytes,
  pdfExported = false,
  onExportPdf,
  onStopRecording,
  onConfirmEnd,
  onCancel,
}: WrapUpModalProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [clearData, setClearData] = useState(false);
  const [busy, setBusy] = useState<null | 'pdf' | 'rec' | 'end'>(null);
  const [error, setError] = useState<string | null>(null);
  useModalA11y(isOpen, ref, () => {
    if (!busy) onCancel();
  });

  if (!isOpen) return null;

  const unexported = unexportedSnapshotCount ?? (pdfExported ? 0 : snapshotCount);
  const run = async (kind: 'pdf' | 'rec' | 'end', fn: () => void | Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error)?.message || 'Action failed. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  const Item = ({ ok, children }: { ok: boolean; children: React.ReactNode }) => (
    <li className="flex items-start gap-2 text-sm">
      {ok ? (
        <CheckCircle2 className="w-4 h-4 mt-0.5 text-emerald-400 shrink-0" aria-hidden="true" />
      ) : (
        <AlertTriangle className="w-4 h-4 mt-0.5 text-amber-400 shrink-0" aria-hidden="true" />
      )}
      <span className={ok ? 'text-slate-300' : 'text-amber-100'}>{children}</span>
    </li>
  );

  const btn =
    'inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg text-sm font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300';

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 backdrop-blur-md p-4">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="wrapup-title"
        aria-describedby="wrapup-desc"
        tabIndex={-1}
        className="relative w-full max-w-md bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl p-6 text-slate-100"
      >
        <button
          type="button"
          onClick={onCancel}
          disabled={!!busy}
          aria-label="Cancel and return to consultation"
          className="absolute top-4 right-4 p-1.5 rounded-lg bg-slate-800 text-slate-400 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
        >
          <X className="w-4 h-4" />
        </button>
        <h2 id="wrapup-title" className="text-lg font-bold text-white">
          End consultation?
        </h2>
        <p id="wrapup-desc" className="text-sm text-slate-400 mt-1">
          Session duration <strong className="text-slate-100 font-mono">{formatDuration(sessionDurationSeconds)}</strong>. Review what is
          still unsaved before you leave.
        </p>

        <ul className="mt-4 space-y-2 bg-slate-950/70 border border-slate-800 rounded-xl p-3">
          <Item ok={snapshotCount === 0 || unexported === 0}>
            {snapshotCount === 0
              ? 'No snapshots captured'
              : unexported === 0
              ? `${snapshotCount} snapshot${snapshotCount === 1 ? '' : 's'} exported in PDF`
              : `${unexported} of ${snapshotCount} snapshot${snapshotCount === 1 ? '' : 's'} not yet exported - they are lost when you leave`}
          </Item>
          <Item ok={!isRecording && !hasUnsavedRecording}>
            {isRecording
              ? `Recording still running${recordingElapsedSeconds ? ` (${formatDuration(recordingElapsedSeconds)})` : ''} - save it to disk`
              : hasUnsavedRecording
              ? `Unsaved recording${recordingBytes ? ` (${formatBytes(recordingBytes)})` : ''} will be lost`
              : 'No unsaved recording'}
          </Item>
        </ul>

        <div className="mt-4 flex flex-col gap-2">
          <button
            type="button"
            disabled={!!busy || snapshotCount === 0}
            onClick={() => run('pdf', onExportPdf)}
            className={`${btn} bg-cyan-600 hover:bg-cyan-500 text-white`}
          >
            {busy === 'pdf' ? <Loader2 className="w-4 h-4 motion-safe:animate-spin" /> : <FileDown className="w-4 h-4" />}
            Export final PDF report
          </button>
          {(isRecording || hasUnsavedRecording) && (
            <button
              type="button"
              disabled={!!busy}
              onClick={() => run('rec', onStopRecording)}
              className={`${btn} bg-rose-600 hover:bg-rose-500 text-white`}
            >
              {busy === 'rec' ? <Loader2 className="w-4 h-4 motion-safe:animate-spin" /> : <Save className="w-4 h-4" />}
              Save recording
            </button>
          )}
        </div>

        <label className="mt-4 flex items-start gap-2.5 text-sm text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={clearData}
            onChange={(e) => setClearData(e.target.checked)}
            className="mt-0.5 w-4 h-4 accent-cyan-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
          />
          <span>
            <span className="flex items-center gap-1.5 font-semibold text-slate-100">
              <Trash2 className="w-3.5 h-3.5 text-rose-400" aria-hidden="true" /> End &amp; clear local case data
            </span>
            <span className="text-xs text-slate-400">Removes snapshots, notes and chat stored on this computer (shared clinic PCs).</span>
          </span>
        </label>

        {error && (
          <p role="alert" className="mt-3 text-xs text-rose-300">
            {error}
          </p>
        )}

        <div className="mt-5 pt-4 border-t border-slate-800 flex justify-end gap-2">
          <button type="button" onClick={onCancel} disabled={!!busy} className={`${btn} bg-slate-800 hover:bg-slate-700 text-slate-200`}>
            Cancel
          </button>
          <button
            type="button"
            disabled={!!busy}
            onClick={() => run('end', () => onConfirmEnd(clearData))}
            className={`${btn} bg-rose-700 hover:bg-rose-600 text-white`}
          >
            {busy === 'end' && <Loader2 className="w-4 h-4 motion-safe:animate-spin" />}
            Confirm end consultation
          </button>
        </div>
      </div>
    </div>
  );
}
