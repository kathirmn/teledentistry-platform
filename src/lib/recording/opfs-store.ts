/**
 * Crash-safe chunk stores for recordings: OPFS (preferred) and IndexedDB.
 * Neither keeps chunks in JS memory: each chunk is persisted as soon as it arrives.
 */
import type { SessionMeta } from './types';

const OPFS_DIR = 'teledentistry-recordings';
const IDB_NAME = 'teledentistry-recorder';
const IDB_VERSION = 1;

export interface ChunkStore {
  readonly kind: 'opfs' | 'indexeddb';
  readonly meta: SessionMeta;
  append(chunk: Blob): Promise<void>;
  /** Record current elapsed duration (used for crash recovery + header patching). */
  setDuration(durationMs: number): Promise<void>;
  /** Mark completed. */
  complete(durationMs: number): Promise<void>;
  getFile(): Promise<File>;
  remove(): Promise<void>;
}

export interface StoreInit {
  roomId: string;
  mime: string;
  fileName: string;
  startedAt: number;
}

export function newSessionId(): string {
  const rnd =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  return `rec-${rnd}`;
}

/* ------------------------------ capability checks ------------------------------ */

export function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

/** OPFS usable from the main thread (needs FileSystemFileHandle.createWritable; absent in older Safari). */
export function isOpfsAvailable(): boolean {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return false;
    const proto = (globalThis as unknown as { FileSystemFileHandle?: { prototype: object } }).FileSystemFileHandle?.prototype;
    return !!proto && 'createWritable' in proto;
  } catch {
    return false;
  }
}

/* ----------------------------------- OPFS ----------------------------------- */

type AnyHandle = any; // File System Access typings are not in the default TS lib.

async function opfsDir(create = true): Promise<AnyHandle> {
  const root: AnyHandle = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(OPFS_DIR, { create });
}

class OpfsStore implements ChunkStore {
  readonly kind = 'opfs' as const;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(public meta: SessionMeta, private dir: AnyHandle) {}

  private dataName() { return `${this.meta.id}.bin`; }
  private metaName() { return `${this.meta.id}.json`; }

  private async writeMeta(): Promise<void> {
    this.meta.updatedAt = Date.now();
    const fh = await this.dir.getFileHandle(this.metaName(), { create: true });
    const w = await fh.createWritable();
    await w.write(JSON.stringify(this.meta));
    await w.close();
  }

  static async create(meta: SessionMeta): Promise<OpfsStore> {
    const dir = await opfsDir(true);
    const s = new OpfsStore(meta, dir);
    const fh = await dir.getFileHandle(s.dataName(), { create: true });
    const w = await fh.createWritable();
    await w.close();
    await s.writeMeta();
    return s;
  }

  static async open(meta: SessionMeta): Promise<OpfsStore> {
    return new OpfsStore(meta, await opfsDir(false));
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => undefined);
    return p;
  }

  append(chunk: Blob): Promise<void> {
    return this.serial(async () => {
      const fh = await this.dir.getFileHandle(this.dataName());
      const w = await fh.createWritable({ keepExistingData: true });
      try {
        await w.write({ type: 'write', position: this.meta.bytes, data: chunk });
        await w.close();
      } catch (e) {
        try { await w.abort(); } catch { /* ignore */ }
        throw e;
      }
      this.meta.bytes += chunk.size;
      await this.writeMeta();
    });
  }

  setDuration(durationMs: number): Promise<void> {
    return this.serial(async () => { this.meta.durationMs = durationMs; await this.writeMeta(); });
  }

  complete(durationMs: number): Promise<void> {
    return this.serial(async () => {
      this.meta.durationMs = durationMs;
      this.meta.status = 'completed';
      await this.writeMeta();
    });
  }

  async getFile(): Promise<File> {
    await this.queue;
    const fh = await this.dir.getFileHandle(this.dataName());
    const f: File = await fh.getFile();
    return new File([f], this.meta.fileName, { type: this.meta.mime || 'video/webm' });
  }

  async remove(): Promise<void> {
    await this.queue.catch(() => undefined);
    for (const n of [this.dataName(), this.metaName()]) {
      try { await this.dir.removeEntry(n); } catch { /* already gone */ }
    }
  }
}

async function listOpfs(): Promise<SessionMeta[]> {
  if (!isOpfsAvailable()) return [];
  try {
    const dir = await opfsDir(false);
    const out: SessionMeta[] = [];
    for await (const [name, handle] of dir.entries() as AsyncIterable<[string, AnyHandle]>) {
      if (!name.endsWith('.json') || handle.kind !== 'file') continue;
      try {
        const text = await (await handle.getFile()).text();
        const meta = JSON.parse(text) as SessionMeta;
        if (meta?.id) out.push({ ...meta, storage: 'opfs' });
      } catch { /* corrupt meta: ignore */ }
    }
    return out;
  } catch {
    return []; // directory does not exist yet
  }
}

/* --------------------------------- IndexedDB --------------------------------- */

function idbOpen(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('sessions')) db.createObjectStore('sessions', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function chunkKey(id: string, seq: number): string {
  return `${id}:${String(seq).padStart(8, '0')}`;
}

class IdbStore implements ChunkStore {
  readonly kind = 'indexeddb' as const;
  private queue: Promise<unknown> = Promise.resolve();
  private seq = 0;
  constructor(public meta: SessionMeta, private db: IDBDatabase) {}

  static async create(meta: SessionMeta): Promise<IdbStore> {
    const db = await idbOpen();
    const s = new IdbStore(meta, db);
    await s.putMeta();
    return s;
  }

  static async open(meta: SessionMeta): Promise<IdbStore> {
    return new IdbStore(meta, await idbOpen());
  }

  private putMeta(): Promise<void> {
    this.meta.updatedAt = Date.now();
    const tx = this.db.transaction('sessions', 'readwrite');
    tx.objectStore('sessions').put({ ...this.meta });
    return txDone(tx);
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => undefined);
    return p;
  }

  append(chunk: Blob): Promise<void> {
    return this.serial(async () => {
      // ArrayBuffer rather than Blob: Safari's IndexedDB has long-standing Blob persistence bugs.
      const data = await chunk.arrayBuffer();
      this.meta.bytes += chunk.size;
      this.meta.updatedAt = Date.now();
      const tx = this.db.transaction(['chunks', 'sessions'], 'readwrite');
      tx.objectStore('chunks').put({ key: chunkKey(this.meta.id, this.seq++), data });
      tx.objectStore('sessions').put({ ...this.meta });
      await txDone(tx);
    });
  }

  setDuration(durationMs: number): Promise<void> {
    return this.serial(async () => { this.meta.durationMs = durationMs; await this.putMeta(); });
  }

  complete(durationMs: number): Promise<void> {
    return this.serial(async () => {
      this.meta.durationMs = durationMs;
      this.meta.status = 'completed';
      await this.putMeta();
    });
  }

  async getFile(): Promise<File> {
    await this.queue;
    const parts: Blob[] = await new Promise((resolve, reject) => {
      const out: Blob[] = [];
      const tx = this.db.transaction('chunks', 'readonly');
      const range = IDBKeyRange.bound(`${this.meta.id}:`, `${this.meta.id}:￿`);
      const req = tx.objectStore('chunks').openCursor(range);
      req.onsuccess = () => {
        const cur = req.result;
        if (cur) { out.push(new Blob([(cur.value as { data: ArrayBuffer }).data])); cur.continue(); } else resolve(out);
      };
      req.onerror = () => reject(req.error);
    });
    return new File(parts, this.meta.fileName, { type: this.meta.mime || 'video/webm' });
  }

  async remove(): Promise<void> {
    await this.queue.catch(() => undefined);
    const tx = this.db.transaction(['chunks', 'sessions'], 'readwrite');
    tx.objectStore('chunks').delete(IDBKeyRange.bound(`${this.meta.id}:`, `${this.meta.id}:￿`));
    tx.objectStore('sessions').delete(this.meta.id);
    await txDone(tx);
    this.db.close();
  }
}

async function listIdb(): Promise<SessionMeta[]> {
  if (!isIndexedDbAvailable()) return [];
  try {
    const db = await idbOpen();
    const rows: SessionMeta[] = await new Promise((resolve, reject) => {
      const req = db.transaction('sessions', 'readonly').objectStore('sessions').getAll();
      req.onsuccess = () => resolve(req.result as SessionMeta[]);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rows.map((m) => ({ ...m, storage: 'indexeddb' as const }));
  } catch {
    return [];
  }
}

/* ------------------------------------ API ------------------------------------ */

export async function createChunkStore(
  init: StoreInit,
  prefer?: 'opfs' | 'indexeddb',
): Promise<ChunkStore> {
  const base = {
    id: newSessionId(),
    status: 'recording' as const,
    mime: init.mime,
    startedAt: init.startedAt,
    roomId: init.roomId,
    bytes: 0,
    durationMs: 0,
    fileName: init.fileName,
    updatedAt: Date.now(),
  };
  if (prefer !== 'indexeddb' && isOpfsAvailable()) {
    try {
      return await OpfsStore.create({ ...base, storage: 'opfs' });
    } catch (e) {
      console.warn('[recorder] OPFS unavailable, falling back to IndexedDB', e);
    }
  }
  if (!isIndexedDbAvailable()) throw new Error('No local storage backend available (OPFS and IndexedDB both missing).');
  return IdbStore.create({ ...base, storage: 'indexeddb' });
}

export async function openChunkStore(meta: SessionMeta): Promise<ChunkStore> {
  return meta.storage === 'opfs' ? OpfsStore.open(meta) : IdbStore.open(meta);
}

/** All sessions left in OPFS + IndexedDB (status 'recording' = crashed, 'completed' = save not confirmed). */
export async function listStoredSessions(): Promise<SessionMeta[]> {
  const [a, b] = await Promise.all([listOpfs(), listIdb()]);
  return [...a, ...b].filter((m) => m.bytes > 0).sort((x, y) => y.startedAt - x.startedAt);
}
