'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, m } from 'framer-motion';
import { SPRING_SNAPPY } from '@/lib/motion';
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
  caseDetails?: CaseDetails;
  onCaseDetailsChange?: (next: CaseDetails) => void;
  caseSyncedAt?: number | null;
  sessionStartedAt?: number;
  sessionEndedAt?: number;
  onEndAndClearCase?: () => void | Promise<void>;
  onPdfExported?: (info: { fileName: string; bytes: number }) => void;
  persistenceAvailable?: boolean;
  /** When true, renders directly inside WorkspaceDock without a backdrop or outer dialog shell. */
  embedded?: boolean;
  /** Strictly read-only observer mode: disables case note edits, delete/clear, and shows read-only snapshot preview. */
  readOnly?: boolean;
}

type Confirm = { kind: 'delete'; snap: FreezeFramePayload } | { kind: 'clear' } | null;
type CaseSubTab = 'notes' | 'odontogram' | 'snapshots';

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
  'w-full bg-canvas border border-line rounded-lg px-2.5 py-1.5 text-fg mt-1 focus:outline-none focus:border-accent text-xs';
const LABEL_CLS = 'text-xs font-semibold text-fg-muted';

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
  caseSyncedAt = null,
  sessionStartedAt,
  sessionEndedAt,
  onEndAndClearCase,
  onPdfExported,
  persistenceAvailable = true,
  embedded = false,
  readOnly = false,
}: CaseGalleryDrawerProps) {
  const [localDetails, setLocalDetails] = useState<CaseDetails>(EMPTY_CASE_DETAILS);
  const details = caseDetails ?? localDetails;
  const [subTab, setSubTab] = useState<CaseSubTab>('snapshots');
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

  if (!isOpen && !embedded) return null;

  const update = (patch: Partial<CaseDetails>) => {
    const next = { ...details, ...patch };
    if (!caseDetails) setLocalDetails(next);
    onCaseDetailsChange?.(next);
  };

  const field = (key: keyof CaseDetails, label: string, rows = 2, placeholder = '') => (
    <div>
      <label htmlFor={`case-${key}`} className={LABEL_CLS}>
        {label}
      </label>
      <textarea
        id={`case-${key}`}
        rows={rows}
        maxLength={CASE_FIELD_LIMITS[key]}
        placeholder={readOnly ? '—' : placeholder}
        value={details[key]}
        readOnly={readOnly}
        onChange={(e) => { if (!readOnly) update({ [key]: e.target.value }); }}
        className={`${FIELD_CLS} resize-y ${readOnly ? 'opacity-80 cursor-default' : ''}`}
      />
    </div>
  );

  const handleExportPdf = async () => {
    if (alias.level === 'error') {
      setError(alias.message);
      setSubTab('notes');
      return;
    }
    setError(null);
    setIsExporting(true);
    try {
      const participants = [{ name: dentistName, role: 'junior-dentist' as const }, ...consultants];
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

  const body = (
    <div aria-label="Case documentation gallery" className="relative flex-1 h-full min-h-0 flex flex-col bg-surface text-fg">
      {!embedded && (
        <div className="flex items-center justify-between px-4 py-3 bg-canvas border-b border-line shrink-0">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-accent" aria-hidden="true" />
            <h3 className="text-xs font-bold text-fg tracking-wide uppercase">Case Documentation ({snapshots.length})</h3>
            {caseSyncedAt && (
              <span className="px-1.5 py-0.5 rounded-full bg-success-soft text-success text-[10px] font-semibold">
                Synced
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close case gallery"
            className="p-1.5 rounded-lg text-fg-muted hover:text-fg hover:bg-elevated transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Sub-tabs: Notes | Odontogram | Snapshots */}
      <div className="px-3 pt-2.5 pb-2 border-b border-line shrink-0 bg-surface">
        <div role="tablist" aria-label="Case sections" className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-elevated border border-line">
          {(
            [
              { id: 'notes', label: 'Notes' },
              { id: 'odontogram', label: 'Odontogram' },
              { id: 'snapshots', label: `Snapshots (${snapshots.length})` },
            ] as const
          ).map((t) => {
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSubTab(t.id)}
                className={`relative h-8 px-2 rounded-lg text-xs font-semibold transition-colors duration-150 active:scale-[0.97] cursor-pointer truncate ${
                  active ? 'text-fg' : 'text-fg-muted hover:text-fg'
                }`}
              >
                {active && (
                  <m.span
                    layoutId="case-subtab-pill"
                    transition={SPRING_SNAPPY}
                    className="absolute inset-0 rounded-lg bg-surface shadow-sm border border-line"
                    aria-hidden
                  />
                )}
                <span className="relative z-10">{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3.5 pb-8 space-y-3">
        {!persistenceAvailable && (
          <p role="status" className="flex items-start gap-1.5 text-xs text-warning bg-warning-soft border border-warning/40 rounded-lg p-2.5">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> Local storage is unavailable (private window?). This case is lost if you refresh.
          </p>
        )}

        {subTab === 'notes' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="case-patientAlias" className={LABEL_CLS}>
                  Patient alias
                </label>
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
                <label htmlFor="case-clinicName" className={LABEL_CLS}>
                  Clinic / unit
                </label>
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
            <p id="alias-hint" className={`text-xs ${alias.level === 'error' ? 'text-danger' : alias.level === 'warn' ? 'text-warning' : 'text-fg-subtle'}`}>
              {alias.message || 'Use a pseudonym or case code. Do not enter the patient’s real name, phone or ID.'}
            </p>

            {field('chiefComplaint', 'Chief complaint', 2, 'e.g. Sharp pain on lower right molar (#46) with cold')}
            {field('provisionalDiagnosis', 'Provisional diagnosis', 2, 'e.g. Deep occlusal caries, reversible pulpitis')}
            {field('treatmentPlan', 'Recommended treatment plan', 3, 'e.g. Excavation, GI base, composite restoration')}
            {field('followUp', 'Prescribed follow-up', 2, 'e.g. Review in 2 weeks or sooner if pain worsens')}
            {field('notes', 'Additional notes', 2, 'Additional clinical observations or referrals...')}

            <div className="flex items-center justify-between text-xs text-fg-muted pt-2 border-t border-line">
              <span>
                Duration: <strong className="text-fg font-mono clinical-nums">{duration}</strong>
              </span>
              <span>Started {new Date(startedAt).toLocaleTimeString()}</span>
            </div>

            <div className="pt-2 border-t border-line">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-fg-muted mb-2">Timeline</h4>
              <ol className="space-y-1">
                {timeline.map((t, i) => (
                  <li key={`${t.at}-${i}`} className="flex gap-2 text-xs text-fg-muted">
                    <time className="font-mono text-fg-subtle shrink-0 clinical-nums" dateTime={new Date(t.at).toISOString()}>
                      {new Date(t.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </time>
                    <span>{t.label}</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        )}

        {subTab === 'odontogram' && (
          <Odontogram snapshots={snapshots} system={toothSystem} onSystemChange={setToothSystem} />
        )}

        {subTab === 'snapshots' && (
          <div className="space-y-3">
            {snapshots.length === 0 ? (
              <div className="flex flex-col items-center justify-center text-fg-muted text-center py-10 px-4">
                <FileText className="w-10 h-10 mb-2 text-fg-subtle" aria-hidden="true" />
                <p className="text-xs font-semibold uppercase tracking-wider text-fg">No snapshots yet</p>
                <p className="text-xs text-fg-muted mt-1">
                  Click &ldquo;Freeze&rdquo; in the bottom dock or press Spacebar to capture diagnostic stills.
                </p>
              </div>
            ) : (
              snapshots.map((snap, idx) => (
                <div key={snap.id} className="group relative bg-elevated border border-line rounded-xl overflow-hidden hover:border-accent/60 transition">
                  <button
                    type="button"
                    className="relative block w-full aspect-video bg-black cursor-pointer"
                    onClick={() => onSelectSnapshotToAnnotate(snap)}
                    aria-label={`Open snapshot ${idx + 1} (${snap.feedType}) to annotate`}
                  >
                    <AnnotatedThumb snap={snap} />
                    <span className="absolute top-2 left-2 bg-media-scrim/80 backdrop-blur-md px-2 py-0.5 rounded text-xs font-bold text-media-fg border border-media-border/20 uppercase">
                      {snap.feedType}
                    </span>
                    <span className="absolute inset-0 bg-accent/10 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 flex items-center justify-center transition">
                      <span className="bg-media-scrim/90 text-media-fg text-xs px-2.5 py-1 rounded-md font-semibold flex items-center gap-1 shadow">
                        <Maximize2 className="w-3.5 h-3.5" /> Annotate / Inspect
                      </span>
                    </span>
                  </button>

                  <div className="p-2.5 flex items-center justify-between text-xs">
                    <div>
                      <div className="flex items-center gap-1 text-xs text-fg-muted font-mono clinical-nums">
                        <Clock className="w-3 h-3" aria-hidden="true" />
                        <span>{new Date(snap.timestamp).toLocaleTimeString()}</span>
                      </div>
                      {snap.annotations?.badges && snap.annotations.badges.length > 0 && (
                        <div className="flex items-center gap-1 mt-1">
                          <Tag className="w-3 h-3 text-accent" aria-hidden="true" />
                          <span className="text-xs text-fg font-mono">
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
                        className="p-2 rounded-lg bg-surface hover:bg-sunken text-fg transition border border-line cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      {!readOnly && (
                        <button
                          type="button"
                          onClick={() => setConfirm({ kind: 'delete', snap })}
                          title="Delete snapshot"
                          aria-label={`Delete snapshot ${idx + 1}`}
                          className="p-2 rounded-lg bg-danger-soft hover:bg-danger/20 text-danger transition border border-danger/40 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Non-clipping Sticky Footer: Export PDF + Clear Case side-by-side */}
      <div className="shrink-0 border-t border-line bg-surface p-3 space-y-2">
        {error && (
          <p role="alert" className="text-xs font-medium text-danger">
            {error}
          </p>
        )}
        {(() => {
          const hasCaseNotes = Object.values(details).some((v) => typeof v === 'string' && v.trim().length > 0);
          const canExportPdf = snapshots.length > 0 || hasCaseNotes;
          return (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportPdf}
            disabled={isExporting || !canExportPdf}
            title={!canExportPdf ? 'Add notes, tooth findings, or a snapshot to export' : undefined}
            aria-label="Export Case Summary PDF"
            className={`flex-1 min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl font-semibold text-xs transition-all duration-150 ${
              isExporting || !canExportPdf
                ? 'bg-elevated text-fg-muted border border-line cursor-not-allowed'
                : 'bg-accent hover:bg-accent-hover text-accent-fg active:scale-[0.97] cursor-pointer'
            }`}
          >
            <FileCheck className="w-4 h-4 shrink-0" />
            <span>{isExporting ? 'Compiling PDF...' : 'Export PDF'}</span>
          </button>

          {!readOnly && onEndAndClearCase && (
            <button
              type="button"
              onClick={() => setConfirm({ kind: 'clear' })}
              className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-danger-soft hover:bg-danger/20 text-danger border border-danger/40 font-semibold text-xs transition cursor-pointer shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear Case</span>
            </button>
          )}
        </div>
          );
        })()}
      </div>

      {confirm && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/70 p-4">
          <div role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-desc" className="w-full max-w-sm bg-surface border border-line rounded-xl p-4 shadow-2xl">
            <h4 id="confirm-title" className="text-sm font-bold text-fg">
              {confirm.kind === 'delete' ? 'Delete this snapshot?' : 'End & clear this case?'}
            </h4>
            <p id="confirm-desc" className="mt-1.5 text-xs text-fg-muted leading-relaxed">
              {confirm.kind === 'delete'
                ? 'The image and its annotations are removed from this device. This cannot be undone.'
                : 'All snapshots, annotations, chat and notes stored on this device for this case will be permanently deleted. Export the PDF first if you need a record.'}
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                autoFocus
                onClick={() => setConfirm(null)}
                className="px-3 py-1.5 rounded-lg bg-elevated hover:bg-sunken border border-line text-fg text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void runConfirm()}
                className="px-3 py-1.5 rounded-lg bg-danger text-white text-xs font-semibold cursor-pointer"
              >
                {confirm.kind === 'delete' ? 'Delete' : 'End & Clear'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  if (embedded) return body;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-sm animate-fadeIn">
      <div role="dialog" aria-modal="true" aria-label="Case documentation gallery" className="relative w-full max-w-md h-full flex flex-col shadow-2xl border-l border-line">
        {body}
      </div>
    </div>
  );
}
