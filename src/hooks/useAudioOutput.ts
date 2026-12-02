'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getPref, setPref } from '@/lib/persistence/prefs';


type SinkElement = HTMLMediaElement & { setSinkId?: (id: string) => Promise<void>; sinkId?: string };

export interface SpeakerDevice {
  deviceId: string;
  label: string;
}

// JSON-encoded via src/lib/persistence/prefs.ts (shared with the settings panel)
const readPref = (): string => getPref('selectedSpeakerId') ?? '';

/**
 * Enumerates audio outputs and routes registered <audio>/<video> elements to the chosen speaker via setSinkId.
 * `isSupported` is false on Safari/Firefox (no setSinkId) - hide the selector then.
 */
export function useAudioOutput() {
  const [speakers, setSpeakers] = useState<SpeakerDevice[]>([]);
  const [selectedSpeakerId, setSelectedSpeakerIdState] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const elementsRef = useRef<Set<SinkElement>>(new Set());
  const selectedRef = useRef('');
  const isSupported =
    typeof HTMLMediaElement !== 'undefined' && typeof (HTMLMediaElement.prototype as SinkElement).setSinkId === 'function';

  const applyTo = useCallback(async (el: SinkElement, id: string) => {
    if (typeof el.setSinkId !== 'function') return;
    try {
      await el.setSinkId(id || 'default');
      setError(null);
    } catch (e) {
      setError(`Could not switch speaker: ${(e as Error)?.message || 'unknown error'}`);
    }
  }, []);

  const refresh = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      const outs = devs
        .filter((d) => d.kind === 'audiooutput')
        .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Speaker ${i + 1}` }));
      setSpeakers(outs);
      // Drop a persisted speaker that is no longer present -> fall back to default
      if (selectedRef.current && !outs.some((o) => o.deviceId === selectedRef.current)) {
        selectedRef.current = '';
        setSelectedSpeakerIdState('');
        elementsRef.current.forEach((el) => void applyTo(el, ''));
      }
    } catch (e) {
      console.warn('[Audio] enumerate audiooutput failed', e);
    }
  }, [applyTo]);

  useEffect(() => {
    const stored = readPref();
    selectedRef.current = stored;
    setSelectedSpeakerIdState(stored);
    void refresh();
    const md = navigator.mediaDevices;
    md?.addEventListener?.('devicechange', refresh);
    return () => md?.removeEventListener?.('devicechange', refresh);
  }, [refresh]);

  const setSelectedSpeakerId = useCallback(
    (id: string) => {
      selectedRef.current = id;
      setSelectedSpeakerIdState(id);
      setPref('selectedSpeakerId', id || null);
      elementsRef.current.forEach((el) => void applyTo(el, id));
    },
    [applyTo]
  );

  /** Ref callback: `<audio ref={registerElement}>`. Applies the current sink immediately. */
  const registerElement = useCallback(
    (el: HTMLMediaElement | null) => {
      if (!el) return;
      const sink = el as SinkElement;
      elementsRef.current.add(sink);
      if (selectedRef.current) void applyTo(sink, selectedRef.current);
    },
    [applyTo]
  );

  const unregisterElement = useCallback((el: HTMLMediaElement | null) => {
    if (el) elementsRef.current.delete(el as SinkElement);
  }, []);

  /** Plays a short chime on the selected speaker (speaker test). */
  const playTestChime = useCallback(async () => {
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      const dest = ctx.createMediaStreamDestination();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.6);
      osc.connect(gain).connect(dest);
      osc.start();
      osc.stop(ctx.currentTime + 0.65);
      const audio = new Audio() as SinkElement;
      audio.srcObject = dest.stream;
      if (selectedRef.current) await applyTo(audio, selectedRef.current);
      await audio.play();
      setTimeout(() => void ctx.close(), 900);
    } catch (e) {
      setError(`Could not play test chime: ${(e as Error)?.message || 'unknown error'}`);
    }
  }, [applyTo]);

  return {
    speakers,
    selectedSpeakerId,
    setSelectedSpeakerId,
    registerElement,
    unregisterElement,
    refresh,
    playTestChime,
    isSupported,
    error,
  };
}
