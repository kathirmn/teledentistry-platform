import { extensionForMime } from './codecs';
import { createChunkStore, type ChunkStore } from './opfs-store';
import { patchFileHandleDuration, patchWebmDuration } from './webm-duration';
import type { SinkKind } from './types';

export interface RecordingSink {
  readonly kind: SinkKind;
  readonly fileName: string;
  /** Persist a chunk. Writes are serialized; the Blob is dropped afterwards. */
  write(chunk: Blob): Promise<void>;
  /** Periodic hint of elapsed duration (used for crash-recovery metadata). */
  noteDuration(durationMs: number): void;
  /** Finish and deliver the file to the user. Returns final size in bytes. */
  finalize(durationMs: number): Promise<{ bytes: number }>;
  /** Abandon (e.g. start failed). Deletes partial data. */
  abort(): Promise<void>;
  readonly bytesWritten: number;
  /** Present for OPFS/IndexedDB sinks. */
  readonly sessionId?: string;
}

export interface SinkOptions {
  roomId: string;
  mime: string;
  fileName: string;
  startedAt: number;
}

type AnyHandle = any;

export function hasFileSystemAccess(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function';
}

export class UserCancelledError extends Error {
  constructor() { super('Save location selection was cancelled'); this.name = 'UserCancelledError'; }
}

/* ------------------------- Tier 1: File System Access ------------------------- */

class FileSystemSink implements RecordingSink {
  readonly kind = 'filesystem' as const;
  bytesWritten = 0;
  private queue: Promise<void> = Promise.resolve();
  private failed: unknown = null;
  constructor(private handle: AnyHandle, private writable: AnyHandle, public fileName: string) {}

  write(chunk: Blob): Promise<void> {
    const p = this.queue.then(async () => {
      if (this.failed) throw this.failed;
      await this.writable.write(chunk);
      this.bytesWritten += chunk.size;
    });
    this.queue = p.catch((e) => { this.failed = e; });
    return p;
  }

  noteDuration(): void { /* nothing persisted for this tier */ }

  async finalize(durationMs: number): Promise<{ bytes: number }> {
    await this.queue;
    if (this.failed) {
      try { await this.writable.abort?.(); } catch { /* ignore */ }
      throw this.failed;
    }
    await this.writable.close();
    const patched = await patchFileHandleDuration(this.handle, durationMs);
    void patched;
    let bytes = this.bytesWritten;
    try { bytes = (await this.handle.getFile()).size; } catch { /* keep tally */ }
    return { bytes };
  }

  async abort(): Promise<void> {
    try { await this.queue; } catch { /* ignore */ }
    try { await this.writable.abort?.(); } catch { /* ignore */ }
  }
}

export async function createFileSystemSink(opts: SinkOptions): Promise<RecordingSink> {
  const ext = extensionForMime(opts.mime);
  const picker = (window as unknown as { showSaveFilePicker: (o: object) => Promise<AnyHandle> }).showSaveFilePicker;
  let handle: AnyHandle;
  try {
    handle = await picker.call(window, {
      suggestedName: opts.fileName,
      types: [
        ext === 'mp4'
          ? { description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }
          : { description: 'WebM video', accept: { 'video/webm': ['.webm'] } },
      ],
    });
  } catch (e) {
    if ((e as DOMException)?.name === 'AbortError') throw new UserCancelledError();
    throw e;
  }
  const writable = await handle.createWritable();
  return new FileSystemSink(handle, writable, (handle as { name?: string }).name || opts.fileName);
}

/* --------------------------- Tier 2: OPFS / IndexedDB --------------------------- */

export function triggerDownload(file: Blob, fileName: string): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 60_000);
}

/** Build the deliverable File from a store, patching WebM duration when possible. */
export async function buildDeliverable(store: ChunkStore, durationMs: number): Promise<File> {
  const raw = await store.getFile();
  const patched = await patchWebmDuration(raw, durationMs);
  return patched === raw ? raw : new File([patched], raw.name, { type: raw.type });
}

export const STORE_CLEANUP_DELAY_MS = 120_000;

class StoreSink implements RecordingSink {
  bytesWritten = 0;
  get sessionId(): string { return this.store.meta.id; }
  constructor(private store: ChunkStore, public fileName: string) {}
  get kind(): SinkKind { return this.store.kind; }

  async write(chunk: Blob): Promise<void> {
    await this.store.append(chunk);
    this.bytesWritten += chunk.size;
  }

  noteDuration(durationMs: number): void {
    void this.store.setDuration(durationMs).catch(() => undefined);
  }

  async finalize(durationMs: number): Promise<{ bytes: number }> {
    await this.store.complete(durationMs);
    const file = await buildDeliverable(this.store, durationMs);
    triggerDownload(file, this.fileName);
    // The download was handed to the browser. Removing the backing OPFS/IDB data
    // immediately could truncate an in-flight download, so delete after a grace
    // period. If the tab dies first, the session is still listed for recovery.
    setTimeout(() => { void this.store.remove().catch(() => undefined); }, STORE_CLEANUP_DELAY_MS);
    return { bytes: file.size };
  }

  async abort(): Promise<void> {
    try { await this.store.remove(); } catch { /* ignore */ }
  }
}

export async function createStoreSink(opts: SinkOptions, prefer?: 'opfs' | 'indexeddb'): Promise<RecordingSink> {
  const store = await createChunkStore(opts, prefer);
  return new StoreSink(store, opts.fileName);
}

/** Choose best available tier. FS Access if present, else OPFS, else IndexedDB. */
export async function createSink(opts: SinkOptions): Promise<RecordingSink> {
  if (hasFileSystemAccess()) {
    try {
      return await createFileSystemSink(opts);
    } catch (e) {
      if (e instanceof UserCancelledError) throw e;
      console.warn('[recorder] File System Access failed, using OPFS/IndexedDB fallback', e);
    }
  }
  return createStoreSink(opts);
}
