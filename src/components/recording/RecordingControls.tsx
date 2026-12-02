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
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onKeyDown={onKeyDown}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto bg-surface border border-line rounded-2xl shadow-2xl p-6 text-fg animate-popoverIn"
      >
        <div className="flex items-center justify-between pb-3 mb-4 border-b border-line">
          <div className="flex items-center gap-2">
            <Circle className={`w-4 h-4 ${active ? 'text-danger fill-danger live-pulse' : 'text-danger'}`} aria-hidden />
            <h3 id={titleId} className="text-base font-semibold text-fg">Local Recording</h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Close recording panel"
            className="p-1.5 text-fg-muted hover:text-fg hover:bg-elevated rounded-lg transition active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          >
            <X className="w-4 h-4" aria-hidden />
          </button>
        </div>

        {showConsent ? (
          <div className="space-y-4 text-sm" role="alertdialog" aria-describedby="rec-consent-desc">
            <div className="flex items-start gap-3 bg-accent-soft border border-accent/25 rounded-xl p-4">
              <ShieldCheck className="w-5 h-5 text-accent shrink-0 mt-0.5" aria-hidden />
              <p id="rec-consent-desc" className="text-fg text-sm leading-relaxed">
                {participantName ? `${participantName}, you` : 'You'} are about to record this clinical session (video and audio of all
                participants). The file is saved only on this device and is never uploaded. Confirm that the patient and all
                participants have consented to this recording.
              </p>
            </div>
            <label className="flex items-center gap-2 text-sm text-fg-muted cursor-pointer">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="w-4 h-4 accent-[rgb(var(--accent))]" />
              Don&apos;t ask again for this session
            </label>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowConsent(false)}
                className="px-4 py-2.5 text-sm text-fg bg-elevated hover:bg-sunken border border-line rounded-lg transition active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                Cancel
              </button>
              <button
                onClick={confirmConsent}
                aria-label="Confirm patient consent and start recording"
                className="px-4 py-2.5 text-sm font-medium bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded-lg transition active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                Confirm &amp; start recording
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4 text-sm">
            {active && (
              <div className="flex items-center justify-between bg-danger-soft border border-danger/30 rounded-xl px-4 py-3" role="status" aria-live="polite">
                <div className="flex items-center gap-2">
                  <span className={`w-2.5 h-2.5 rounded-full ${status === 'paused' ? 'bg-warning' : 'bg-danger live-pulse'}`} aria-hidden />
                  <span className="font-mono clinical-nums text-base font-bold text-fg" aria-label={`Elapsed ${formatElapsed(recorder.elapsedMs)}`}>
                    {formatElapsed(recorder.elapsedMs)}
                  </span>
                  <span className="text-xs text-fg-muted">{status === 'paused' ? 'Paused' : 'Recording'}</span>
                </div>
                <span className="text-xs text-fg-muted font-mono clinical-nums">
                  {formatBytes(recorder.bytesWritten)} &middot; {sinkLabel(recorder.sink)}
                </span>
              </div>
            )}

            {recorder.error && (
              <div role="alert" className="flex items-start gap-2 bg-danger-soft border border-danger/30 rounded-xl p-3 text-xs text-danger">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden />
                <span>{recorder.error.message}</span>
              </div>
            )}

            <fieldset disabled={active || busy} className="space-y-4 disabled:opacity-60">
              <div>
                <legend className="font-medium text-fg mb-1.5 text-sm">Recording mode</legend>
                <div role="radiogroup" aria-label="Recording mode" className="space-y-1.5">
                  {MODES.map((m) => (
                    <label key={m.id} className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition ${mode === m.id ? 'border-accent/60 bg-accent-soft/40' : 'border-line bg-sunken/40 hover:bg-elevated/50'}`}>
                      <input type="radio" name="rec-mode" checked={mode === m.id} onChange={() => setMode(m.id)} className="mt-1 accent-[rgb(var(--accent))]" />
                      <span>
                        <span className="block text-sm font-medium text-fg">{m.label}</span>
                        <span className="block text-xs text-fg-muted">{m.hint}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="rec-preset" className="block font-medium text-fg mb-1.5 text-sm">Quality</label>
                <select
                  id="rec-preset"
                  value={preset}
                  onChange={(e) => setPreset(e.target.value as QualityPreset)}
                  className="w-full bg-sunken border border-line rounded-lg p-2.5 text-sm text-fg focus:outline-none focus:border-accent"
                >
                  {(Object.keys(PRESETS) as QualityPreset[]).map((id) => (
                    <option key={id} value={id}>
                      {PRESETS[id].label} (~{Math.round(estimateMbPerMin(id))} MB/min)
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-fg-muted">{PRESETS[preset].description}</p>
              </div>

              <div className="space-y-2">
                <Toggle label="Burn in telestration markings" checked={burnIn && !rawMode && telestrationAvailable} disabled={rawMode || !telestrationAvailable} onChange={setBurnIn} />
                <Toggle label="Watermark (room ID | timestamp)" checked={watermark && !rawMode} disabled={rawMode} onChange={setWatermark} />
                {rawMode && <p className="text-xs text-fg-muted">Raw mode passes the camera through untouched, so overlays are unavailable.</p>}
              </div>
            </fieldset>

            <div className="bg-sunken/60 border border-line rounded-xl p-3.5 text-xs space-y-1.5" aria-live="polite">
              <div className="flex items-center gap-2 text-fg">
                <HardDrive className="w-4 h-4 text-accent" aria-hidden />
                <span>
                  Estimated size: <span className="font-mono clinical-nums text-fg font-medium">~{mbPerMin.toFixed(0)} MB/min</span>
                  {free != null && minutesLeft != null && <> &middot; about {minutesLeft} min of space free</>}
                </span>
              </div>
              {storageEstimate?.lowSpace && (
                <div role="alert" className="flex items-start gap-2 text-warning bg-warning-soft border border-warning/30 rounded-lg p-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden />
                  <span>Less than 500 MB of local storage is free ({formatBytes(free ?? 0)}). Free up space before a long procedure.</span>
                </div>
              )}
              <p className="text-fg-muted">Saved only on this device. Nothing is uploaded.</p>
            </div>

            <div className="flex flex-wrap gap-2">
              {!active ? (
                <button
                  onClick={onStartClick}
                  disabled={busy}
                  className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-50 text-white rounded-lg transition active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <Circle className="w-4 h-4 fill-current" aria-hidden />
                  {status === 'preflight' ? 'Starting...' : status === 'finalizing' ? 'Saving...' : 'Start recording'}
                </button>
              ) : (
                <>
                  {status === 'paused' ? (
                    <button onClick={recorder.resume} className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium bg-accent hover:bg-accent-hover text-accent-fg rounded-lg transition active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                      <Play className="w-4 h-4" aria-hidden /> Resume
                    </button>
                  ) : (
                    <button onClick={recorder.pause} className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium bg-warning hover:bg-warning/90 text-white rounded-lg transition active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                      <Pause className="w-4 h-4" aria-hidden /> Pause
                    </button>
                  )}
                  <button onClick={() => void recorder.stop()} className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium bg-elevated hover:bg-sunken border border-line text-fg rounded-lg transition active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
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
