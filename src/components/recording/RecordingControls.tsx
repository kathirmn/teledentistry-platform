'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Circle, Pause, Play, Square, X, AlertTriangle, HardDrive, ShieldCheck } from 'lucide-react';
import type { UseLocalRecorderResult } from '../../hooks/useLocalRecorder';
import { PRESETS, estimateMbPerMin, formatBytes, formatElapsed } from '../../lib/recording/codecs';
import type { QualityPreset, RecordingMode } from '../../lib/recording/types';

export interface RecordingControlsProps {
  isOpen: boolean;
  onClose: () => void;
  recorder: UseLocalRecorderResult;
  /** Name of the local user (shown in consent text). */
  participantName: string;
  /** Show the consent dialog before the first recording. Default true. */
  consentRequired?: boolean;
  /** Whether a telestration overlay canvas exists (enables the burn-in toggle). Default true. */
  telestrationAvailable?: boolean;
}

const CONSENT_KEY = 'tele-recording-consent-ok';

const MODES: { id: RecordingMode; label: string; hint: string }[] = [
  { id: 'follow-focus', label: 'Follow primary view', hint: 'Records whichever feed is focused; switches seamlessly.' },
  { id: 'pip', label: 'Picture-in-picture', hint: 'Intraoral camera with the clinician / specialist in a corner.' },
  { id: 'raw', label: 'Raw intraoral', hint: 'Intraoral camera only, lowest CPU, no overlays.' },
];

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function readConsent(): boolean {
  try { return sessionStorage.getItem(CONSENT_KEY) === '1'; } catch { return false; }
}

export function RecordingControls({
  isOpen, onClose, recorder, participantName, consentRequired = true, telestrationAvailable = true,
}: RecordingControlsProps) {
  const [mode, setMode] = useState<RecordingMode>('follow-focus');
  const [preset, setPreset] = useState<QualityPreset>('hd');
  const [burnIn, setBurnIn] = useState(true);
  const [watermark, setWatermark] = useState(true);
  const [showConsent, setShowConsent] = useState(false);
  const [remember, setRemember] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const { status, storageEstimate, refreshStorageEstimate } = recorder;
  const active = status === 'recording' || status === 'paused';
  const busy = status === 'preflight' || status === 'finalizing';

  useEffect(() => { if (isOpen) void refreshStorageEstimate(); }, [isOpen, refreshStorageEstimate]);
  useEffect(() => { if (!isOpen) setShowConsent(false); }, [isOpen]);

  // Focus management: focus dialog on open, restore on close.
  useEffect(() => {
    if (!isOpen) return;
    const prev = document.activeElement as HTMLElement | null;
    const t = setTimeout(() => {
      dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    }, 0);
    return () => { clearTimeout(t); prev?.focus?.(); };
  }, [isOpen, showConsent]);

  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (showConsent) setShowConsent(false); else onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const nodes = dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
    if (!nodes || nodes.length === 0) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }, [onClose, showConsent]);

  if (!isOpen) return null;

  const begin = () => {
    void recorder.start({ mode, preset, burnIn: burnIn && mode !== 'raw' && telestrationAvailable, watermark: watermark && mode !== 'raw' });
    setShowConsent(false);
  };

  const onStartClick = () => {
    if (consentRequired && !readConsent()) { setShowConsent(true); return; }
    begin();
  };

  const confirmConsent = () => {
    if (remember) { try { sessionStorage.setItem(CONSENT_KEY, '1'); } catch { /* ignore */ } }
    begin();
  };

  const mbPerMin = estimateMbPerMin(preset);
  const rawMode = mode === 'raw';
  const free = storageEstimate?.freeBytes ?? null;
  const minutesLeft = free != null ? Math.floor(free / 1_000_000 / mbPerMin) : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4" onKeyDown={onKeyDown}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl p-6 text-slate-100"
      >
        <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-800">
          <div className="flex items-center gap-2">
            <Circle className={`w-5 h-5 ${active ? 'text-red-500 fill-red-500 animate-pulse' : 'text-red-400'}`} aria-hidden />
            <h3 id={titleId} className="text-base font-bold text-white">Local Recording</h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Close recording panel"
            className="p-1.5 text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400"
          >
            <X className="w-4 h-4" aria-hidden />
          </button>
        </div>

        {showConsent ? (
          <div className="space-y-4 text-sm" role="alertdialog" aria-describedby="rec-consent-desc">
            <div className="flex items-start gap-3 bg-cyan-950/30 border border-cyan-800/50 rounded-xl p-4">
              <ShieldCheck className="w-5 h-5 text-cyan-400 shrink-0 mt-0.5" aria-hidden />
              <p id="rec-consent-desc" className="text-slate-200 text-sm leading-relaxed">
                {participantName ? `${participantName}, you` : 'You'} are about to record this clinical session (video and audio of all
                participants). The file is saved only on this device and is never uploaded. Confirm that the patient and all
                participants have consented to this recording.
              </p>
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="w-4 h-4 accent-cyan-500" />
              Don&apos;t ask again for this session
            </label>
            <div className="flex gap-2">
              <button
                onClick={confirmConsent}
                className="flex-1 px-4 py-2.5 text-sm font-semibold bg-red-600 hover:bg-red-500 text-white rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400"
              >
                Confirm patient consent &amp; start local recording
              </button>
              <button
                onClick={() => setShowConsent(false)}
                className="px-4 py-2.5 text-sm text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4 text-sm">
            {active && (
              <div className="flex items-center justify-between bg-red-950/40 border border-red-900/60 rounded-xl px-4 py-3" role="status" aria-live="polite">
                <div className="flex items-center gap-2">
                  <span className={`w-2.5 h-2.5 rounded-full ${status === 'paused' ? 'bg-amber-400' : 'bg-red-500 animate-pulse'}`} aria-hidden />
                  <span className="font-mono text-base font-bold text-white" aria-label={`Elapsed ${formatElapsed(recorder.elapsedMs)}`}>
                    {formatElapsed(recorder.elapsedMs)}
                  </span>
                  <span className="text-xs text-slate-300">{status === 'paused' ? 'Paused' : 'Recording'}</span>
                </div>
                <span className="text-xs text-slate-300 font-mono">
                  {formatBytes(recorder.bytesWritten)} &middot; {sinkLabel(recorder.sink)}
                </span>
              </div>
            )}

            {recorder.error && (
              <div role="alert" className="flex items-start gap-2 bg-red-950/40 border border-red-900/60 rounded-xl p-3 text-xs text-red-200">
                <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" aria-hidden />
                <span>{recorder.error.message}</span>
              </div>
            )}

            <fieldset disabled={active || busy} className="space-y-4 disabled:opacity-60">
              <div>
                <legend className="font-semibold text-slate-300 mb-1.5 text-sm">Recording mode</legend>
                <div role="radiogroup" aria-label="Recording mode" className="space-y-1.5">
                  {MODES.map((m) => (
                    <label key={m.id} className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer ${mode === m.id ? 'border-cyan-600 bg-cyan-950/30' : 'border-slate-800 bg-slate-950 hover:border-slate-700'}`}>
                      <input type="radio" name="rec-mode" checked={mode === m.id} onChange={() => setMode(m.id)} className="mt-1 accent-cyan-500" />
                      <span>
                        <span className="block text-sm font-medium text-slate-100">{m.label}</span>
                        <span className="block text-xs text-slate-400">{m.hint}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="rec-preset" className="block font-semibold text-slate-300 mb-1.5 text-sm">Quality</label>
                <select
                  id="rec-preset"
                  value={preset}
                  onChange={(e) => setPreset(e.target.value as QualityPreset)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2.5 text-sm text-slate-200 focus:outline-none focus:border-cyan-500"
                >
                  {(Object.keys(PRESETS) as QualityPreset[]).map((id) => (
                    <option key={id} value={id}>
                      {PRESETS[id].label} (~{Math.round(estimateMbPerMin(id))} MB/min)
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-slate-400">{PRESETS[preset].description}</p>
              </div>

              <div className="space-y-2">
                <Toggle label="Burn in telestration markings" checked={burnIn && !rawMode && telestrationAvailable} disabled={rawMode || !telestrationAvailable} onChange={setBurnIn} />
                <Toggle label="Watermark (room ID | timestamp)" checked={watermark && !rawMode} disabled={rawMode} onChange={setWatermark} />
                {rawMode && <p className="text-xs text-slate-400">Raw mode passes the camera through untouched, so overlays are unavailable.</p>}
              </div>
            </fieldset>

            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs space-y-1.5" aria-live="polite">
              <div className="flex items-center gap-2 text-slate-300">
                <HardDrive className="w-4 h-4 text-cyan-400" aria-hidden />
                <span>
                  Estimated size: <span className="font-mono text-slate-100">~{mbPerMin.toFixed(0)} MB/min</span>
                  {free != null && minutesLeft != null && <> &middot; about {minutesLeft} min of space free</>}
                </span>
              </div>
              {storageEstimate?.lowSpace && (
                <div role="alert" className="flex items-start gap-2 text-amber-200 bg-amber-950/40 border border-amber-800/60 rounded-lg p-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden />
                  <span>Less than 500 MB of local storage is free ({formatBytes(free ?? 0)}). Free up space before a long procedure.</span>
                </div>
              )}
              <p className="text-slate-400">Saved only on this device. Nothing is uploaded.</p>
            </div>

            <div className="flex flex-wrap gap-2">
              {!active ? (
                <button
                  onClick={onStartClick}
                  disabled={busy}
                  className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400"
                >
                  <Circle className="w-4 h-4 fill-current" aria-hidden />
                  {status === 'preflight' ? 'Starting...' : status === 'finalizing' ? 'Saving...' : 'Start recording'}
                </button>
              ) : (
                <>
                  {status === 'paused' ? (
                    <button onClick={recorder.resume} className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400">
                      <Play className="w-4 h-4" aria-hidden /> Resume
                    </button>
                  ) : (
                    <button onClick={recorder.pause} className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold bg-amber-600 hover:bg-amber-500 text-white rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400">
                      <Pause className="w-4 h-4" aria-hidden /> Pause
                    </button>
                  )}
                  <button onClick={() => void recorder.stop()} className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold bg-slate-700 hover:bg-slate-600 text-white rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400">
                    <Square className="w-4 h-4" aria-hidden /> Stop &amp; Save
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function sinkLabel(s: string | null): string {
  if (s === 'filesystem') return 'Local Disk';
  if (s === 'opfs') return 'Browser storage (OPFS)';
  if (s === 'indexeddb') return 'Browser storage (IndexedDB)';
  return 'Local';
}

function Toggle({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className={`flex items-center justify-between gap-3 text-sm ${disabled ? 'opacity-50' : 'cursor-pointer'}`}>
      <span className="text-slate-200">{label}</span>
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="w-4 h-4 accent-cyan-500"
      />
    </label>
  );
}
