'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatMessage, FreezeFramePayload } from '@/lib/webrtc-types';
import { CaseDetails, EMPTY_CASE_DETAILS, normalizeCaseDetails } from '@/lib/persistence/case-details';
import {
  CaseRecord,
  clearCase,
  getCase,
  isIndexedDbAvailable,
  mergeById,
  putCase,
} from '@/lib/persistence/case-store';

const WRITE_DEBOUNCE_MS = 300;

type SetState<T> = (v: T | ((prev: T) => T)) => void;

export interface CasePersistence {
  /** True once the stored case (if any) has been merged into state. Render a skeleton until then if you like. */
  hydrated: boolean;
  /** False when IndexedDB is unavailable/failing (private mode): state is in-memory only. */
  persistenceAvailable: boolean;
  snapshots: FreezeFramePayload[];
  setSnapshots: SetState<FreezeFramePayload[]>;
  /** Insert or replace by id (e.g. after annotating). */
  upsertSnapshot: (snap: FreezeFramePayload) => void;
  removeSnapshot: (id: string) => void;
  chatMessages: ChatMessage[];
  /** Appends, deduping by message id. */
  appendChat: (msg: ChatMessage | ChatMessage[]) => void;
  caseDetails: CaseDetails;
  updateCaseDetails: (patch: Partial<CaseDetails>) => void;
  sessionStartedAt: number;
  /** Deletes the stored case and resets in-memory state ("End & Clear Case"). */
  clear: () => Promise<void>;
}

export function useCasePersistence(roomId: string): CasePersistence {
  const [hydrated, setHydrated] = useState(false);
  const [persistenceAvailable, setPersistenceAvailable] = useState(true);
  const [snapshots, setSnapshotsState] = useState<FreezeFramePayload[]>([]);
  const [chatMessages, setChatState] = useState<ChatMessage[]>([]);
  const [caseDetails, setDetailsState] = useState<CaseDetails>(EMPTY_CASE_DETAILS);
  const [sessionStartedAt, setSessionStartedAt] = useState<number>(() => Date.now());

  const suppressRef = useRef(false); // true after clear(): don't resurrect the record until the next mutation
  const latestRef = useRef<CaseRecord | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const availableRef = useRef(true);
  const roomRef = useRef(roomId);

  const markFailure = useCallback(() => {
    availableRef.current = false;
    setPersistenceAvailable(false);
  }, []);

  // Hydrate when the room changes
  useEffect(() => {
    roomRef.current = roomId;
    let cancelled = false;
    setHydrated(false);
    if (!roomId || !isIndexedDbAvailable()) {
      if (!isIndexedDbAvailable()) markFailure();
      setHydrated(true);
      return;
    }
    getCase(roomId)
      .then((rec) => {
        if (cancelled) return;
        if (rec) {
          // Merge with anything that arrived before hydration finished (live data wins on id clash)
          setSnapshotsState((cur) => mergeById(rec.snapshots, cur, true));
          setChatState((cur) => mergeChat(rec.chatMessages, cur));
          setDetailsState((cur) => (isEmptyDetails(cur) ? normalizeCaseDetails(rec.caseDetails) : cur));
          setSessionStartedAt(rec.sessionStartedAt);
        }
      })
      .catch(() => {
        if (!cancelled) markFailure();
      })
      .finally(() => {
        if (!cancelled) setHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, [roomId, markFailure]);

  const flush = useCallback(async () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const rec = latestRef.current;
    if (!rec || !availableRef.current || suppressRef.current) return;
    try {
      await putCase(rec);
    } catch {
      markFailure();
    }
  }, [markFailure]);

  // Debounced write on any state change (after hydration)
  useEffect(() => {
    if (!hydrated || !roomId) return;
    latestRef.current = { roomId, snapshots, chatMessages, caseDetails, sessionStartedAt, updatedAt: Date.now() };
    if (suppressRef.current || !availableRef.current) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void flush(), WRITE_DEBOUNCE_MS);
  }, [hydrated, roomId, snapshots, chatMessages, caseDetails, sessionStartedAt, flush]);

  // Flush pending write on tab hide / unmount
  useEffect(() => {
    const onHide = () => {
      if (timerRef.current) void flush();
    };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onHide);
      if (timerRef.current) void flush();
    };
  }, [flush]);

  const setSnapshots = useCallback<SetState<FreezeFramePayload[]>>((v) => {
    suppressRef.current = false;
    setSnapshotsState(v);
  }, []);

  const upsertSnapshot = useCallback((snap: FreezeFramePayload) => {
    suppressRef.current = false;
    setSnapshotsState((cur) => {
      const i = cur.findIndex((s) => s.id === snap.id);
      if (i === -1) return [...cur, snap];
      const next = cur.slice();
      next[i] = snap;
      return next;
    });
  }, []);

  const removeSnapshot = useCallback((id: string) => {
    suppressRef.current = false;
    setSnapshotsState((cur) => cur.filter((s) => s.id !== id));
  }, []);

  const appendChat = useCallback((msg: ChatMessage | ChatMessage[]) => {
    const list = Array.isArray(msg) ? msg : [msg];
    if (list.length === 0) return;
    suppressRef.current = false;
    setChatState((cur) => {
      const merged = mergeById(cur, list);
      return merged.length === cur.length ? cur : merged;
    });
  }, []);

  const updateCaseDetails = useCallback((patch: Partial<CaseDetails>) => {
    suppressRef.current = false;
    setDetailsState((cur) => normalizeCaseDetails({ ...cur, ...patch }));
  }, []);

  const clear = useCallback(async () => {
    suppressRef.current = true;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    latestRef.current = null;
    setSnapshotsState([]);
    setChatState([]);
    setDetailsState(EMPTY_CASE_DETAILS);
    setSessionStartedAt(Date.now());
    if (isIndexedDbAvailable()) {
      try {
        await clearCase(roomRef.current);
      } catch {
        markFailure();
      }
    }
  }, [markFailure]);

  return useMemo(
    () => ({
      hydrated,
      persistenceAvailable,
      snapshots,
      setSnapshots,
      upsertSnapshot,
      removeSnapshot,
      chatMessages,
      appendChat,
      caseDetails,
      updateCaseDetails,
      sessionStartedAt,
      clear,
    }),
    [
      hydrated, persistenceAvailable, snapshots, setSnapshots, upsertSnapshot, removeSnapshot,
      chatMessages, appendChat, caseDetails, updateCaseDetails, sessionStartedAt, clear,
    ],
  );
}

function isEmptyDetails(d: CaseDetails): boolean {
  return (Object.keys(EMPTY_CASE_DETAILS) as Array<keyof CaseDetails>).every((k) => d[k] === '');
}

function mergeChat(stored: ChatMessage[], live: ChatMessage[]): ChatMessage[] {
  return mergeById(stored, live).sort((a, b) => a.timestamp - b.timestamp);
}
