'use client';
/** Typed localStorage preferences + `usePreference` hook. All access is try/catch guarded. */
import { useCallback, useSyncExternalStore } from 'react';

export type ToothSystem = 'FDI' | 'Universal';
export type SnapshotBehaviour = 'open-studio' | 'save-quietly';
export type ThemeName = 'surgical-dark' | 'clinical-light' | 'high-contrast';

export interface Preferences {
  selectedIntraoralId: string | null;
  selectedWebcamId: string | null;
  selectedAudioId: string | null;
  selectedSpeakerId: string | null;
  toothSystem: ToothSystem;
  snapshotBehaviour: SnapshotBehaviour;
  theme: ThemeName;
  shutterSound: boolean;
  /** Free-form preset id owned by the recorder (e.g. 'standard' | 'high'). */
  recordingPreset: string | null;
  /** 'follow-focus' | 'pip' | 'raw' (see protocol RecordingMode). */
  recordingMode: 'follow-focus' | 'pip' | 'raw';
}

export const PREF_DEFAULTS: Preferences = {
  selectedIntraoralId: null,
  selectedWebcamId: null,
  selectedAudioId: null,
  selectedSpeakerId: null,
  toothSystem: 'FDI',
  snapshotBehaviour: 'open-studio',
  theme: 'surgical-dark',
  shutterSound: true,
  recordingPreset: null,
  recordingMode: 'follow-focus',
};

export type PrefKey = keyof Preferences;

const PREFIX = 'td:pref:';
const EVT = 'td:pref-change';

const validators: { [K in PrefKey]: (v: unknown) => v is Preferences[K] } = {
  selectedIntraoralId: (v): v is string | null => v === null || typeof v === 'string',
  selectedWebcamId: (v): v is string | null => v === null || typeof v === 'string',
  selectedAudioId: (v): v is string | null => v === null || typeof v === 'string',
  selectedSpeakerId: (v): v is string | null => v === null || typeof v === 'string',
  toothSystem: (v): v is ToothSystem => v === 'FDI' || v === 'Universal',
  snapshotBehaviour: (v): v is SnapshotBehaviour => v === 'open-studio' || v === 'save-quietly',
  theme: (v): v is ThemeName => v === 'surgical-dark' || v === 'clinical-light' || v === 'high-contrast',
  shutterSound: (v): v is boolean => typeof v === 'boolean',
  recordingPreset: (v): v is string | null => v === null || typeof v === 'string',
  recordingMode: (v): v is Preferences['recordingMode'] => v === 'follow-focus' || v === 'pip' || v === 'raw',
};

const cache = new Map<string, { raw: string | null; value: unknown }>();

export function getPref<K extends PrefKey>(key: K): Preferences[K] {
  let raw: string | null = null;
  try {
    raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(PREFIX + key);
  } catch {
    return PREF_DEFAULTS[key];
  }
  const hit = cache.get(key);
  if (hit && hit.raw === raw) return hit.value as Preferences[K];
  let value: Preferences[K] = PREF_DEFAULTS[key];
  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (validators[key](parsed)) value = parsed as Preferences[K];
    } catch {
      /* corrupted -> default */
    }
  }
  cache.set(key, { raw, value });
  return value;
}

export function setPref<K extends PrefKey>(key: K, value: Preferences[K]): void {
  try {
    if (typeof localStorage !== 'undefined') {
      if (value === null) localStorage.removeItem(PREFIX + key);
      else localStorage.setItem(PREFIX + key, JSON.stringify(value));
    }
  } catch {
    // storage blocked/full: keep an in-memory value so the UI still reacts this session
    cache.set(key, { raw: null, value });
  }
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(EVT, { detail: key }));
  } catch {
    /* ignore */
  }
}

function subscribe(cb: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(PREFIX)) cb();
  };
  window.addEventListener(EVT, cb);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(EVT, cb);
    window.removeEventListener('storage', onStorage);
  };
}

/** `const [theme, setTheme] = usePreference('theme')` — SSR-safe (returns the default on the server). */
export function usePreference<K extends PrefKey>(key: K): [Preferences[K], (v: Preferences[K]) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => getPref(key),
    () => PREF_DEFAULTS[key],
  );
  const set = useCallback((v: Preferences[K]) => setPref(key, v), [key]);
  return [value, set];
}
