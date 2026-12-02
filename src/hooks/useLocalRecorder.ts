'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RecordingStatePayload } from '../lib/protocol';
import type { ParticipantRole } from '../lib/webrtc-types';
import type { Compositor } from '../lib/recording/compositor';
import { PRESETS, TIMESLICE_MS, buildFileName, pickCodec } from '../lib/recording/codecs';
import { createSink, triggerDownload, buildDeliverable, STORE_CLEANUP_DELAY_MS, UserCancelledError, type RecordingSink } from '../lib/recording/sinks';
import { listStoredSessions, openChunkStore } from '../lib/recording/opfs-store';
import { getStorageEstimate } from '../lib/recording/storage-estimate';
import type {
  QualityPreset, RecorderStatus, RecordingMode, RecoverableRecording, SavedInfo, SinkKind, StartOptions, StorageEstimateInfo,
} from '../lib/recording/types';
import { useAudioMixer } from './useAudioMixer';

export interface UseLocalRecorderOptions {
  roomId: string;
  /** Called every frame in follow-focus mode: the stream currently focused in the dashboard. */
  getFocusedStream: () => MediaStream | null;
  intraoralStream: MediaStream | null;
  /** Webcam (junior) or senior camera, used for the PiP corner. */
  secondaryStream: MediaStream | null;
  localAudioStream: MediaStream | null;
  remoteAudioStreams: MediaStream[];
  isAudioMuted: boolean;
  /** Telestration canvas (burn-in). Drawn scaled over the main video area. */
  getOverlayCanvas?: () => HTMLCanvasElement | null;
  /** Used to build the RecordingStatePayload. */
  startedBy?: string;
  startedByRole?: ParticipantRole;
  onStateChange?: (payload: RecordingStatePayload | null) => void;
  onSaved?: (info: SavedInfo) => void;
  onError?: (err: Error) => void;
}

export interface UseLocalRecorderResult {
  status: RecorderStatus;
  elapsedMs: number;
  bytesWritten: number;
  sink: SinkKind | null;
  mode: RecordingMode;
  preset: QualityPreset;
  start: (opts: StartOptions) => Promise<void>;
  pause: () => void;
  resume: () => void;
  stop: () => Promise<void>;
  error: Error | null;
  recoverable: RecoverableRecording[];
  recover: (id: string) => Promise<void>;
  discard: (id: string) => Promise<void>;
  storageEstimate: StorageEstimateInfo | null;
  refreshStorageEstimate: () => Promise<void>;
}

interface Session {
  recorder: MediaRecorder;
  sink: RecordingSink;
  compositor: Compositor | null;
  mode: RecordingMode;
  startedAt: number;
  segStart: number | null; // performance.now() when current running segment began
  accumulated: number;
  writeChain: Promise<void>;
  writeError: Error | null;
  ending: boolean;
}

export function useLocalRecorder(options: UseLocalRecorderOptions): UseLocalRecorderResult {
  const opts = useRef(options);
  opts.current = options;

  const [status, setStatus] = useState<RecorderStatus>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [bytesWritten, setBytesWritten] = useState(0);
  const [sinkKind, setSinkKind] = useState<SinkKind | null>(null);
  const [mode, setMode] = useState<RecordingMode>('follow-focus');
  const [preset, setPreset] = useState<QualityPreset>('hd');
  const [error, setError] = useState<Error | null>(null);
  const [recoverable, setRecoverable] = useState<RecoverableRecording[]>([]);
  const [storageEstimate, setStorageEstimate] = useState<StorageEstimateInfo | null>(null);

  const statusRef = useRef<RecorderStatus>('idle');
  const session = useRef<Session | null>(null);
  const tickTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastNote = useRef(0);
  const mixer = useAudioMixer({
    localAudioStream: options.localAudioStream,
    remoteAudioStreams: options.remoteAudioStreams,
    isAudioMuted: options.isAudioMuted,
  });
  const mixerRef = useRef(mixer);
  mixerRef.current = mixer;

  const setStatusBoth = useCallback((s: RecorderStatus) => {
    statusRef.current = s;
    setStatus(s);
  }, []);

  const elapsedOf = (s: Session) => s.accumulated + (s.segStart != null ? performance.now() - s.segStart : 0);

  const emitState = useCallback((paused: boolean, isRec: boolean) => {
    const o = opts.current;
    const s = session.current;
    if (!o.onStateChange) return;
    if (!isRec || !s) { o.onStateChange(null); return; }
    o.onStateChange({
      isRecording: true,
      isPaused: paused,
      startedBy: o.startedBy ?? 'Unknown',
      startedByRole: o.startedByRole ?? 'junior-dentist',
      mode: s.mode,
      timestamp: Date.now(),
    });
  }, []);

  const refreshStorageEstimate = useCallback(async () => {
    setStorageEstimate(await getStorageEstimate());
  }, []);

  const refreshRecoverable = useCallback(async () => {
    try {
      const active = session.current?.sink.sessionId;
      const rows = await listStoredSessions();
      setRecoverable(
        rows
          .filter((m) => m.id !== active)
          .map((m) => ({
            id: m.id, bytes: m.bytes, startedAt: m.startedAt, roomId: m.roomId, mime: m.mime,
            durationMs: m.durationMs, storage: m.storage,
          })),
      );
    } catch {
      setRecoverable([]);
    }
  }, []);

  useEffect(() => {
    void refreshRecoverable();
    void refreshStorageEstimate();
  }, [refreshRecoverable, refreshStorageEstimate]);

  const clearTimers = () => {
    if (tickTimer.current) clearInterval(tickTimer.current);
    tickTimer.current = null;
  };

  const teardown = useCallback(async () => {
    clearTimers();
    const s = session.current;
    session.current = null;
    s?.compositor?.stop();
    await mixerRef.current.stop();
  }, []);

  /** Stop the recorder and wait until every chunk has been handed to the sink. */
  const drain = (s: Session): Promise<void> =>
    new Promise<void>((resolve) => {
      const done = () => { s.writeChain.then(() => resolve(), () => resolve()); };
      if (s.recorder.state === 'inactive') { done(); return; }
      s.recorder.addEventListener('stop', done, { once: true });
      try { s.recorder.stop(); } catch { done(); }
    });

  const finish = useCallback(async (failure: Error | null) => {
    const s = session.current;
    if (!s || s.ending) return;
    s.ending = true;
    const wasFailure = failure ?? s.writeError;
    setStatusBoth('finalizing');
    if (s.segStart != null) { s.accumulated += performance.now() - s.segStart; s.segStart = null; }
    const durationMs = Math.round(s.accumulated);
    clearTimers();
    try {
      await drain(s);
      const { bytes } = await s.sink.finalize(durationMs);
      setBytesWritten(bytes);
      opts.current.onSaved?.({ fileName: s.sink.fileName, bytes, durationMs, sink: s.sink.kind });
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      setError(err);
      opts.current.onError?.(err);
      await teardown();
      emitState(false, false);
      setStatusBoth('error');
      void refreshRecoverable();
      return;
    }
    await teardown();
    emitState(false, false);
    if (wasFailure) {
      setError(wasFailure);
      opts.current.onError?.(wasFailure);
      setStatusBoth('error');
    } else {
      setStatusBoth('idle');
    }
    setSinkKind(null);
    void refreshStorageEstimate();
    void refreshRecoverable();
  }, [emitState, refreshRecoverable, refreshStorageEstimate, setStatusBoth, teardown]);

  const start = useCallback(async (startOpts: StartOptions) => {
    if (statusRef.current !== 'idle' && statusRef.current !== 'error') return;
    setError(null);
    setStatusBoth('preflight');
    setMode(startOpts.mode);
    setPreset(startOpts.preset);
    setElapsedMs(0);
    setBytesWritten(0);
    const o = opts.current;
    const cfg = PRESETS[startOpts.preset];
    let sink: RecordingSink | null = null;
    let compositor: Compositor | null = null;
    try {
      const codec = pickCodec();
      const startedAt = Date.now();
      const fileName = buildFileName(o.roomId, new Date(startedAt), codec.extension);

      if (startOpts.mode === 'raw') {
        const live = o.intraoralStream?.getVideoTracks().some((t) => t.readyState === 'live');
        if (!live) throw new Error('No live intraoral camera feed to record in Raw mode.');
      }

      // Sink first: showSaveFilePicker needs the click's transient user activation.
      sink = await createSink({ roomId: o.roomId, mime: codec.mimeType || 'video/webm', fileName, startedAt });
      setSinkKind(sink.kind);
      void refreshStorageEstimate();

      const audioStream = await mixerRef.current.start();
      let videoTrack: MediaStreamTrack;
      if (startOpts.mode === 'raw') {
        videoTrack = o.intraoralStream!.getVideoTracks().find((t) => t.readyState === 'live')!;
      } else {
        const { Compositor: CompositorImpl } = await import('../lib/recording/compositor');
        compositor = new CompositorImpl({
          width: cfg.width, height: cfg.height, fps: cfg.fps,
          mode: startOpts.mode,
          roomId: o.roomId,
          watermark: startOpts.watermark,
          burnIn: startOpts.burnIn,
          getFocusedStream: () => opts.current.getFocusedStream(),
          getIntraoralStream: () => opts.current.intraoralStream,
          getSecondaryStream: () => opts.current.secondaryStream,
          getOverlayCanvas: () => opts.current.getOverlayCanvas?.() ?? null,
        });
        compositor.start();
        videoTrack = compositor.stream.getVideoTracks()[0];
      }
      const combined = new MediaStream([videoTrack, ...audioStream.getAudioTracks()]);

      let recorder: MediaRecorder;
      const recOpts: MediaRecorderOptions = {
        videoBitsPerSecond: cfg.videoBitsPerSecond,
        audioBitsPerSecond: cfg.audioBitsPerSecond,
      };
      if (codec.mimeType) recOpts.mimeType = codec.mimeType;
      try {
        recorder = new MediaRecorder(combined, recOpts);
      } catch {
        recorder = new MediaRecorder(combined); // browser default
      }

      const s: Session = {
        recorder, sink, compositor, mode: startOpts.mode, startedAt,
        segStart: null, accumulated: 0, writeChain: Promise.resolve(), writeError: null, ending: false,
      };
      session.current = s;

      recorder.ondataavailable = (ev: BlobEvent) => {
        const blob = ev.data;
        if (!blob || blob.size === 0) return;
        s.writeChain = s.writeChain.then(async () => {
          if (s.writeError) return;
          try {
            await s.sink.write(blob);
            setBytesWritten(s.sink.bytesWritten);
          } catch (e) {
            s.writeError = e instanceof Error ? e : new Error(String(e));
            void finish(s.writeError);
          }
        });
      };
      recorder.onerror = (ev: Event) => {
        const err = (ev as unknown as { error?: Error }).error ?? new Error('MediaRecorder error');
        void finish(err);
      };

      recorder.start(TIMESLICE_MS);
      s.segStart = performance.now();
      lastNote.current = 0;
      tickTimer.current = setInterval(() => {
        const cur = session.current;
        if (!cur) return;
        const el = elapsedOf(cur);
        setElapsedMs(el);
        if (el - lastNote.current >= TIMESLICE_MS) { lastNote.current = el; cur.sink.noteDuration(Math.round(el)); }
      }, 500);
      setStatusBoth('recording');
      emitState(false, true);
    } catch (e) {
      compositor?.stop();
      await mixerRef.current.stop();
      session.current = null;
      clearTimers();
      if (sink) await sink.abort();
      setSinkKind(null);
      if (e instanceof UserCancelledError) { setStatusBoth('idle'); return; }
      const err = e instanceof Error ? e : new Error(String(e));
      setError(err);
      setStatusBoth('error');
      opts.current.onError?.(err);
    }
  }, [emitState, finish, refreshStorageEstimate, setStatusBoth]);

  const pause = useCallback(() => {
    const s = session.current;
    if (!s || statusRef.current !== 'recording') return;
    try { s.recorder.pause(); } catch { return; }
    s.compositor?.setPaused(true);
    if (s.segStart != null) { s.accumulated += performance.now() - s.segStart; s.segStart = null; }
    setElapsedMs(s.accumulated);
    setStatusBoth('paused');
    emitState(true, true);
  }, [emitState, setStatusBoth]);

  const resume = useCallback(() => {
    const s = session.current;
    if (!s || statusRef.current !== 'paused') return;
    try { s.recorder.resume(); } catch { return; }
    s.compositor?.setPaused(false);
    s.segStart = performance.now();
    setStatusBoth('recording');
    emitState(false, true);
  }, [emitState, setStatusBoth]);

  const stop = useCallback(async () => {
    if (statusRef.current !== 'recording' && statusRef.current !== 'paused') return;
    await finish(null);
  }, [finish]);

  // Best-effort auto-stop when the page goes away.
  useEffect(() => {
    const onLeave = () => {
      const s = session.current;
      if (!s || s.ending) return;
      try { s.sink.noteDuration(Math.round(elapsedOf(s))); } catch { /* ignore */ }
      void finish(null);
    };
    window.addEventListener('pagehide', onLeave);
    window.addEventListener('beforeunload', onLeave);
    return () => {
      window.removeEventListener('pagehide', onLeave);
      window.removeEventListener('beforeunload', onLeave);
    };
  }, [finish]);

  // Unmount while recording: save what we have.
  useEffect(() => () => {
    const s = session.current;
    if (s && !s.ending) void finish(null);
  }, [finish]);

  const recover = useCallback(async (id: string) => {
    const rows = await listStoredSessions();
    const meta = rows.find((m) => m.id === id);
    if (!meta) { await refreshRecoverable(); return; }
    try {
      const store = await openChunkStore(meta);
      const file = await buildDeliverable(store, meta.durationMs);
      triggerDownload(file, meta.fileName);
      setTimeout(() => { void store.remove().catch(() => undefined); }, STORE_CLEANUP_DELAY_MS);
      setRecoverable((r) => r.filter((x) => x.id !== id));
      opts.current.onSaved?.({ fileName: meta.fileName, bytes: file.size, durationMs: meta.durationMs, sink: meta.storage });
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      setError(err);
      opts.current.onError?.(err);
    }
  }, [refreshRecoverable]);

  const discard = useCallback(async (id: string) => {
    try {
      const rows = await listStoredSessions();
      const meta = rows.find((m) => m.id === id);
      if (meta) await (await openChunkStore(meta)).remove();
    } catch (e) {
      console.warn('[recorder] discard failed', e);
    }
    setRecoverable((r) => r.filter((x) => x.id !== id));
  }, []);

  return {
    status, elapsedMs, bytesWritten, sink: sinkKind, mode, preset,
    start, pause, resume, stop, error, recoverable, recover, discard,
    storageEstimate, refreshStorageEstimate,
  };
}
