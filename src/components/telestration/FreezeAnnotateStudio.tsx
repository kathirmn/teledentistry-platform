'use client';

import React, { useRef, useState, useEffect, useCallback } from 'react';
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
} from 'lucide-react';

interface FreezeAnnotateStudioProps {
  snapshot: FreezeFramePayload;
  currentUserRole: ParticipantRole;
  currentUserId: string;
  currentUserName: string;
  onClose: () => void;
  onSaveToGallery: (annotatedSnapshot: FreezeFramePayload) => void;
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
}

type Tool = 'pen' | 'arrow' | 'circle' | 'rectangle' | 'badge' | 'text';

export function FreezeAnnotateStudio({
  snapshot,
  currentUserRole,
  currentUserId,
  currentUserName,
  onClose,
  onSaveToGallery,
  onBroadcastAnnotationUpdate,
  externalUpdate,
  onImportImage,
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

  const [isBadgePickerOpen, setIsBadgePickerOpen] = useState(false);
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
          id: 'preview', tool: l.activeTool === 'badge' || l.activeTool === 'text' ? 'pen' : l.activeTool,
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
        if (tool === 'badge') setIsBadgePickerOpen((o) => !o);
        else setIsBadgePickerOpen(false);
        extra?.();
      }}
      title={label}
      aria-label={label}
      aria-pressed={activeTool === tool}
      className={`p-1.5 rounded transition focus-visible:ring-2 focus-visible:ring-cyan-400 ${
        activeTool === tool ? 'bg-cyan-600 text-white' : 'text-slate-300 hover:text-white'
      }`}
    >
      {icon}
    </button>
  );

  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Freeze and annotate studio"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 backdrop-blur-xl p-4 sm:p-6 animate-fadeIn"
    >
      <div className="relative flex flex-col w-full max-w-6xl h-full max-h-[92vh] bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 bg-slate-950 border-b border-slate-800">
          <div className="flex items-center gap-2">
            <span className="flex h-2.5 w-2.5 rounded-full bg-cyan-400 animate-pulse" />
            <h2 className="text-sm font-bold text-white tracking-wide uppercase">Freeze & Annotate Studio — {snapshot.feedType}</h2>
            <span className="text-xs text-slate-300 font-mono">({snapshot.originalWidth}x{snapshot.originalHeight})</span>
          </div>
          <div className="flex items-center gap-2">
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
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-100 font-semibold text-xs transition focus-visible:ring-2 focus-visible:ring-cyan-400"
                >
                  <ImagePlus className="w-4 h-4" /> {isImporting ? 'Importing...' : 'Import X-ray'}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={handleSave}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-semibold text-xs transition shadow-md focus-visible:ring-2 focus-visible:ring-white"
            >
              <Save className="w-4 h-4" /> Save to Case Gallery
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close studio"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition focus-visible:ring-2 focus-visible:ring-cyan-400"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Canvas area */}
        <div
          className={`relative flex-1 flex items-center justify-center overflow-hidden bg-black p-2 touch-none ${
            isDragOver ? 'ring-2 ring-inset ring-cyan-400' : ''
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
          <img
            ref={imageRef}
            src={snapshot.dataUrl}
            alt={`${snapshot.feedType} freeze frame`}
            onLoad={redrawCanvas}
            className="max-h-full max-w-full object-contain rounded-lg select-none pointer-events-none"
          />
          <canvas
            ref={canvasRef}
            style={{ touchAction: 'none', position: 'absolute' }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishStroke}
            onPointerCancel={finishStroke}
            aria-label="Annotation canvas"
            className="cursor-crosshair z-10 touch-none"
          />

          {isDragOver && onImportImage && (
            <div className="absolute inset-0 z-40 flex items-center justify-center bg-cyan-950/70 text-cyan-100 text-sm font-semibold pointer-events-none">
              Drop a .jpg / .png / .webp radiograph to open it as a new frozen frame
            </div>
          )}

          {importError && (
            <div role="alert" className="absolute top-3 left-1/2 -translate-x-1/2 z-40 max-w-md px-3 py-2 rounded-lg bg-rose-950/90 border border-rose-800 text-rose-100 text-xs flex items-start gap-2">
              <span>{importError}</span>
              <button type="button" aria-label="Dismiss error" onClick={() => setImportError(null)}><X className="w-3.5 h-3.5" /></button>
            </div>
          )}

          {isBadgePickerOpen && (
            <div className="absolute top-4 left-4 z-30">
              <ToothBadgeTool
                system={badgeSystem}
                selectedTooth={selectedTooth}
                selectedTag={selectedTag}
                onSelectTooth={(t) => setSelectedTooth(t)}
                onSelectTag={(tag) => setSelectedTag(tag)}
                onToggleSystem={() => setBadgeSystem(badgeSystem === 'FDI' ? 'Universal' : 'FDI')}
              />
            </div>
          )}

          {textPromptPos && (
            <div
              className="absolute z-30 bg-slate-900 border border-slate-700 p-2 rounded-lg shadow-xl flex gap-1.5"
              style={{ left: `calc(${textPromptPos.x * 100}% - 0px)`, top: `${textPromptPos.y * 100}%`, transform: 'translate(0, -50%)' }}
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
                className="bg-slate-950 border border-slate-700 rounded px-2 py-1 text-xs text-white focus:outline-none focus:border-cyan-500"
              />
              <button type="button" onClick={handleAddText} className="px-2 py-1 bg-cyan-600 text-white rounded text-xs font-semibold">
                Add
              </button>
            </div>
          )}
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-slate-950 border-t border-slate-800 text-xs">
          <div role="toolbar" aria-label="Annotation tools" className="flex items-center gap-1 bg-slate-900 p-1 rounded-lg border border-slate-800">
            {toolBtn('arrow', 'Pointer arrow', <MoveRight className="w-4 h-4" />)}
            {toolBtn('pen', 'Freehand pen', <Pen className="w-4 h-4" />)}
            {toolBtn('circle', 'Circle', <Circle className="w-4 h-4" />)}
            {toolBtn('rectangle', 'Rectangle', <Square className="w-4 h-4" />)}
            {toolBtn(
              'badge',
              'Dental tooth badge',
              <span className="flex items-center gap-1 px-1">
                <Tag className="w-4 h-4" />
                <span className="font-mono font-bold text-xs">
                  {badgeSystem === 'FDI' ? selectedTooth?.fdi || '14' : `#${selectedTooth?.universal || '5'}`}
                </span>
              </span>,
            )}
            {toolBtn('text', 'Text callout', <Type className="w-4 h-4" />)}
          </div>

          <div className="flex items-center gap-1.5" role="group" aria-label="Annotation colour">
            {['#06b6d4', '#ef4444', '#f59e0b', '#10b981', '#ffffff'].map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setActiveColor(c)}
                aria-label={`Colour ${c}`}
                aria-pressed={activeColor === c}
                style={{ backgroundColor: c }}
                className={`w-5 h-5 rounded-full transition focus-visible:ring-2 focus-visible:ring-cyan-300 ${
                  activeColor === c ? 'ring-2 ring-white scale-110' : 'opacity-80 hover:opacity-100'
                }`}
              />
            ))}
          </div>

          <label className="flex items-center gap-2 text-slate-300">
            <span className="text-xs">Thickness:</span>
            <input
              type="range"
              min="1"
              max="8"
              value={strokeWidth}
              onChange={(e) => setStrokeWidth(parseInt(e.target.value, 10))}
              className="w-16 accent-cyan-500 cursor-pointer"
            />
          </label>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={doUndo}
              disabled={!canUndo}
              title="Undo (Ctrl/Cmd+Z)"
              aria-label="Undo (Ctrl+Z)"
              className="flex items-center gap-1 px-2.5 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-slate-200 rounded-lg transition border border-slate-800 focus-visible:ring-2 focus-visible:ring-cyan-400"
            >
              <Undo2 className="w-3.5 h-3.5" /> Undo
            </button>
            <button
              type="button"
              onClick={doRedo}
              disabled={!canRedo}
              title="Redo (Ctrl+Y or Ctrl+Shift+Z)"
              aria-label="Redo (Ctrl+Y)"
              className="flex items-center gap-1 px-2.5 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-slate-200 rounded-lg transition border border-slate-800 focus-visible:ring-2 focus-visible:ring-cyan-400"
            >
              <Redo2 className="w-3.5 h-3.5" /> Redo
            </button>
            <button
              type="button"
              onClick={handleClearAll}
              title="Clear all annotations (undoable)"
              aria-label="Clear all annotations"
              className="flex items-center gap-1 px-2.5 py-1.5 bg-rose-950/40 hover:bg-rose-900/60 text-rose-200 rounded-lg transition border border-rose-900/40 focus-visible:ring-2 focus-visible:ring-rose-400"
            >
              <Trash2 className="w-3.5 h-3.5" /> Clear
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
