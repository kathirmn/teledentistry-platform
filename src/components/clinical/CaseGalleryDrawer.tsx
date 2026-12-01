'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { FreezeFramePayload, ChatMessage, Participant } from '@/lib/webrtc-types';
import { exportCasePdf, downloadBytes, downloadBlob } from '@/lib/pdf-export';
import { renderAnnotatedImage } from '@/lib/annotation-render';
import {
  CASE_FIELD_LIMITS,
  CaseDetails,
  EMPTY_CASE_DETAILS,
  formatDuration,
  validatePatientAlias,
} from '@/lib/persistence/case-details';
import { usePreference } from '@/lib/persistence/prefs';
import { Odontogram } from './Odontogram';
import {
  FileText,
  Download,
  Trash2,
  X,
  Tag,
  Clock,
  Maximize2,
  FileCheck,
  AlertTriangle,
} from 'lucide-react';

interface CaseGalleryDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  snapshots: FreezeFramePayload[];
  onDeleteSnapshot: (id: string) => void;
  onSelectSnapshotToAnnotate: (snapshot: FreezeFramePayload) => void;
  roomId: string;
  dentistName: string;
  consultants: Participant[];
  chatMessages: ChatMessage[];
  /** Controlled case metadata (from useCasePersistence). If omitted the drawer keeps its own in-memory copy. */
  caseDetails?: CaseDetails;
  /** Receives the full next CaseDetails on every edit. */
  onCaseDetailsChange?: (next: CaseDetails) => void;
  /** Epoch ms the session started (useCasePersistence.sessionStartedAt). Defaults to the first snapshot / now. */
  sessionStartedAt?: number;
  /** If set the duration is frozen at this time instead of ticking. */
  sessionEndedAt?: number;
  /** "End & Clear Case": integrator should call useCasePersistence().clear() and leave/reset. */
  onEndAndClearCase?: () => void | Promise<void>;
  /** Fired after a PDF was generated + downloaded (for audit logging). */
  onPdfExported?: (info: { fileName: string; bytes: number }) => void;
  /** Warns the user that nothing is saved across refresh. */
  persistenceAvailable?: boolean;
}

type Confirm = { kind: 'delete'; snap: FreezeFramePayload } | { kind: 'clear' } | null;

function AnnotatedThumb({ snap }: { snap: FreezeFramePayload }) {
  const hasMarks = (snap.annotations?.strokes.length ?? 0) + (snap.annotations?.badges.length ?? 0) > 0;
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!hasMarks) {
      setUrl(null);
      return;
    }
    let revoked = false;
    let objectUrl: string | null = null;
    renderAnnotatedImage(snap, { maxDimension: 640, quality: 0.8 })
      .then((b) => {
        if (revoked) return;
        objectUrl = URL.createObjectURL(b);
        setUrl(objectUrl);
      })
      .catch(() => setUrl(null));
    return () => {
      revoked = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [snap, hasMarks]);
  return (
    <img
      src={url ?? snap.dataUrl}
      alt={`${snap.feedType} snapshot${hasMarks ? ' with annotations' : ''}`}
      className="w-full h-full object-cover group-hover:scale-105 transition duration-200"
    />
  );
}

const FIELD_CLS =
  'w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100 mt-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 text-sm';
const LABEL_CLS = 'text-xs font-semibold text-slate-300';

export function CaseGalleryDrawer({
  isOpen,
  onClose,
  snapshots,
  onDeleteSnapshot,
  onSelectSnapshotToAnnotate,
  roomId,
  dentistName,
  consultants,
  chatMessages,
  caseDetails,
  onCaseDetailsChange,
  sessionStartedAt,
  sessionEndedAt,
  onEndAndClearCase,
  onPdfExported,
  persistenceAvailable = true,
}: CaseGalleryDrawerProps) {
  const [localDetails, setLocalDetails] = useState<CaseDetails>(EMPTY_CASE_DETAILS);
  const details = caseDetails ?? localDetails;
  const [isExporting, setIsExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [now, setNow] = useState(() => Date.now());
  const [toothSystem, setToothSystem] = usePreference('toothSystem');

  useEffect(() => {
    if (!isOpen || sessionEndedAt) return;
    const t = setInterval(() => setNow(Date.now()), 15_000);
    setNow(Date.now());
    return () => clearInterval(t);
  }, [isOpen, sessionEndedAt]);

  const startedAt = sessionStartedAt ?? (snapshots[0]?.timestamp ?? now);
  const endedAt = sessionEndedAt ?? now;
  const duration = formatDuration(endedAt - startedAt);
  const alias = useMemo(() => validatePatientAlias(details.patientAlias), [details.patientAlias]);

  const timeline = useMemo(() => {
    const items: Array<{ at: number; label: string }> = [{ at: startedAt, label: 'Session started' }];
    snapshots.forEach((s, i) => {
      const marks = (s.annotations?.strokes.length ?? 0) + (s.annotations?.badges.length ?? 0);
      items.push({
        at: s.timestamp,
        label: `Snapshot ${i + 1} (${s.feedType}) by ${s.capturedBy?.name || 'unknown'}${marks ? `, ${marks} mark${marks === 1 ? '' : 's'}` : ''}`,
      });
    });
    if (chatMessages.length > 0) {
      const first = Math.min(...chatMessages.map((m) => m.timestamp));
      items.push({ at: first, label: `Chat started (${chatMessages.length} message${chatMessages.length === 1 ? '' : 's'} total)` });
    }
    return items.sort((a, b) => a.at - b.at);
  }, [startedAt, snapshots, chatMessages]);

  if (!isOpen) return null;

  const update = (patch: Partial<CaseDetails>) => {
    const next = { ...details, ...patch };
    if (!caseDetails) setLocalDetails(next);
    onCaseDetailsChange?.(next);
  };

  const field = (key: keyof CaseDetails, label: string, rows = 2) => (
    <div>
      <label htmlFor={`case-${key}`} className={LABEL_CLS}>{label}</label>
      <textarea
        id={`case-${key}`}
        rows={rows}
        maxLength={CASE_FIELD_LIMITS[key]}
        value={details[key]}
        onChange={(e) => update({ [key]: e.target.value })}
        className={`${FIELD_CLS} resize-y`}
      />
    </div>
  );

  const handleExportPdf = async () => {
    if (alias.level === 'error') {
      setError(alias.message);
      return;
    }
    setError(null);
    setIsExporting(true);
    try {
      const participants = [
        { name: dentistName, role: 'junior-dentist' as const },
        ...consultants,
      ];
      const { fileName, bytes } = await exportCasePdf({
        roomId,
        caseDetails: details,
        snapshots,
        chatMessages,
        participants,
        sessionStartedAt: startedAt,
        sessionEndedAt,
      });
      downloadBytes(fileName, bytes);
      onPdfExported?.({ fileName, bytes: bytes.byteLength });
    } catch (err) {
      console.error('Failed to generate PDF report:', err);
      setError('Could not generate the PDF. Try again or remove very large snapshots.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadPng = async (snap: FreezeFramePayload) => {
    try {
      const blob = await renderAnnotatedImage(snap, { type: 'image/png' });
      downloadBlob(`Dental_${snap.feedType}_${snap.id}_annotated.png`, blob);
    } catch (err) {
      console.error('PNG export failed', err);
      setError('Could not render the annotated image.');
    }
  };

  const runConfirm = async () => {
    const c = confirm;
    setConfirm(null);
    if (!c) return;
    if (c.kind === 'delete') onDeleteSnapshot(c.snap.id);
    else await onEndAndClearCase?.();
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-sm animate-fadeIn">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Case documentation gallery"
        className="relative w-full max-w-md h-full bg-slate-900 border-l border-slate-800 shadow-2xl flex flex-col text-slate-100"
      >
        <div className="flex items-center justify-between px-5 py-4 bg-slate-950 border-b border-slate-800">
          <div className="flex items-center gap-2">
            <FileText className="w-5 h-5 text-cyan-400" aria-hidden="true" />
            <h3 className="text-sm font-bold text-white tracking-wide uppercase">Case Documentation ({snapshots.length})</h3>
          </div>
          <button type="button" onClick={onClose} aria-label="Close case gallery" className="p-1 rounded-lg text-slate-300 hover:text-white transition focus-visible:ring-2 focus-visible:ring-cyan-400">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          {/* Case details */}
          <div className="p-4 bg-slate-950/40 border-b border-slate-800 space-y-2.5">
            {!persistenceAvailable && (
              <p role="status" className="flex items-start gap-1.5 text-xs text-amber-300">
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" /> Local storage is unavailable (private window?). This case is lost if you refresh.
              </p>
            )}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="case-patientAlias" className={LABEL_CLS}>Patient alias (pseudonym)</label>
                <input
                  id="case-patientAlias"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={CASE_FIELD_LIMITS.patientAlias}
                  value={details.patientAlias}
                  placeholder="e.g. CASE-A17"
                  aria-invalid={alias.level === 'error'}
                  aria-describedby="alias-hint"
                  onChange={(e) => update({ patientAlias: e.target.value })}
                  className={`${FIELD_CLS} font-mono`}
                />
              </div>
              <div>
                <label htmlFor="case-clinicName" className={LABEL_CLS}>Clinic / unit</label>
                <input
                  id="case-clinicName"
                  type="text"
                  maxLength={CASE_FIELD_LIMITS.clinicName}
                  value={details.clinicName}
                  onChange={(e) => update({ clinicName: e.target.value })}
                  className={FIELD_CLS}
                />
              </div>
            </div>
            <p id="alias-hint" className={`text-xs ${alias.level === 'error' ? 'text-rose-300' : alias.level === 'warn' ? 'text-amber-300' : 'text-slate-400'}`}>
              {alias.message || 'Use a pseudonym or case code. Do not enter the patient’s real name, phone or ID.'}
            </p>

            {field('chiefComplaint', 'Chief complaint')}
            {field('provisionalDiagnosis', 'Provisional diagnosis')}
            {field('treatmentPlan', 'Recommended treatment plan', 3)}
            {field('followUp', 'Prescribed follow-up')}
            {field('notes', 'Additional notes', 2)}

            <div className="flex items-center justify-between text-xs text-slate-300 pt-1">
              <span>Session duration: <strong className="text-slate-100 font-mono">{duration}</strong></span>
              <span>Started {new Date(startedAt).toLocaleTimeString()}</span>
            </div>

            <button
              type="button"
              onClick={handleExportPdf}
              disabled={isExporting || snapshots.length === 0}
              className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-bold text-sm shadow-md transition focus-visible:ring-2 focus-visible:ring-white"
            >
              <FileCheck className="w-4 h-4" />
              {isExporting ? 'Compiling PDF...' : 'Export Case Summary PDF'}
            </button>
            {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
          </div>

          {/* Odontogram */}
          <div className="p-4 border-b border-slate-800">
            <Odontogram snapshots={snapshots} system={toothSystem} onSystemChange={setToothSystem} />
          </div>

          {/* Timeline */}
          <div className="p-4 border-b border-slate-800">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-300 mb-2">Timeline</h4>
            <ol className="space-y-1">
              {timeline.map((t, i) => (
                <li key={`${t.at}-${i}`} className="flex gap-2 text-xs text-slate-300">
                  <time className="font-mono text-slate-400 shrink-0" dateTime={new Date(t.at).toISOString()}>
                    {new Date(t.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                  </time>
                  <span>{t.label}</span>
                </li>
              ))}
            </ol>
          </div>

          {/* Snapshots */}
          <div className="p-4 space-y-3">
            {snapshots.length === 0 ? (
              <div className="flex flex-col items-center justify-center text-slate-400 text-center p-6">
                <FileText className="w-12 h-12 mb-2 opacity-30" aria-hidden="true" />
                <p className="text-xs font-semibold uppercase tracking-wider">No snapshots yet</p>
                <p className="text-xs text-slate-400 mt-1">
                  Click &ldquo;Snapshot / Freeze&rdquo; on any video feed or hit Spacebar to capture diagnostic stills.
                </p>
              </div>
            ) : (
              snapshots.map((snap, idx) => (
                <div key={snap.id} className="group relative bg-slate-950 border border-slate-800 rounded-xl overflow-hidden hover:border-cyan-500/50 transition shadow-md">
                  <button
                    type="button"
                    className="relative block w-full aspect-video bg-black cursor-pointer"
                    onClick={() => onSelectSnapshotToAnnotate(snap)}
                    aria-label={`Open snapshot ${idx + 1} (${snap.feedType}) to annotate`}
                  >
                    <AnnotatedThumb snap={snap} />
                    <span className="absolute top-2 left-2 bg-slate-900/80 backdrop-blur-md px-2 py-0.5 rounded text-xs font-bold text-cyan-300 border border-slate-700 uppercase">
                      {snap.feedType}
                    </span>
                    <span className="absolute inset-0 bg-cyan-500/10 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 flex items-center justify-center transition">
                      <span className="bg-slate-900/90 text-white text-xs px-2.5 py-1 rounded-md font-semibold flex items-center gap-1 shadow">
                        <Maximize2 className="w-3.5 h-3.5 text-cyan-400" /> Annotate / Inspect
                      </span>
                    </span>
                  </button>

                  <div className="p-3 flex items-center justify-between text-xs">
                    <div>
                      <div className="flex items-center gap-1 text-xs text-slate-300">
                        <Clock className="w-3 h-3" aria-hidden="true" />
                        <span>{new Date(snap.timestamp).toLocaleTimeString()}</span>
                      </div>
                      {snap.annotations?.badges && snap.annotations.badges.length > 0 && (
                        <div className="flex items-center gap-1 mt-1">
                          <Tag className="w-3 h-3 text-cyan-400" aria-hidden="true" />
                          <span className="text-xs text-slate-200 font-mono">
                            {snap.annotations.badges.map((b) => (b.toothNumber.startsWith('#') ? b.toothNumber : `#${b.toothNumber}`)).join(', ')}
                          </span>
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleDownloadPng(snap)}
                        title="Download annotated PNG"
                        aria-label={`Download annotated PNG of snapshot ${idx + 1}`}
                        className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-200 transition border border-slate-700 focus-visible:ring-2 focus-visible:ring-cyan-400"
                      >
                        <Download className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirm({ kind: 'delete', snap })}
                        title="Delete snapshot"
                        aria-label={`Delete snapshot ${idx + 1}`}
                        className="p-1.5 rounded-lg bg-rose-950/30 hover:bg-rose-900/60 text-rose-200 transition border border-rose-900/40 focus-visible:ring-2 focus-visible:ring-rose-400"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {onEndAndClearCase && (
          <div className="p-3 bg-slate-950 border-t border-slate-800">
            <button
              type="button"
              onClick={() => setConfirm({ kind: 'clear' })}
              className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-rose-950/50 hover:bg-rose-900/70 text-rose-100 border border-rose-900/60 font-semibold text-sm transition focus-visible:ring-2 focus-visible:ring-rose-400"
            >
              <Trash2 className="w-4 h-4" /> End &amp; Clear Case
            </button>
          </div>
        )}

        {confirm && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/70 p-4">
            <div role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-desc" className="w-full max-w-sm bg-slate-900 border border-slate-700 rounded-xl p-4 shadow-2xl">
              <h4 id="confirm-title" className="text-sm font-bold text-white">
                {confirm.kind === 'delete' ? 'Delete this snapshot?' : 'End & clear this case?'}
              </h4>
              <p id="confirm-desc" className="mt-1.5 text-sm text-slate-300">
                {confirm.kind === 'delete'
                  ? 'The image and its annotations are removed from this device. This cannot be undone.'
                  : 'All snapshots, annotations, chat and notes stored on this device for this case will be permanently deleted. Export the PDF first if you need a record.'}
              </p>
              <div className="mt-3 flex justify-end gap-2">
                <button type="button" autoFocus onClick={() => setConfirm(null)} className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-sm focus-visible:ring-2 focus-visible:ring-cyan-400">
                  Cancel
                </button>
                <button type="button" onClick={() => void runConfirm()} className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-sm font-semibold focus-visible:ring-2 focus-visible:ring-white">
                  {confirm.kind === 'delete' ? 'Delete' : 'End & Clear'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
