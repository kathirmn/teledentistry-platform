'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type Theme = 'surgical-dark' | 'clinical-light' | 'high-contrast';
export const THEMES: ReadonlyArray<{ id: Theme; label: string }> = [
  { id: 'surgical-dark', label: 'Surgical Dark' },
  { id: 'clinical-light', label: 'Clinical Light' },
  { id: 'high-contrast', label: 'High Contrast' },
];
export const THEME_STORAGE_KEY = 'td:theme';
export const DEFAULT_THEME: Theme = 'surgical-dark';

/** Inline script (used in layout <head>) to apply the stored theme before first paint. */
export const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('${THEME_STORAGE_KEY}');if(t!=='clinical-light'&&t!=='high-contrast'&&t!=='surgical-dark')t='${DEFAULT_THEME}';var r=document.documentElement;r.setAttribute('data-theme',t);r.classList.toggle('dark',t!=='clinical-light');}catch(e){}})();`;

interface ThemeContextValue {
  theme: Theme;
  setTheme: (t: Theme) => void;
  /** Cycles surgical-dark -> clinical-light -> high-contrast. */
  cycleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function isTheme(v: unknown): v is Theme {
  return v === 'surgical-dark' || v === 'clinical-light' || v === 'high-contrast';
}

function applyTheme(t: Theme) {
  const root = document.documentElement;
  root.setAttribute('data-theme', t);
  root.classList.toggle('dark', t !== 'clinical-light');
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(DEFAULT_THEME);

  useEffect(() => {
    let stored: string | null = null;
    try { stored = localStorage.getItem(THEME_STORAGE_KEY); } catch { /* storage unavailable */ }
    const initial = isTheme(stored) ? stored : DEFAULT_THEME;
    setThemeState(initial);
    applyTheme(initial);
  }, []);

  const setTheme = useCallback((t: Theme) => {
    setThemeState(t);
    applyTheme(t);
    try { localStorage.setItem(THEME_STORAGE_KEY, t); } catch { /* ignore */ }
  }, []);

  const cycleTheme = useCallback(() => {
    const order = THEMES.map((x) => x.id);
    setTheme(order[(order.indexOf(theme) + 1) % order.length]);
  }, [theme, setTheme]);

  const value = useMemo(() => ({ theme, setTheme, cycleTheme }), [theme, setTheme, cycleTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    // Safe fallback so components work outside the provider (tests, error pages)
    return { theme: DEFAULT_THEME, setTheme: () => {}, cycleTheme: () => {} };
  }
  return ctx;
}

/** Small accessible theme selector, drop it in any header. */
export function ThemeSwitcher({ className = '' }: { className?: string }) {
  const { theme, setTheme } = useTheme();
  return (
    <label className={`inline-flex items-center gap-1.5 text-xs text-slate-300 ${className}`}>
      <span className="sr-only">Colour theme</span>
      <select
        aria-label="Colour theme"
        value={theme}
        onChange={(e) => setTheme(e.target.value as Theme)}
        className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-xs text-slate-200"
      >
        {THEMES.map((t) => (
          <option key={t.id} value={t.id}>{t.label}</option>
        ))}
      </select>
    </label>
  );
}
