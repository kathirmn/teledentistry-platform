import { describe, it, expect } from 'vitest';
import { CODEC_LADDER, PRESETS, buildFileName, estimateMbPerMin, formatElapsed, pickCodec, sanitizeRoomId } from '../../src/lib/recording/codecs';

describe('pickCodec', () => {
  it('prefers vp9+opus', () => {
    expect(pickCodec(() => true)).toEqual({ mimeType: CODEC_LADDER[0], extension: 'webm' });
  });
  it('falls to vp8 when vp9 unsupported', () => {
    expect(pickCodec((m) => m.includes('vp8')).mimeType).toBe('video/webm;codecs=vp8,opus');
  });
  it('picks mp4 on Safari-like support', () => {
    expect(pickCodec((m) => m.startsWith('video/mp4'))).toEqual({
      mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', extension: 'mp4',
    });
  });
  it('returns browser default when nothing matches or checker throws', () => {
    expect(pickCodec(() => false)).toEqual({ mimeType: '', extension: 'webm' });
    expect(pickCodec(() => { throw new Error('x'); }).mimeType).toBe('');
  });
});

describe('buildFileName', () => {
  it('formats Teledentistry_<ROOM>_<date_time>.ext', () => {
    const d = new Date(2026, 11, 1, 14, 5);
    expect(buildFileName('CASE-XXXX', d, 'webm')).toBe('Teledentistry_CASE-XXXX_2026-12-01_1405.webm');
    expect(buildFileName('abc', d, 'mp4')).toMatch(/\.mp4$/);
  });
  it('sanitizes room ids', () => {
    expect(sanitizeRoomId('a/b c?')).toBe('a-b-c');
    expect(sanitizeRoomId('///')).toBe('ROOM');
  });
});

describe('presets', () => {
  it('has the specified bitrates', () => {
    expect(PRESETS.hd.videoBitsPerSecond).toBe(3_500_000);
    expect(PRESETS.hd.audioBitsPerSecond).toBe(128_000);
    expect(PRESETS.balanced.videoBitsPerSecond).toBe(2_000_000);
    expect(PRESETS.compact.audioBitsPerSecond).toBe(64_000);
  });
  it('estimates MB/min close to the report', () => {
    expect(estimateMbPerMin('hd')).toBeCloseTo(27.2, 1);
    expect(estimateMbPerMin('balanced')).toBeCloseTo(15.7, 1);
    expect(estimateMbPerMin('compact')).toBeCloseTo(8, 0);
  });
  it('formats elapsed', () => {
    expect(formatElapsed(14 * 60_000 + 22_000 + 3_600_000)).toBe('01:14:22');
    expect(formatElapsed(-5)).toBe('00:00:00');
  });
});
