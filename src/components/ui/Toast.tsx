'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';

export type ToastVariant = 'info' | 'success' | 'warning' | 'error';

export interface ToastOptions {
  title: string;
  description?: string;
  variant?: ToastVariant;
  /** ms; 0 = sticky until dismissed. Default 5000 (error 8000). */
  durationMs?: number;
  /** De-duplicates: a toast with an existing id is updated/refreshed instead of stacked. */
  id?: string;
  action?: { label: string; onClick: () => void };
}

interface ToastItem extends Required<Pick<ToastOptions, 'title' | 'variant'>> {
  id: string;
  description?: string;
  durationMs: number;
  action?: ToastOptions['action'];
}

export interface ToastApi {
  toast: (opts: ToastOptions) => string;
  info: (title: string, description?: string) => string;
  success: (title: string, description?: string) => string;
  warning: (title: string, description?: string) => string;
  error: (title: string, description?: string) => string;
  dismiss: (id: string) => void;
  dismissAll: () => void;
}

const MAX_VISIBLE = 4;
const ToastContext = createContext<ToastApi | null>(null);

const STYLE: Record<ToastVariant, { box: string; icon: React.ReactNode }> = {
  info: { box: 'border-cyan-600/60 bg-slate-900 text-slate-100', icon: <Info className="w-4 h-4 text-cyan-400" aria-hidden /> },
  success: { box: 'border-emerald-600/60 bg-slate-900 text-slate-100', icon: <CheckCircle2 className="w-4 h-4 text-emerald-400" aria-hidden /> },
  warning: { box: 'border-amber-600/70 bg-slate-900 text-slate-100', icon: <AlertTriangle className="w-4 h-4 text-amber-400" aria-hidden /> },
  error: { box: 'border-rose-600/70 bg-slate-900 text-slate-100', icon: <XCircle className="w-4 h-4 text-rose-400" aria-hidden /> },
};

let seq = 0;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const [mounted, setMounted] = useState(false);
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    setMounted(true);
    const t = timers.current;
    return () => {
      t.forEach((h) => clearTimeout(h));
      t.clear();
    };
  }, []);

  const dismiss = useCallback((id: string) => {
    const h = timers.current.get(id);
    if (h) clearTimeout(h);
    timers.current.delete(id);
    setItems((prev) => prev.filter((i) => i.id !== id));
  }, []);

  const dismissAll = useCallback(() => {
    timers.current.forEach((h) => clearTimeout(h));
    timers.current.clear();
    setItems([]);
  }, []);

  const toast = useCallback((opts: ToastOptions): string => {
    const id = opts.id ?? `t${++seq}`;
    const variant = opts.variant ?? 'info';
    const durationMs = opts.durationMs ?? (variant === 'error' ? 8000 : 5000);
    const item: ToastItem = { id, title: opts.title, description: opts.description, variant, durationMs, action: opts.action };
    setItems((prev) => {
      const without = prev.filter((i) => i.id !== id);
      // Queue: newest last; beyond MAX_VISIBLE the oldest are evicted
      return [...without, item].slice(-MAX_VISIBLE);
    });
    const existing = timers.current.get(id);
    if (existing) clearTimeout(existing);
    if (durationMs > 0) {
      timers.current.set(id, setTimeout(() => dismiss(id), durationMs));
    }
    return id;
  }, [dismiss]);

  const api = useMemo<ToastApi>(() => ({
    toast,
    info: (title, description) => toast({ title, description, variant: 'info' }),
    success: (title, description) => toast({ title, description, variant: 'success' }),
    warning: (title, description) => toast({ title, description, variant: 'warning' }),
    error: (title, description) => toast({ title, description, variant: 'error' }),
    dismiss,
    dismissAll,
  }), [toast, dismiss, dismissAll]);

  const viewport = (
    <div
      className="fixed z-[200] bottom-4 right-4 left-4 sm:left-auto sm:w-96 flex flex-col gap-2 pointer-events-none"
      role="region"
      aria-label="Notifications"
    >
      <div aria-live="polite" aria-relevant="additions text" className="flex flex-col gap-2">
        {items.map((t) => (
          <div
            key={t.id}
            role={t.variant === 'error' ? 'alert' : 'status'}
            className={`pointer-events-auto animate-toastIn flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 shadow-2xl ${STYLE[t.variant].box}`}
          >
            <span className="mt-0.5 shrink-0">{STYLE[t.variant].icon}</span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold leading-snug">{t.title}</p>
              {t.description && <p className="text-xs text-slate-300 mt-0.5 leading-snug break-words">{t.description}</p>}
              {t.action && (
                <button
                  type="button"
                  onClick={() => { t.action?.onClick(); dismiss(t.id); }}
                  className="mt-1.5 text-xs font-bold text-cyan-300 underline underline-offset-2"
                >
                  {t.action.label}
                </button>
              )}
            </div>
            <button
              type="button"
              aria-label={`Dismiss notification: ${t.title}`}
              onClick={() => dismiss(t.id)}
              className="shrink-0 p-1 -m-1 rounded text-slate-400 hover:text-white"
            >
              <X className="w-4 h-4" aria-hidden />
            </button>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      {mounted ? createPortal(viewport, document.body) : null}
    </ToastContext.Provider>
  );
}

const NOOP_API: ToastApi = {
  toast: () => '', info: () => '', success: () => '', warning: () => '', error: () => '',
  dismiss: () => {}, dismissAll: () => {},
};

/** Returns a no-op API when used outside a provider so components never crash. */
export function useToast(): ToastApi {
  return useContext(ToastContext) ?? NOOP_API;
}
