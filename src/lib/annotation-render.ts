/**
 * Annotation rendering + geometry shared by FreezeAnnotateStudio (on-screen) and exports (PNG/PDF burn-in).
 *
 * Coordinate convention (identical to FreezeAnnotateStudio): every point is normalized 0..1 relative to the
 * FULL snapshot image (no letterbox offset, no mirroring). Pixel = point * canvasSize. Line widths / glyph sizes
 * are authored for a ~800px wide on-screen canvas (REFERENCE_WIDTH); native-resolution renders multiply them by
 * `width / REFERENCE_WIDTH` so the burned image looks like the screen.
 */
import type {
  DentalBadge,
  FreezeFramePayload,
  NormalizedPoint,
  ParticipantRole,
  TelestrationStroke,
} from './webrtc-types';

export const REFERENCE_WIDTH = 800;
export const MAX_IMPORT_BYTES = 15 * 1024 * 1024;
export const MAX_IMPORT_DIMENSION = 4096;
export const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export const ROLE_COLORS: Record<ParticipantRole, string> = {
  'junior-dentist': '#f59e0b',
  'senior-doctor': '#06b6d4',
  'mobile-cam': '#a855f7',
};

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

// ---------------------------------------------------------------------------
// Pure geometry helpers (unit tested)
// ---------------------------------------------------------------------------
export const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

export function scaleFactor(canvasWidth: number, referenceWidth = REFERENCE_WIDTH): number {
  if (!Number.isFinite(canvasWidth) || canvasWidth <= 0) return 1;
  return canvasWidth / referenceWidth;
}

export function toPixel(p: NormalizedPoint, width: number, height: number): { x: number; y: number } {
  return { x: p.x * width, y: p.y * height };
}

/** Arrow head triangle vertices (tip, left wing, right wing) for a line from -> to. */
export function arrowHeadPoints(
  from: { x: number; y: number },
  to: { x: number; y: number },
  headLen: number,
): Array<{ x: number; y: number }> {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  return [
    { x: to.x, y: to.y },
    { x: to.x - headLen * Math.cos(angle - Math.PI / 6), y: to.y - headLen * Math.sin(angle - Math.PI / 6) },
    { x: to.x - headLen * Math.cos(angle + Math.PI / 6), y: to.y - headLen * Math.sin(angle + Math.PI / 6) },
  ];
}

/** Ellipse inscribed in the bounding box of two corner points. */
export function ellipseFromCorners(a: { x: number; y: number }, b: { x: number; y: number }) {
  const rx = Math.abs(b.x - a.x) / 2;
  const ry = Math.abs(b.y - a.y) / 2;
  return { cx: Math.min(a.x, b.x) + rx, cy: Math.min(a.y, b.y) + ry, rx, ry };
}

export function rectFromCorners(a: { x: number; y: number }, b: { x: number; y: number }) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

/** Fit (w,h) inside maxDim on the longest side, never upscaling. Returns integers. */
export function fitWithin(width: number, height: number, maxDim: number): { width: number; height: number; scale: number } {
  const longest = Math.max(width, height);
  if (!longest || longest <= maxDim) return { width: Math.round(width), height: Math.round(height), scale: 1 };
  const scale = maxDim / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
}

export function mirrorPoint(p: NormalizedPoint, mirrored: boolean): NormalizedPoint {
  return mirrored ? { x: 1 - p.x, y: p.y } : p;
}

export interface ImportValidation {
  ok: boolean;
  error?: string;
}

export function validateImportFile(file: { name: string; type: string; size: number }): ImportValidation {
  const name = file.name.toLowerCase();
  if (name.endsWith('.dcm')) {
    return { ok: false, error: 'DICOM files are not supported. Export the radiograph as JPG/PNG/WebP first.' };
  }
  const typeOk = (ACCEPTED_IMAGE_TYPES as readonly string[]).includes(file.type);
  const extOk = /\.(jpe?g|png|webp)$/.test(name);
  if (!typeOk && !(file.type === '' && extOk)) {
    return { ok: false, error: 'Unsupported file. Use a .jpg, .png or .webp image.' };
  }
  if (file.size > MAX_IMPORT_BYTES) {
    return { ok: false, error: `Image is larger than ${MAX_IMPORT_BYTES / 1024 / 1024} MB.` };
  }
  if (file.size === 0) return { ok: false, error: 'The file is empty.' };
  return { ok: true };
}

export function newAnnotationId(prefix: string): string {
  try {
    const c = (globalThis as { crypto?: Crypto }).crypto;
    if (c && typeof c.randomUUID === 'function') return `${prefix}-${c.randomUUID()}`;
  } catch {
    /* fall through */
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// ---------------------------------------------------------------------------
// Undo / redo of LOCAL actions (pure). Peers' edits are never undone.
// ---------------------------------------------------------------------------
export type AnnotationOp =
  | { t: 'add-stroke'; stroke: TelestrationStroke }
  | { t: 'add-badge'; badge: DentalBadge }
  | { t: 'clear'; strokes: TelestrationStroke[]; badges: DentalBadge[] };

export interface AnnotationState {
  strokes: TelestrationStroke[];
  badges: DentalBadge[];
}

export interface AnnotationHistory {
  past: AnnotationOp[];
  future: AnnotationOp[];
}

export const EMPTY_HISTORY: AnnotationHistory = { past: [], future: [] };
const HISTORY_LIMIT = 100;

function byId<T extends { id: string }>(list: T[], extra: T[]): T[] {
  const seen = new Set(list.map((x) => x.id));
  return [...list, ...extra.filter((x) => !seen.has(x.id))];
}

export function applyOp(state: AnnotationState, op: AnnotationOp): AnnotationState {
  switch (op.t) {
    case 'add-stroke':
      return { ...state, strokes: byId(state.strokes, [op.stroke]) };
    case 'add-badge':
      return { ...state, badges: byId(state.badges, [op.badge]) };
    case 'clear':
      return { strokes: [], badges: [] };
  }
}

export function revertOp(state: AnnotationState, op: AnnotationOp): AnnotationState {
  switch (op.t) {
    case 'add-stroke':
      return { ...state, strokes: state.strokes.filter((s) => s.id !== op.stroke.id) };
    case 'add-badge':
      return { ...state, badges: state.badges.filter((b) => b.id !== op.badge.id) };
    case 'clear':
      return { strokes: byId(state.strokes, op.strokes), badges: byId(state.badges, op.badges) };
  }
}

export function pushOp(h: AnnotationHistory, op: AnnotationOp): AnnotationHistory {
  return { past: [...h.past, op].slice(-HISTORY_LIMIT), future: [] };
}

export function undo(h: AnnotationHistory, s: AnnotationState): { history: AnnotationHistory; state: AnnotationState } | null {
  const op = h.past[h.past.length - 1];
  if (!op) return null;
  return { history: { past: h.past.slice(0, -1), future: [...h.future, op] }, state: revertOp(s, op) };
}

export function redo(h: AnnotationHistory, s: AnnotationState): { history: AnnotationHistory; state: AnnotationState } | null {
  const op = h.future[h.future.length - 1];
  if (!op) return null;
  return { history: { past: [...h.past, op], future: h.future.slice(0, -1) }, state: applyOp(s, op) };
}

// ---------------------------------------------------------------------------
// Drawing (works on DOM and Offscreen 2D contexts)
// ---------------------------------------------------------------------------
export interface DrawOptions {
  /** Multiplier for widths/glyphs. Studio uses 1; native exports use width/REFERENCE_WIDTH. */
  scale?: number;
  /** Draw "author" pills (name in role color). */
  showAuthors?: boolean;
  mirrored?: boolean;
}

function roundRect(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function authorInitials(name: string): string {
  const cleaned = name
    .replace(/^(dr\.?|mr\.?|mrs\.?|ms\.?|prof\.?)\s+/i, '')
    .replace(/\([^)]*\)/g, '')
    .trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return 'CL';
}

export function drawAuthorPill(
  ctx: Ctx2D,
  name: string,
  role: ParticipantRole,
  x: number,
  y: number,
  scale = 1,
  canvasW?: number,
  canvasH?: number,
) {
  const label = authorInitials(name);
  ctx.save();
  ctx.font = `700 ${Math.round(10 * scale)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const padX = 5 * scale;
  const h = 16 * scale;
  const w = Math.max(h, ctx.measureText(label).width + padX * 2);
  const px = canvasW ? Math.max(4, Math.min(x, canvasW - w - 4)) : x;
  const py = canvasH ? Math.max(4, Math.min(y - h - 4 * scale, canvasH - h - 4)) : y - h - 4 * scale;
  const color = ROLE_COLORS[role] ?? '#94a3b8';
  roundRect(ctx, px, py, w, h, h / 2);
  ctx.fillStyle = 'rgba(15,23,42,0.88)';
  ctx.fill();
  ctx.lineWidth = Math.max(1, scale);
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fillText(label, px + w / 2, py + h / 2);
  ctx.restore();
}

export function drawStroke(ctx: Ctx2D, stroke: TelestrationStroke, w: number, h: number, opts: DrawOptions = {}) {
  const sc = opts.scale ?? 1;
  const pts = stroke.points.map((p) => toPixel(mirrorPoint(p, !!opts.mirrored), w, h));
  if (pts.length < 1) return;
  ctx.save();
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineWidth = Math.max(1, (stroke.width || 3) * sc);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const first = pts[0];
  const last = pts[pts.length - 1];

  switch (stroke.tool) {
    case 'pen':
    case 'laser':
      ctx.beginPath();
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      if (pts.length === 1) ctx.lineTo(first.x + 0.01, first.y);
      ctx.stroke();
      break;
    case 'arrow': {
      ctx.beginPath();
      ctx.moveTo(first.x, first.y);
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
      const [tip, l, r] = arrowHeadPoints(first, last, 14 * sc);
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(l.x, l.y);
      ctx.lineTo(r.x, r.y);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'circle': {
      const e = ellipseFromCorners(first, last);
      ctx.beginPath();
      ctx.ellipse(e.cx, e.cy, e.rx, e.ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case 'rectangle': {
      const r = rectFromCorners(first, last);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      break;
    }
    case 'text':
      if (stroke.text) {
        ctx.font = `bold ${Math.round(14 * sc)}px sans-serif`;
        ctx.textBaseline = 'alphabetic';
        ctx.shadowColor = 'black';
        ctx.shadowBlur = 4 * sc;
        ctx.fillText(stroke.text, first.x, first.y);
      }
      break;
    default:
      break;
  }
  ctx.restore();

  if (opts.showAuthors && stroke.authorName) {
    drawAuthorPill(ctx, stroke.authorName, stroke.authorRole, first.x, first.y, sc, w, h);
  }
}

export function drawBadge(ctx: Ctx2D, b: DentalBadge, w: number, h: number, opts: DrawOptions = {}) {
  const sc = opts.scale ?? 1;
  const p = toPixel(mirrorPoint(b.position, !!opts.mirrored), w, h);
  ctx.save();
  ctx.beginPath();
  ctx.arc(p.x, p.y, 12 * sc, 0, Math.PI * 2);
  ctx.fillStyle = b.color;
  ctx.shadowColor = 'rgba(0,0,0,0.8)';
  ctx.shadowBlur = 6 * sc;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.lineWidth = 2 * sc;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  ctx.fillStyle = '#0f172a';
  ctx.font = `bold ${Math.round(10 * sc)}px monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(b.toothNumber, p.x, p.y);

  if (b.conditionTag) {
    ctx.font = `bold ${Math.round(9 * sc)}px sans-serif`;
    const tagWidth = ctx.measureText(b.conditionTag).width + 8 * sc;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.fillRect(p.x - tagWidth / 2, p.y + 16 * sc, tagWidth, 14 * sc);
    ctx.fillStyle = b.color;
    ctx.fillText(b.conditionTag, p.x, p.y + 23 * sc);
  }
  ctx.restore();
}

export function drawAnnotations(
  ctx: Ctx2D,
  w: number,
  h: number,
  strokes: TelestrationStroke[],
  badges: DentalBadge[],
  opts: DrawOptions = {},
) {
  for (const s of strokes) drawStroke(ctx, s, w, h, opts);
  for (const b of badges) drawBadge(ctx, b, w, h, opts);
}

// ---------------------------------------------------------------------------
// Burn-in export
// ---------------------------------------------------------------------------
export interface RenderOptions {
  /** 'image/jpeg' (default) or 'image/png'. */
  type?: 'image/jpeg' | 'image/png';
  quality?: number;
  /** Longest-side cap for the output. Default: native size, capped at 4096. */
  maxDimension?: number;
  showAuthors?: boolean;
  mirrored?: boolean;
}

async function loadBitmapSource(dataUrl: string): Promise<{ src: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === 'function' && typeof fetch === 'function') {
    try {
      const blob = await (await fetch(dataUrl)).blob();
      const bmp = await createImageBitmap(blob);
      return { src: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch {
      /* fall back to <img> */
    }
  }
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not decode snapshot image'));
    el.src = dataUrl;
  });
  return { src: img, width: img.naturalWidth, height: img.naturalHeight, close: () => undefined };
}

/** Flattens strokes + badges onto the snapshot at native resolution. */
export async function renderAnnotatedImage(snapshot: FreezeFramePayload, opts: RenderOptions = {}): Promise<Blob> {
  const type = opts.type ?? 'image/jpeg';
  const quality = opts.quality ?? 0.92;
  const decoded = await loadBitmapSource(snapshot.dataUrl);
  try {
    const srcW = decoded.width || snapshot.originalWidth || 1920;
    const srcH = decoded.height || snapshot.originalHeight || 1080;
    const out = fitWithin(srcW, srcH, opts.maxDimension ?? MAX_IMPORT_DIMENSION);
    const strokes = snapshot.annotations?.strokes ?? [];
    const badges = snapshot.annotations?.badges ?? [];
    const drawOpts: DrawOptions = { scale: scaleFactor(out.width), showAuthors: opts.showAuthors, mirrored: opts.mirrored };

    if (typeof OffscreenCanvas !== 'undefined') {
      try {
        const canvas = new OffscreenCanvas(out.width, out.height);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(decoded.src, 0, 0, out.width, out.height);
          drawAnnotations(ctx, out.width, out.height, strokes, badges, drawOpts);
          return await canvas.convertToBlob({ type, quality });
        }
      } catch {
        /* fall back to DOM canvas */
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = out.width;
    canvas.height = out.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    ctx.drawImage(decoded.src, 0, 0, out.width, out.height);
    drawAnnotations(ctx, out.width, out.height, strokes, badges, drawOpts);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Canvas export failed'))), type, quality),
    );
  } finally {
    decoded.close();
  }
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(fr.error ?? new Error('Read failed'));
    fr.readAsDataURL(blob);
  });
}

export async function renderAnnotatedImageToDataUrl(snapshot: FreezeFramePayload, opts: RenderOptions = {}): Promise<string> {
  return blobToDataUrl(await renderAnnotatedImage(snapshot, opts));
}

// ---------------------------------------------------------------------------
// Import a local image as a new frozen frame
// ---------------------------------------------------------------------------
export async function importImageFile(
  file: File,
  author: { id: string; name: string; role: ParticipantRole },
): Promise<FreezeFramePayload> {
  const v = validateImportFile(file);
  if (!v.ok) throw new Error(v.error);
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('This image could not be decoded.'));
      el.src = objectUrl;
    });
    const out = fitWithin(img.naturalWidth, img.naturalHeight, MAX_IMPORT_DIMENSION);
    const canvas = document.createElement('canvas');
    canvas.width = out.width;
    canvas.height = out.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(img, 0, 0, out.width, out.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    return {
      id: newAnnotationId('import'),
      feedType: 'intraoral',
      dataUrl,
      originalWidth: out.width,
      originalHeight: out.height,
      capturedBy: { id: author.id, name: author.name, role: author.role },
      timestamp: Date.now(),
      notes: `Imported image: ${file.name.slice(0, 80)}`,
      annotations: { strokes: [], badges: [] },
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
