/**
 * Raw IndexedDB case store. DB 'teledentistry', object store 'cases' keyed by roomId.
 * Everything stays on the device; records auto-expire after 24h.
 */
import type { FreezeFramePayload, ChatMessage } from '../webrtc-types';
import { CaseDetails, EMPTY_CASE_DETAILS } from './case-details';

export const DB_NAME = 'teledentistry';
export const DB_VERSION = 1;
export const STORE_CASES = 'cases';
export const CASE_TTL_MS = 24 * 60 * 60 * 1000;

export interface CaseRecord {
  roomId: string;
  snapshots: FreezeFramePayload[];
  chatMessages: ChatMessage[];
  caseDetails: CaseDetails;
  sessionStartedAt: number;
  updatedAt: number;
}

export function isIndexedDbAvailable(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;
let purgedThisSession = false;

/** Opens (and caches) the DB. Runs a TTL purge the first time it is opened. */
export function openCaseDb(): Promise<IDBDatabase> {
  if (!isIndexedDbAvailable()) return Promise.reject(new Error('IndexedDB unavailable'));
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (e) {
      reject(e);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CASES)) {
        const store = db.createObjectStore(STORE_CASES, { keyPath: 'roomId' });
        store.createIndex('updatedAt', 'updatedAt');
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    req.onblocked = () => reject(new Error('IndexedDB open blocked'));
  }).then(
    async (db) => {
      if (!purgedThisSession) {
        purgedThisSession = true;
        await purgeExpiredCases(Date.now(), CASE_TTL_MS, db).catch(() => 0);
      }
      return db;
    },
    (err) => {
      dbPromise = null;
      throw err;
    },
  );
  return dbPromise;
}

/** Closes the cached connection (used by tests and on `versionchange`). */
export async function closeCaseDb(): Promise<void> {
  if (!dbPromise) return;
  const p = dbPromise;
  dbPromise = null;
  purgedThisSession = false;
  try {
    (await p).close();
  } catch {
    /* ignore */
  }
}

export function createEmptyCase(roomId: string, now = Date.now()): CaseRecord {
  return {
    roomId,
    snapshots: [],
    chatMessages: [],
    caseDetails: { ...EMPTY_CASE_DETAILS },
    sessionStartedAt: now,
    updatedAt: now,
  };
}

/** Returns the stored case, or null when absent or older than the TTL (expired records are deleted). */
export async function getCase(roomId: string, now = Date.now(), ttlMs = CASE_TTL_MS): Promise<CaseRecord | null> {
  const db = await openCaseDb();
  const tx = db.transaction(STORE_CASES, 'readonly');
  const rec = (await reqToPromise(tx.objectStore(STORE_CASES).get(roomId))) as CaseRecord | undefined;
  if (!rec) return null;
  if (now - rec.updatedAt > ttlMs) {
    await clearCase(roomId).catch(() => undefined);
    return null;
  }
  return rec;
}

/** Inserts or replaces a case. `updatedAt` is stamped unless provided explicitly. */
export async function putCase(record: CaseRecord, stamp = true): Promise<void> {
  const db = await openCaseDb();
  const tx = db.transaction(STORE_CASES, 'readwrite');
  tx.objectStore(STORE_CASES).put(stamp ? { ...record, updatedAt: Date.now() } : record);
  await txDone(tx);
}

/** Explicit "End & Clear Case". */
export async function clearCase(roomId: string): Promise<void> {
  const db = await openCaseDb();
  const tx = db.transaction(STORE_CASES, 'readwrite');
  tx.objectStore(STORE_CASES).delete(roomId);
  await txDone(tx);
}

export async function listCaseIds(): Promise<string[]> {
  const db = await openCaseDb();
  const tx = db.transaction(STORE_CASES, 'readonly');
  return (await reqToPromise(tx.objectStore(STORE_CASES).getAllKeys())).map(String);
}

/** Deletes every record whose updatedAt is older than `ttlMs`. Returns the number removed. */
export async function purgeExpiredCases(now = Date.now(), ttlMs = CASE_TTL_MS, dbOverride?: IDBDatabase): Promise<number> {
  const db = dbOverride ?? (await openCaseDb());
  const tx = db.transaction(STORE_CASES, 'readwrite');
  const index = tx.objectStore(STORE_CASES).index('updatedAt');
  const range = IDBKeyRange.upperBound(now - ttlMs, true);
  let removed = 0;
  await new Promise<void>((resolve, reject) => {
    const cursorReq = index.openCursor(range);
    cursorReq.onsuccess = () => {
      const cur = cursorReq.result;
      if (!cur) return resolve();
      cur.delete();
      removed += 1;
      cur.continue();
    };
    cursorReq.onerror = () => reject(cursorReq.error);
  });
  await txDone(tx);
  return removed;
}

/** Dedupe by id, keeping first occurrence order; later duplicates replace earlier entries' content only if `preferLater`. */
export function mergeById<T extends { id: string }>(base: T[], incoming: T[], preferIncoming = false): T[] {
  const map = new Map<string, T>();
  for (const item of base) map.set(item.id, item);
  for (const item of incoming) {
    if (!map.has(item.id) || preferIncoming) map.set(item.id, item);
  }
  return Array.from(map.values());
}
