'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Contrast, Moon, Sun } from 'lucide-react';
import { m } from 'framer-motion';
import { SPRING_SNAPPY } from '@/lib/motion';

export type Theme = 'operatory-dark' | 'clinical-light' | 'high-contrast';
export type ThemeSelection = Theme | 'auto';

export const THEMES: ReadonlyArray<{ id: Theme; label: string }> = [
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

const THEME_ICONS: Record<Theme, React.ReactNode> = {
  'clinical-light': <Sun className="w-3.5 h-3.5" aria-hidden />,
  'operatory-dark': <Moon className="w-3.5 h-3.5" aria-hidden />,
  'high-contrast': <Contrast className="w-3.5 h-3.5" aria-hidden />,
};

/** Compact 3-icon segmented theme toggle (Light / Dark / High Contrast AAA). */
export function ThemeSwitcher({ className = '' }: { className?: string }) {
  const { theme, setTheme } = useTheme();
  return (
    <div
      role="group"
      aria-label="Colour theme"
      className={`inline-flex items-center p-0.5 rounded-lg bg-elevated border border-line ${className}`}
    >
      {THEMES.map((t) => {
        const active = theme === t.id;
        return (
          <button
            key={t.id}
            type="button"
            title={t.label}
            aria-label={t.label}
            aria-pressed={active}
            onClick={() => setTheme(t.id)}
            className={`relative inline-flex items-center justify-center w-8 h-8 rounded-md transition cursor-pointer ${
              active ? 'text-fg' : 'text-fg-subtle hover:text-fg'
            }`}
          >
            {active && (
              <m.span
                layoutId="theme-switcher-pill"
                transition={SPRING_SNAPPY}
                className="absolute inset-0 rounded-md bg-surface shadow-sm border border-line/80"
                aria-hidden
              />
            )}
            <span className="relative z-10">{THEME_ICONS[t.id]}</span>
          </button>
        );
      })}
    </div>
  );
}
