import type { PresetConfig, QualityPreset } from './types';

export const CODEC_LADDER = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
] as const;

export const TIMESLICE_MS = 3000;

export const PRESETS: Record<QualityPreset, PresetConfig> = {
  hd: {
    id: 'hd',
    label: 'Diagnostic HD',
    description: '1080p, 3.5 Mbps video, 128 kbps audio',
    videoBitsPerSecond: 3_500_000,
    audioBitsPerSecond: 128_000,
    width: 1920,
    height: 1080,
    fps: 30,
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    description: '720p, 2.0 Mbps video, 96 kbps audio',
    videoBitsPerSecond: 2_000_000,
    audioBitsPerSecond: 96_000,
    width: 1280,
    height: 720,
    fps: 30,
  },
  compact: {
    id: 'compact',
    label: 'Compact Archive',
    description: '720p, 1.0 Mbps video, 64 kbps audio',
    videoBitsPerSecond: 1_000_000,
    audioBitsPerSecond: 64_000,
    width: 1280,
    height: 720,
    fps: 24,
  },
};

export interface PickedCodec {
  /** '' means: let the browser choose its default. */
  mimeType: string;
  extension: 'webm' | 'mp4';
}

export function extensionForMime(mime: string): 'webm' | 'mp4' {
  return mime.toLowerCase().includes('mp4') ? 'mp4' : 'webm';
}

export function pickCodec(
  isTypeSupported?: (mime: string) => boolean,
): PickedCodec {
  const check =
    isTypeSupported ??
    (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
      ? (m: string) => MediaRecorder.isTypeSupported(m)
      : undefined);
  if (check) {
    for (const mime of CODEC_LADDER) {
      try {
        if (check(mime)) return { mimeType: mime, extension: extensionForMime(mime) };
      } catch {
        /* try next */
      }
    }
  }
  return { mimeType: '', extension: 'webm' };
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function sanitizeRoomId(roomId: string): string {
  const s = roomId.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return s || 'ROOM';
}

/** `Teledentistry_<ROOM>_<YYYY-MM-DD_HHmm>.webm|mp4` using local time. */
export function buildFileName(roomId: string, date: Date, extension: 'webm' | 'mp4'): string {
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`;
  return `Teledentistry_${sanitizeRoomId(roomId)}_${stamp}.${extension}`;
}

/** Approximate size per minute in MB for a preset (video + audio). */
export function estimateMbPerMin(preset: QualityPreset | PresetConfig): number {
  const p = typeof preset === 'string' ? PRESETS[preset] : preset;
  return ((p.videoBitsPerSecond + p.audioBitsPerSecond) * 60) / 8 / 1_000_000;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(0, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}
