'use client';

import { useCallback, useEffect, useRef } from 'react';
import { AudioMixer } from '../lib/recording/audio-mixer';

export interface UseAudioMixerOptions {
  localAudioStream: MediaStream | null;
  remoteAudioStreams: MediaStream[];
  isAudioMuted: boolean;
}

/**
 * Lazily creates an AudioMixer on `start()` (call from a click handler so the
 * AudioContext can resume) and keeps it in sync with the latest inputs,
 * including tracks added/removed on the remote streams after start.
 */
export function useAudioMixer({ localAudioStream, remoteAudioStreams, isAudioMuted }: UseAudioMixerOptions) {
  const mixerRef = useRef<AudioMixer | null>(null);
  const inputs = useRef({ localAudioStream, remoteAudioStreams, isAudioMuted });
  inputs.current = { localAudioStream, remoteAudioStreams, isAudioMuted };

  const sync = useCallback(() => {
    const m = mixerRef.current;
    if (!m) return;
    const i = inputs.current;
    m.setMuted(i.isAudioMuted);
    m.setLocal(i.localAudioStream);
    m.setRemotes(i.remoteAudioStreams);
  }, []);

  const start = useCallback(async (): Promise<MediaStream> => {
    if (!mixerRef.current) mixerRef.current = new AudioMixer();
    await mixerRef.current.resume();
    sync();
    return mixerRef.current.stream;
  }, [sync]);

  const stop = useCallback(async () => {
    const m = mixerRef.current;
    mixerRef.current = null;
    if (m) await m.close();
  }, []);

  // Re-sync whenever inputs change (identity of arrays/streams).
  useEffect(() => { sync(); }, [localAudioStream, remoteAudioStreams, isAudioMuted, sync]);

  // Remote tracks can arrive on an existing MediaStream: listen for add/remove.
  useEffect(() => {
    const all = [localAudioStream, ...remoteAudioStreams].filter((s): s is MediaStream => !!s);
    const h = () => sync();
    all.forEach((s) => { s.addEventListener('addtrack', h); s.addEventListener('removetrack', h); });
    return () => all.forEach((s) => { s.removeEventListener('addtrack', h); s.removeEventListener('removetrack', h); });
  }, [localAudioStream, remoteAudioStreams, sync]);

  useEffect(() => () => { void mixerRef.current?.close(); mixerRef.current = null; }, []);

  return { start, stop };
}
