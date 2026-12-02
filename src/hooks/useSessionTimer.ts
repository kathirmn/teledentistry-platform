'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import { formatDuration } from '@/lib/format';

/**
 * Wall-clock based session timer (immune to timer throttling in background tabs).
 * @param startedAt epoch ms the session began; defaults to hook mount time.
 */
export function useSessionTimer(startedAt?: number) {
  const startRef = useRef<number>(startedAt ?? Date.now());
  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    if (startedAt) startRef.current = startedAt;
  }, [startedAt]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const reset = useCallback(() => {
    startRef.current = Date.now();
    setNow(Date.now());
  }, []);

  const elapsedSeconds = Math.max(0, Math.floor((now - startRef.current) / 1000));
  return { elapsedSeconds, formatted: formatDuration(elapsedSeconds), startedAt: startRef.current, reset };
}
