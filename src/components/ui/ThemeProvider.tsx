'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { usePathname } from 'next/navigation';

export type Theme = 'operatory-dark' | 'clinical-light' | 'high-contrast';
export type ThemeSelection = Theme | 'auto';

export const THEMES: ReadonlyArray<{ id: ThemeSelection; label: string }> = [
  { id: 'auto', label: 'Auto (by screen)' },
  { id: 'clinical-light', label: 'Clinical Light' },
  { id: 'operatory-dark', label: 'Operatory Dark' },
  { id: 'high-contrast', label: 'High Contrast AAA' },
];

export const THEME_STORAGE_KEY = 'td:theme';
export const DEFAULT_THEME: Theme = 'clinical-light';

export function routeDefaultTheme(pathname: string | null | undefined): Theme {
  return pathname && pathname.startsWith('/room') ? 'operatory-dark' : 'clinical-light';
}

function normalizeTheme(v: unknown): Theme | null {
  if (v === 'clinical-light' || v === 'operatory-dark' || v === 'high-contrast') return v;
  if (v === 'surgical-dark') return 'operatory-dark';
  return null;
}

/**
 * Inline script (used in layout <head>) to apply the stored or route-default theme
 * synchronously before first paint (zero FOUC).
 */
export const THEME_INIT_SCRIPT = `(function(){try{var s=localStorage.getItem('${THEME_STORAGE_KEY}');if(s==='surgical-dark')s='operatory-dark';var t=(s==='clinical-light'||s==='operatory-dark'||s==='high-contrast')?s:(location.pathname.indexOf('/room')===0?'operatory-dark':'clinical-light');var r=document.documentElement;r.setAttribute('data-theme',t);r.classList.toggle('dark',t!=='clinical-light');}catch(e){}})();`;

interface ThemeContextValue {
  theme: Theme;
  selection: ThemeSelection;
  setTheme: (t: ThemeSelection) => void;
  /** Cycles clinical-light -> operatory-dark -> high-contrast. */
  cycleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function applyTheme(t: Theme) {
  const root = document.documentElement;
  root.setAttribute('data-theme', t);
  root.classList.toggle('dark', t !== 'clinical-light');
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [selection, setSelection] = useState<ThemeSelection>('auto');

  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(THEME_STORAGE_KEY);
    } catch {
      /* storage unavailable */
    }
    const explicit = normalizeTheme(stored);
    const nextSel: ThemeSelection = explicit ?? 'auto';
    setSelection(nextSel);
    applyTheme(explicit ?? routeDefaultTheme(pathname));
  }, [pathname]);

  const theme: Theme = selection === 'auto' ? routeDefaultTheme(pathname) : selection;

  const setTheme = useCallback(
    (next: ThemeSelection) => {
      setSelection(next);
      const resolved = next === 'auto' ? routeDefaultTheme(pathname) : next;
      applyTheme(resolved);
      try {
        if (next === 'auto') localStorage.removeItem(THEME_STORAGE_KEY);
        else localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        /* ignore */
      }
    },
    [pathname]
  );

  const cycleTheme = useCallback(() => {
    const order: Theme[] = ['clinical-light', 'operatory-dark', 'high-contrast'];
    setTheme(order[(order.indexOf(theme) + 1) % order.length]);
  }, [theme, setTheme]);

  const value = useMemo(() => ({ theme, selection, setTheme, cycleTheme }), [theme, selection, setTheme, cycleTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    return { theme: DEFAULT_THEME, selection: 'auto', setTheme: () => {}, cycleTheme: () => {} };
  }
  return ctx;
}

/** Accessible theme selector using semantic tokens. */
export function ThemeSwitcher({ className = '' }: { className?: string }) {
  const { selection, setTheme } = useTheme();
  return (
    <label className={`inline-flex items-center gap-1.5 text-xs text-fg-muted ${className}`}>
      <span className="sr-only">Colour theme</span>
      <select
        aria-label="Colour theme"
        value={selection}
        onChange={(e) => setTheme(e.target.value as ThemeSelection)}
        className="min-h-[40px] bg-surface border border-line rounded-lg px-2.5 py-1.5 text-xs font-medium text-fg focus:outline-none focus:border-accent"
      >
        {THEMES.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
          </option>
        ))}
      </select>
    </label>
  );
}
