import { describe, it, expect } from 'vitest';
import {
  calculateRenderedVideoBox,
  normalizeCoordinates,
  denormalizeCoordinates,
} from '../../src/lib/coordinate-utils';

const rect = (width: number, height: number) =>
  ({ left: 0, top: 0, width, height, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

describe('coordinate-utils', () => {
  it('computes letterbox offsets for 16:9 video in a 4:3 box', () => {
    const box = calculateRenderedVideoBox(800, 600, 1920, 1080);
    expect(box.renderWidth).toBe(800);
    expect(box.renderHeight).toBe(450);
    expect(box.offsetX).toBe(0);
    expect(box.offsetY).toBe(75);
  });

  it('maps the centre of a letterboxed video to (0.5, 0.5)', () => {
    const norm = normalizeCoordinates(400, 300, rect(800, 600), 1920, 1080);
    expect(norm).toEqual({ x: 0.5, y: 0.5 });
  });

  it('clamps clicks inside the letterbox bars to the video edge', () => {
    expect(normalizeCoordinates(400, 20, rect(800, 600), 1920, 1080).y).toBe(0);
    expect(normalizeCoordinates(400, 590, rect(800, 600), 1920, 1080).y).toBe(1);
  });

  it('computes pillarbox offsets for 4:3 video in a 16:9 box', () => {
    const box = calculateRenderedVideoBox(1600, 900, 640, 480);
    expect(box.renderHeight).toBe(900);
    expect(box.renderWidth).toBe(1200);
    expect(box.offsetX).toBe(200);
    expect(box.offsetY).toBe(0);
  });

  it('round-trips across 16:9 and 4:3 displays without drift', () => {
    const normPt = normalizeCoordinates(1000, 600, rect(1920, 1080), 1280, 720);
    const ipadPt = denormalizeCoordinates(normPt, 1024, 768, 1280, 720);
    const back = normalizeCoordinates(ipadPt.x, ipadPt.y, rect(1024, 768), 1280, 720);
    expect(back.x).toBeCloseTo(normPt.x, 10);
    expect(back.y).toBeCloseTo(normPt.y, 10);
  });

  it('inverts x when mirrored and keeps y', () => {
    const a = normalizeCoordinates(600, 300, rect(800, 600), 800, 600, false);
    const b = normalizeCoordinates(600, 300, rect(800, 600), 800, 600, true);
    expect(a.x + b.x).toBeCloseTo(1, 10);
    expect(a.y).toBe(b.y);
  });

  it('falls back gracefully when video dimensions are unknown', () => {
    const box = calculateRenderedVideoBox(800, 600, 0, 0);
    expect(box.renderWidth).toBe(800);
    expect(box.offsetX).toBe(0);
  });
});
