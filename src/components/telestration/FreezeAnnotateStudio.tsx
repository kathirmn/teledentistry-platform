'use client';

import React, { useRef, useState, useEffect, useCallback } from 'react';
import { m } from 'framer-motion';
import { SPRING_PANEL, SPRING_SNAPPY } from '@/lib/motion';
import {
  FreezeFramePayload,
  TelestrationStroke,
  DentalBadge,
  NormalizedPoint,
  ParticipantRole,
} from '@/lib/webrtc-types';
import { ToothBadgeTool } from './ToothBadgeTool';
import { ToothInfo, DENTAL_TEETH } from '@/lib/dental-constants';
import {
  AnnotationHistory,
  EMPTY_HISTORY,
  AnnotationOp,
  clamp01,
  drawAnnotations,
  drawStroke,
  importImageFile,
  newAnnotationId,
  pushOp,
  redo as redoHistory,
  undo as undoHistory,
} from '@/lib/annotation-render';
import { usePreference } from '@/lib/persistence/prefs';
import {
  Pen,
  MoveRight,
  Circle,
  Square,
  Tag,
  Type,
  Undo2,
  Redo2,
  Trash2,
  Save,
  X,
  ImagePlus,
  MousePointer2,
  PanelRight,
} from 'lucide-react';

interface FreezeAnnotateStudioProps {
  snapshot: FreezeFramePayload;
  currentUserRole: ParticipantRole;
  currentUserId: string;
  currentUserName: string;
  onClose: () => void;
  onSaveToGallery: (annotatedSnapshot: FreezeFramePayload) => void;
  isDraft?: boolean;
  onDiscard?: () => void;
  onBroadcastAnnotationUpdate?: (update: {
    snapshotId: string;
    strokes: TelestrationStroke[];
    badges: DentalBadge[];
  }) => void;
  externalUpdate?: {
    snapshotId: string;
    strokes: TelestrationStroke[];
    badges: DentalBadge[];
  } | null;
  /**
   * When provided, shows an "Import X-ray" button + drag-and-drop. Receives a fresh FreezeFramePayload
   * (clean image, no annotations) that the integrator should push through the normal snapshot pipeline
   * (add to gallery, open in studio, share with peers).
   */
  onImportImage?: (payload: FreezeFramePayload) => void;
  readOnly?: boolean;
}

type Tool = 'pointer' | 'pen' | 'arrow' | 'circle' | 'rectangle' | 'badge' | 'text';

export function FreezeAnnotateStudio({
  snapshot,
  currentUserRole,
  currentUserId,
  currentUserName,
  onClose,
  onSaveToGallery,
  isDraft = false,
  onDiscard,
  onBroadcastAnnotationUpdate,
  externalUpdate,
  onImportImage,
  readOnly = false,
}: FreezeAnnotateStudioProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [activeTool, setActiveTool] = useState<Tool>('arrow');
  const [activeColor, setActiveColor] = useState<string>('#06b6d4');
  const [strokeWidth, setStrokeWidth] = useState<number>(3);
  const [strokes, setStrokes] = useState<TelestrationStroke[]>(snapshot.annotations?.strokes || []);
  const [badges, setBadges] = useState<DentalBadge[]>(snapshot.annotations?.badges || []);
  const [history, setHistory] = useState<AnnotationHistory>(EMPTY_HISTORY);

  const [zoom, setZoom] = useState<1 | 1.5 | 2>(1);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [badgeSystem, setBadgeSystem] = usePreference('toothSystem');
  const [selectedTooth, setSelectedTooth] = useState<ToothInfo | null>(DENTAL_TEETH[4]);
  const [selectedTag, setSelectedTag] = useState<string>('Caries / Decay');

  const isDrawingRef = useRef(false);
  const startPointRef = useRef<NormalizedPoint | null>(null);
  const currentPointsRef = useRef<NormalizedPoint[]>([]);

  const [textPromptPos, setTextPromptPos] = useState<NormalizedPoint | null>(null);
  const [textValue, setTextValue] = useState('');
  const [isDragOver, setIsDragOver] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  // Latest state for handlers that must not go stale (keyboard shortcuts, pointer events)
  const stateRef = useRef({ strokes, badges, history });
  stateRef.current = { strokes, badges, history };
  const liveRef = useRef({ activeTool, activeColor, strokeWidth, badgeSystem, selectedTooth, selectedTag });
  liveRef.current = { activeTool, activeColor, strokeWidth, badgeSystem, selectedTooth, selectedTag };

  // Peer updates replace the state; our local undo history stays valid because ops are id-based.
  useEffect(() => {
    if (externalUpdate && externalUpdate.snapshotId === snapshot.id) {
      setStrokes(externalUpdate.strokes);
      setBadges(externalUpdate.badges);
    }
  }, [externalUpdate, snapshot.id]);

  const redrawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imageRef.current;
    if (!canvas || !img) return;

    const w = Math.max(1, Math.round(img.clientWidth));
    const h = Math.max(1, Math.round(img.clientHeight));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    canvas.style.left = `${img.offsetLeft}px`;
    canvas.style.top = `${img.offsetTop}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    drawAnnotations(ctx, w, h, strokes, badges, { scale: 1, showAuthors: true });

    // live preview of the shape being drawn
    const pts = currentPointsRef.current;
    if (isDrawingRef.current && pts.length > 0) {
      const l = liveRef.current;
      drawStroke(
        ctx,
        {
          id: 'preview', tool: l.activeTool === 'badge' || l.activeTool === 'text' || l.activeTool === 'pointer' ? 'pen' : l.activeTool,
          color: l.activeColor, width: l.strokeWidth, points: pts, feedType: snapshot.feedType,
          authorId: currentUserId, authorName: '', authorRole: currentUserRole, timestamp: 0,
        },
        w, h, { scale: 1 },
      );
    }
  }, [strokes, badges, snapshot.feedType, currentUserId, currentUserRole]);

  useEffect(() => {
    redrawCanvas();
    window.addEventListener('resize', redrawCanvas);
    return () => window.removeEventListener('resize', redrawCanvas);
  }, [redrawCanvas]);

  const emitUpdate = useCallback(
    (newStrokes: TelestrationStroke[], newBadges: DentalBadge[]) => {
      onBroadcastAnnotationUpdate?.({ snapshotId: snapshot.id, strokes: newStrokes, badges: newBadges });
    },
    [onBroadcastAnnotationUpdate, snapshot.id],
  );

  /** Applies a local action: updates state, records it for undo, syncs the full state to peers. */
  const commit = useCallback(
    (op: AnnotationOp, nextStrokes: TelestrationStroke[], nextBadges: DentalBadge[]) => {
      setStrokes(nextStrokes);
      setBadges(nextBadges);
      setHistory((h) => pushOp(h, op));
      emitUpdate(nextStrokes, nextBadges);
    },
    [emitUpdate],
  );

  const doUndo = useCallback(() => {
    const { strokes: s, badges: b, history: h } = stateRef.current;
    const res = undoHistory(h, { strokes: s, badges: b });
    if (!res) return;
    setHistory(res.history);
    setStrokes(res.state.strokes);
    setBadges(res.state.badges);
    emitUpdate(res.state.strokes, res.state.badges);
  }, [emitUpdate]);

  const doRedo = useCallback(() => {
    const { strokes: s, badges: b, history: h } = stateRef.current;
    const res = redoHistory(h, { strokes: s, badges: b });
    if (!res) return;
    setHistory(res.history);
    setStrokes(res.state.strokes);
    setBadges(res.state.badges);
    emitUpdate(res.state.strokes, res.state.badges);
  }, [emitUpdate]);

  // Keyboard shortcuts: Ctrl/Cmd+Z undo, Ctrl+Y / Ctrl/Cmd+Shift+Z redo, Esc closes the text prompt (or the studio)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      if (e.key === 'Escape' && textPromptPos) {
        setTextPromptPos(null);
        setTextValue('');
        return;
      }
      if (e.key === 'Escape' && !typing) {
        onClose();
        return;
      }
      if (typing || !(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        doUndo();
      } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault();
        doRedo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doUndo, doRedo, textPromptPos, onClose]);

  const pointFromEvent = (e: React.PointerEvent): NormalizedPoint | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return { x: clamp01((e.clientX - rect.left) / rect.width), y: clamp01((e.clientY - rect.top) / rect.height) };
  };

  const authorFields = () => ({
    feedType: snapshot.feedType,
    authorId: currentUserId,
    authorName: currentUserName,
    authorRole: currentUserRole,
    timestamp: Date.now(),
  });

  const handlePointerDown = (e: React.PointerEvent) => {
    const p = pointFromEvent(e);
    if (!p) return;
    const l = liveRef.current;
    const { strokes: s, badges: b } = stateRef.current;

    if (l.activeTool === 'badge') {
      const newBadge: DentalBadge = {
        id: newAnnotationId('badge'),
        toothNumber: l.badgeSystem === 'FDI' ? l.selectedTooth?.fdi || '14' : `#${l.selectedTooth?.universal || '5'}`,
        system: l.badgeSystem,
        conditionTag: l.selectedTag,
        position: p,
        color: l.activeColor,
      };
      commit({ t: 'add-badge', badge: newBadge }, s, [...b, newBadge]);
      return;
    }
    if (l.activeTool === 'text') {
      setTextPromptPos(p);
      return;
    }
    isDrawingRef.current = true;
    startPointRef.current = p;
    currentPointsRef.current = [p];
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!isDrawingRef.current) return;
    const p = pointFromEvent(e);
    if (!p) return;
    if (liveRef.current.activeTool === 'pen') currentPointsRef.current.push(p);
    else currentPointsRef.current = [startPointRef.current!, p];
    redrawCanvas();
  };

  const finishStroke = () => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    const pts = currentPointsRef.current;
    currentPointsRef.current = [];
    const l = liveRef.current;
    // ignore accidental taps for shape tools (need a drag); a tap is fine for the pen as a dot
    if (pts.length === 0 || (l.activeTool !== 'pen' && pts.length < 2)) {
      redrawCanvas();
      return;
    }
    const stroke: TelestrationStroke = {
      id: newAnnotationId('stroke'),
      tool: l.activeTool as TelestrationStroke['tool'],
      color: l.activeColor,
      width: l.strokeWidth,
      points: [...pts],
      ...authorFields(),
    };
    const { strokes: s, badges: b } = stateRef.current;
    commit({ t: 'add-stroke', stroke }, [...s, stroke], b);
  };

  const handleAddText = () => {
    if (!textPromptPos || !textValue.trim()) return;
    const l = liveRef.current;
    const stroke: TelestrationStroke = {
      id: newAnnotationId('text'),
      tool: 'text',
      color: l.activeColor,
      width: l.strokeWidth,
      points: [textPromptPos],
      text: textValue.trim().slice(0, 200),
      ...authorFields(),
    };
    const { strokes: s, badges: b } = stateRef.current;
    commit({ t: 'add-stroke', stroke }, [...s, stroke], b);
    setTextPromptPos(null);
    setTextValue('');
  };

  const handleClearAll = () => {
    const { strokes: s, badges: b } = stateRef.current;
    if (s.length === 0 && b.length === 0) return;
    commit({ t: 'clear', strokes: s, badges: b }, [], []);
  };

  /**
   * Saves the frame with its annotations attached as DATA; the image itself stays clean so annotations
   * remain editable. Burn-in happens at export time (PNG/PDF) via renderAnnotatedImage().
   */
  const handleSave = () => {
    onSaveToGallery({ ...snapshot, annotations: { strokes, badges } });
    onClose();
  };

  // ---- Local image import (drag & drop / picker) ----
  const importFile = async (file: File | undefined | null) => {
    if (!file || !onImportImage) return;
    setImportError(null);
    setIsImporting(true);
    try {
      const payload = await importImageFile(file, { id: currentUserId, name: currentUserName, role: currentUserRole });
      onImportImage(payload);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Could not import this image.');
    } finally {
      setIsImporting(false);
    }
  };

  const toolBtn = (tool: Tool, label: string, icon: React.ReactNode, extra?: () => void) => (
    <button
      type="button"
      onClick={() => {
        setActiveTool(tool);
        if (tool === 'badge') setInspectorOpen(true);
        extra?.();
      }}
      title={label}
      aria-label={label}
      aria-pressed={activeTool === tool}
      className={`h-9 min-w-[36px] px-2 rounded-lg inline-flex items-center justify-center gap-1 transition-all duration-150 active:scale-[0.97] cursor-pointer ${
        activeTool === tool
          ? 'bg-accent text-accent-fg shadow-sm'
          : 'text-fg-muted hover:text-fg hover:bg-elevated'
      }`}
    >
      {icon}
    </button>
  );

  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;

  const removeBadge = (badgeId: string) => {
    const nextBadges = badges.filter((b) => b.id !== badgeId);
    setBadges(nextBadges);
    emitUpdate(strokes, nextBadges);
  };

  return (
    <m.div
      role="dialog"
      aria-modal="true"
      aria-label="Freeze and annotate studio"
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={SPRING_PANEL}
      className="fixed inset-0 z-[90] flex flex-col bg-canvas text-fg select-none"
    >
      {/* Slim 52px Studio Top Bar */}
      <header className="h-[52px] shrink-0 bg-surface border-b border-line px-3 sm:px-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full bg-elevated border border-line text-xs font-semibold text-fg truncate">
            <span className="w-2 h-2 rounded-full bg-accent live-pulse shrink-0" aria-hidden />
            <span>
              Freeze Studio &middot;{' '}
              {snapshot.feedType === 'intraoral'
                ? 'Intraoral'
                : snapshot.feedType === 'mobile'
                ? 'Mobile'
                : snapshot.feedType === 'webcam'
                ? 'Webcam'
                : snapshot.feedType === 'senior-cam'
                ? 'Specialist'
                : snapshot.feedType === 'screen'
                ? 'Screen'
                : 'Radiograph'}
            </span>
          </span>
          <span className="hidden sm:inline text-xs text-fg-subtle font-mono clinical-nums">
            {snapshot.originalWidth}&times;{snapshot.originalHeight}
          </span>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <div role="group" aria-label="Image zoom" className="hidden md:inline-flex items-center p-0.5 rounded-lg bg-elevated border border-line">
            {([1, 1.5, 2] as const).map((z) => (
              <button
                key={z}
                type="button"
                onClick={() => setZoom(z)}
                aria-pressed={zoom === z}
                className={`relative h-7 px-2 rounded-md text-xs font-mono font-semibold clinical-nums transition cursor-pointer ${
                  zoom === z ? 'text-fg' : 'text-fg-muted hover:text-fg'
                }`}
              >
                {zoom === z && (
                  <m.span
                    layoutId="studio-zoom-pill"
                    transition={SPRING_SNAPPY}
                    className="absolute inset-0 rounded-md bg-surface shadow-sm"
                    aria-hidden
                  />
                )}
                <span className="relative z-10">{Math.round(z * 100)}%</span>
              </button>
            ))}
          </div>

          {onImportImage && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                className="hidden"
                aria-label="Import local X-ray image"
                onChange={(e) => {
                  void importFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isImporting}
                aria-label="Import X-ray or image from this computer"
                className="h-9 px-3 rounded-xl bg-elevated hover:bg-sunken border border-line text-fg font-semibold text-xs inline-flex items-center gap-1.5 transition-all duration-150 active:scale-[0.97] disabled:opacity-50 cursor-pointer"
              >
                <ImagePlus className="w-3.5 h-3.5" aria-hidden />
                <span className="hidden sm:inline">{isImporting ? 'Importing...' : 'Import X-Ray'}</span>
              </button>
            </>
          )}

          {!readOnly && (
            <div className="flex items-center gap-2">
              {isDraft && (
                <button
                  type="button"
                  onClick={onDiscard ?? onClose}
                  className="h-9 px-3 rounded-xl bg-elevated hover:bg-sunken border border-line text-fg-muted hover:text-fg font-semibold text-xs inline-flex items-center gap-1.5 transition-all duration-150 active:scale-[0.97] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden />
                  <span>Discard</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleSave}
                className="h-9 px-3.5 rounded-xl bg-accent hover:bg-accent-hover text-accent-fg font-semibold text-xs inline-flex items-center gap-1.5 transition-all duration-150 active:scale-[0.97] cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" aria-hidden />
                <span>Save to Case Gallery</span>
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setInspectorOpen((v) => !v)}
            aria-label="Toggle dental inspector rail"
            aria-pressed={inspectorOpen}
            className={`lg:hidden h-9 w-9 rounded-xl border inline-flex items-center justify-center transition cursor-pointer ${
              inspectorOpen ? 'bg-accent-soft border-accent text-accent-soft-fg' : 'bg-elevated border-line text-fg-muted'
            }`}
          >
            <PanelRight className="w-4 h-4" aria-hidden />
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close studio"
            title="Close (Esc)"
            className="h-9 w-9 rounded-xl bg-elevated hover:bg-sunken border border-line text-fg-muted hover:text-fg inline-flex items-center justify-center transition-all duration-150 active:scale-[0.97] cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden />
          </button>
        </div>
      </header>

      {/* Main Workstation: Center Canvas + Docked Right Dental Inspector Rail */}
      <div className="flex-1 min-h-0 flex relative overflow-hidden">
        <div
          className={`relative flex-1 min-w-0 min-h-0 flex items-center justify-center overflow-auto bg-sunken p-4 pb-24 touch-none ${
            isDragOver ? 'ring-2 ring-inset ring-accent' : ''
          }`}
          style={{ touchAction: 'none' }}
          onDragOver={(e) => {
            if (!onImportImage) return;
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => {
            if (!onImportImage) return;
            e.preventDefault();
            setIsDragOver(false);
            void importFile(e.dataTransfer.files?.[0]);
          }}
        >
          <div
            className="relative flex items-center justify-center transition-transform duration-150"
            style={{ transform: `scale(${zoom})`, transformOrigin: 'center center' }}
          >
            <img
              ref={imageRef}
              src={snapshot.dataUrl}
              alt={`${snapshot.feedType} freeze frame`}
              onLoad={redrawCanvas}
              className="max-h-[calc(100vh-180px)] max-w-full object-contain rounded-lg select-none pointer-events-none"
            />
            <canvas
              ref={canvasRef}
              style={{ touchAction: 'none', position: 'absolute' }}
              onPointerDown={readOnly ? undefined : handlePointerDown}
              onPointerMove={readOnly ? undefined : handlePointerMove}
              onPointerUp={readOnly ? undefined : finishStroke}
              onPointerCancel={readOnly ? undefined : finishStroke}
              aria-label="Annotation canvas"
              className={`z-10 touch-none ${readOnly || activeTool === 'pointer' ? 'cursor-default' : 'cursor-crosshair'}`}
            />
          </div>

          {isDragOver && onImportImage && (
            <div className="absolute inset-0 z-40 flex items-center justify-center bg-accent-soft/80 text-fg text-sm font-semibold pointer-events-none">
              Drop a .jpg / .png / .webp radiograph to open it as a new frozen frame
            </div>
          )}

          {importError && (
            <div role="alert" className="absolute top-3 left-1/2 -translate-x-1/2 z-40 max-w-md px-3.5 py-2 rounded-xl bg-danger-soft border border-danger/50 text-danger text-xs flex items-start gap-2">
              <span>{importError}</span>
              <button type="button" aria-label="Dismiss error" onClick={() => setImportError(null)}>
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {textPromptPos && (
            <div
              className="animate-popoverIn absolute z-30 bg-surface border border-line p-2 rounded-xl shadow-xl flex gap-1.5"
              style={{ left: `${textPromptPos.x * 100}%`, top: `${textPromptPos.y * 100}%`, transform: 'translate(0, -50%)' }}
            >
              <input
                type="text"
                autoFocus
                maxLength={200}
                aria-label="Annotation text"
                placeholder="Enter clinical note..."
                value={textValue}
                onChange={(e) => setTextValue(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleAddText()}
                className="bg-canvas border border-line rounded-lg px-2.5 py-1 text-xs text-fg focus:outline-none focus:border-accent"
              />
              <button type="button" onClick={handleAddText} className="px-3 py-1 bg-accent text-accent-fg rounded-lg text-xs font-semibold cursor-pointer">
                Add
              </button>
            </div>
          )}

          {/* Floating Glassmorphic Bottom Studio Toolbar (strictly centered inside left canvas pane) */}
          {!readOnly && (
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-30 max-w-[calc(100%-1.5rem)] overflow-x-auto">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-2xl bg-surface/90 glass-specular border border-line shadow-lg text-xs">
              <div role="toolbar" aria-label="Annotation tools" className="flex items-center gap-0.5">
                {toolBtn('pointer', 'Pointer / Pan', <MousePointer2 className="w-4 h-4" />)}
                {toolBtn('arrow', 'Pointer arrow', <MoveRight className="w-4 h-4" />)}
                {toolBtn('pen', 'Freehand pen', <Pen className="w-4 h-4" />)}
                {toolBtn('circle', 'Circle', <Circle className="w-4 h-4" />)}
                {toolBtn('rectangle', 'Rectangle', <Square className="w-4 h-4" />)}
                {toolBtn(
                  'badge',
                  'Dental tooth badge',
                  <span className="flex items-center gap-1 px-0.5">
                    <Tag className="w-4 h-4" />
                    <span className="font-mono font-bold text-xs clinical-nums">
                      {badgeSystem === 'FDI' ? selectedTooth?.fdi || '14' : `#${selectedTooth?.universal || '5'}`}
                    </span>
                  </span>
                )}
                {toolBtn('text', 'Text callout', <Type className="w-4 h-4" />)}
              </div>

              <span className="w-px h-6 bg-line" aria-hidden />

              <div className="flex items-center gap-1.5" role="group" aria-label="Annotation colour">
                {['#14b8a6', '#ef4444', '#f59e0b', '#10b981', '#ffffff'].map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setActiveColor(c)}
                    aria-label={`Colour ${c}`}
                    aria-pressed={activeColor === c}
                    style={{ backgroundColor: c }}
                    className={`w-5 h-5 rounded-full border border-line transition cursor-pointer ${
                      activeColor === c ? 'ring-2 ring-accent scale-110' : 'opacity-80 hover:opacity-100'
                    }`}
                  />
                ))}
              </div>

              <label className="hidden sm:flex items-center gap-1.5 text-fg-muted pl-1">
                <span className="text-[11px]">Size</span>
                <input
                  type="range"
                  min="1"
                  max="8"
                  value={strokeWidth}
                  onChange={(e) => setStrokeWidth(parseInt(e.target.value, 10))}
                  className="w-14 accent-teal-500 cursor-pointer"
                />
              </label>

              <span className="w-px h-6 bg-line" aria-hidden />

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={doUndo}
                  disabled={!canUndo}
                  title="Undo (Ctrl/Cmd+Z)"
                  aria-label="Undo (Ctrl+Z)"
                  className="h-9 px-2.5 rounded-lg bg-elevated hover:bg-sunken disabled:opacity-40 text-fg inline-flex items-center gap-1 transition active:scale-[0.97] cursor-pointer"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Undo</span>
                </button>
                <button
                  type="button"
                  onClick={doRedo}
                  disabled={!canRedo}
                  title="Redo (Ctrl+Y or Ctrl+Shift+Z)"
                  aria-label="Redo (Ctrl+Y)"
                  className="h-9 px-2.5 rounded-lg bg-elevated hover:bg-sunken disabled:opacity-40 text-fg inline-flex items-center gap-1 transition active:scale-[0.97] cursor-pointer"
                >
                  <Redo2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Redo</span>
                </button>
                <button
                  type="button"
                  onClick={handleClearAll}
                  title="Clear all annotations"
                  aria-label="Clear all annotations"
                  className="h-9 px-2.5 rounded-lg bg-danger-soft hover:bg-danger/20 text-danger inline-flex items-center gap-1 transition active:scale-[0.97] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Clear</span>
                </button>
              </div>
            </div>
          </div>
          )}
        </div>

        {/* Docked Right-Hand Dental Inspector Rail (300px) */}
        {inspectorOpen && !readOnly && (
          <aside
            aria-label="Dental inspector rail"
            className="w-[320px] shrink-0 bg-surface border-l border-line flex flex-col overflow-y-auto p-3.5 space-y-4 fixed inset-y-[52px] right-0 z-30 lg:static lg:inset-auto shadow-2xl lg:shadow-none"
          >
            <ToothBadgeTool
              system={badgeSystem}
              selectedTooth={selectedTooth}
              selectedTag={selectedTag}
              onSelectTooth={(t) => {
                setSelectedTooth(t);
                setActiveTool('badge');
              }}
              onSelectTag={(tag) => {
                setSelectedTag(tag);
                setActiveTool('badge');
              }}
              onToggleSystem={() => setBadgeSystem(badgeSystem === 'FDI' ? 'Universal' : 'FDI')}
            />

            <div className="pt-3 border-t border-line space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
                Placed Markings ({badges.length})
              </h3>
              {badges.length === 0 ? (
                <p className="text-xs text-fg-subtle">
                  Select a tooth &amp; condition above, then click on the image to place a badge.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {badges.map((b) => (
                    <li
                      key={b.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-elevated border border-line text-xs"
                    >
                      <span className="truncate">
                        <strong className="font-mono clinical-nums text-fg">#{b.toothNumber}</strong>{' '}
                        <span className="text-fg-muted">{b.conditionTag}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => removeBadge(b.id)}
                        aria-label={`Remove tooth badge ${b.toothNumber}`}
                        className="p-1 rounded text-fg-subtle hover:text-danger transition cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </aside>
        )}
      </div>
    </m.div>
  );
}
