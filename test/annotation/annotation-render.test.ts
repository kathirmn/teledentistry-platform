import { describe, expect, it } from 'vitest';
import {
  EMPTY_HISTORY,
  arrowHeadPoints,
  ellipseFromCorners,
  fitWithin,
  mirrorPoint,
  pushOp,
  rectFromCorners,
  redo,
  scaleFactor,
  toPixel,
  undo,
  validateImportFile,
} from '@/lib/annotation-render';
import type { DentalBadge, TelestrationStroke } from '@/lib/webrtc-types';

const stroke = (id: string): TelestrationStroke => ({
  id, tool: 'pen', color: '#fff', width: 3, points: [{ x: 0, y: 0 }], feedType: 'intraoral',
  authorId: 'u', authorName: 'U', authorRole: 'junior-dentist', timestamp: 1,
});
const badge = (id: string): DentalBadge => ({ id, toothNumber: '14', system: 'FDI', position: { x: 0.5, y: 0.5 }, color: '#f00' });

describe('geometry', () => {
  it('maps normalized points to native pixels', () => {
    expect(toPixel({ x: 0.25, y: 0.5 }, 4000, 3000)).toEqual({ x: 1000, y: 1500 });
  });
  it('scales line widths relative to the 800px reference', () => {
    expect(scaleFactor(800)).toBe(1);
    expect(scaleFactor(3200)).toBe(4);
    expect(scaleFactor(0)).toBe(1);
  });
  it('computes arrow head vertices at the tip', () => {
    const [tip, l, r] = arrowHeadPoints({ x: 0, y: 0 }, { x: 100, y: 0 }, 10);
    expect(tip).toEqual({ x: 100, y: 0 });
    expect(l.x).toBeCloseTo(100 - 10 * Math.cos(-Math.PI / 6));
    expect(l.y).toBeCloseTo(-10 * Math.sin(-Math.PI / 6));
    expect(r.y).toBeCloseTo(-l.y);
  });
  it('derives ellipse and rect from any corner order', () => {
    expect(ellipseFromCorners({ x: 10, y: 20 }, { x: 0, y: 0 })).toEqual({ cx: 5, cy: 10, rx: 5, ry: 10 });
    expect(rectFromCorners({ x: 10, y: 20 }, { x: 0, y: 5 })).toEqual({ x: 0, y: 5, w: 10, h: 15 });
  });
  it('fits within max dimension without upscaling', () => {
    expect(fitWithin(8000, 4000, 4096)).toEqual({ width: 4096, height: 2048, scale: 4096 / 8000 });
    expect(fitWithin(1000, 500, 4096)).toEqual({ width: 1000, height: 500, scale: 1 });
  });
  it('mirrors x only', () => {
    expect(mirrorPoint({ x: 0.2, y: 0.3 }, true)).toEqual({ x: 0.8, y: 0.3 });
    expect(mirrorPoint({ x: 0.2, y: 0.3 }, false)).toEqual({ x: 0.2, y: 0.3 });
  });
});

describe('import validation', () => {
  const f = (name: string, type: string, size = 1000) => ({ name, type, size });
  it('accepts jpg/png/webp', () => {
    expect(validateImportFile(f('a.JPG', 'image/jpeg')).ok).toBe(true);
    expect(validateImportFile(f('a.png', 'image/png')).ok).toBe(true);
    expect(validateImportFile(f('a.webp', 'image/webp')).ok).toBe(true);
  });
  it('rejects oversize, dicom, other types', () => {
    expect(validateImportFile(f('a.png', 'image/png', 16 * 1024 * 1024)).ok).toBe(false);
    expect(validateImportFile(f('a.dcm', 'application/dicom')).ok).toBe(false);
    expect(validateImportFile(f('a.gif', 'image/gif')).ok).toBe(false);
    expect(validateImportFile(f('a.png', 'image/png', 0)).ok).toBe(false);
  });
});

describe('undo / redo of local actions', () => {
  it('undoes and redoes a stroke and badge', () => {
    let h = EMPTY_HISTORY;
    let state = { strokes: [stroke('s1')], badges: [badge('b1')] };
    h = pushOp(h, { t: 'add-stroke', stroke: stroke('s1') });
    h = pushOp(h, { t: 'add-badge', badge: badge('b1') });

    const u1 = undo(h, state)!;
    expect(u1.state.badges).toHaveLength(0);
    expect(u1.state.strokes).toHaveLength(1);
    const u2 = undo(u1.history, u1.state)!;
    expect(u2.state.strokes).toHaveLength(0);
    expect(undo(u2.history, u2.state)).toBeNull();

    const r1 = redo(u2.history, u2.state)!;
    expect(r1.state.strokes.map((s) => s.id)).toEqual(['s1']);
    state = redo(r1.history, r1.state)!.state;
    expect(state.badges.map((b) => b.id)).toEqual(['b1']);
  });
  it('does not touch a peer\'s strokes when undoing', () => {
    let h = pushOp(EMPTY_HISTORY, { t: 'add-stroke', stroke: stroke('mine') });
    const state = { strokes: [stroke('peer'), stroke('mine')], badges: [] };
    const res = undo(h, state)!;
    expect(res.state.strokes.map((s) => s.id)).toEqual(['peer']);
  });
  it('undo of clear restores items without duplicating', () => {
    const op = { t: 'clear' as const, strokes: [stroke('a')], badges: [badge('b')] };
    const h = pushOp(EMPTY_HISTORY, op);
    const res = undo(h, { strokes: [], badges: [] })!;
    expect(res.state.strokes).toHaveLength(1);
    expect(res.state.badges).toHaveLength(1);
    const again = redo(res.history, res.state)!;
    expect(again.state).toEqual({ strokes: [], badges: [] });
  });
  it('a new action clears the redo stack', () => {
    let h = pushOp(EMPTY_HISTORY, { t: 'add-stroke', stroke: stroke('a') });
    h = undo(h, { strokes: [stroke('a')], badges: [] })!.history;
    expect(h.future).toHaveLength(1);
    h = pushOp(h, { t: 'add-stroke', stroke: stroke('b') });
    expect(h.future).toHaveLength(0);
  });
});
