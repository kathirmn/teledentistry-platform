import type { RecordingMode } from '../protocol';

export type { RecordingMode };

export type RecorderStatus = 'idle' | 'preflight' | 'recording' | 'paused' | 'finalizing' | 'error';
export type QualityPreset = 'hd' | 'balanced' | 'compact';
export type SinkKind = 'filesystem' | 'opfs' | 'indexeddb';

export interface PresetConfig {
  id: QualityPreset;
  label: string;
  description: string;
  videoBitsPerSecond: number;
  audioBitsPerSecond: number;
  width: number;
  height: number;
  fps: number;
}

export interface StartOptions {
  mode: RecordingMode;
  preset: QualityPreset;
  /** Burn live telestration markings into the video (canvas modes only). */
  burnIn: boolean;
  /** Burn `Room ID | ISO timestamp` into the video (canvas modes only). */
  watermark: boolean;
}

export interface SavedInfo {
  fileName: string;
  bytes: number;
  durationMs: number;
  sink: SinkKind;
}

export interface RecoverableRecording {
  id: string;
  bytes: number;
  startedAt: number;
  roomId: string;
  mime: string;
  durationMs: number;
  storage: 'opfs' | 'indexeddb';
}

/** Persisted metadata for OPFS / IndexedDB sessions. */
export interface SessionMeta {
  id: string;
  status: 'recording' | 'completed';
  mime: string;
  startedAt: number;
  roomId: string;
  bytes: number;
  durationMs: number;
  fileName: string;
  storage: 'opfs' | 'indexeddb';
  updatedAt: number;
}

export interface StorageEstimateInfo {
  supported: boolean;
  quotaBytes: number | null;
  usageBytes: number | null;
  freeBytes: number | null;
  lowSpace: boolean;
}
