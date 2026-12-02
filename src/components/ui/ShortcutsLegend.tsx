'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Keyboard, X } from 'lucide-react';

export interface ShortcutItem {
  keys: string;
  description: string;
}

export const DEFAULT_SHORTCUTS: ShortcutItem[] = [
  { keys: 'Space', description: 'Freeze / capture snapshot (foot pedal)' },
  { keys: 'Ctrl + Z', description: 'Undo annotation' },
  { keys: 'Ctrl + Y', description: 'Redo annotation' },
  { keys: 'M', description: 'Mute / unmute microphone' },
  { keys: 'Esc', description: 'Close dialog or studio' },
  { keys: '?', description: 'Show this shortcuts legend' },
];

export interface ShortcutsLegendProps {
  shortcuts?: ShortcutItem[];
  /** Controlled mode. Omit both to let the component manage itself via the "?" key. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Render the trigger button (default true). */
  showTrigger?: boolean;
}

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

/** Opens with "?" (ignored while typing). Mount once per page. */
export function ShortcutsLegend({ shortcuts = DEFAULT_SHORTCUTS, open: openProp, onOpenChange, showTrigger = true }: ShortcutsLegendProps) {
  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const setOpen = useCallback(
    (v: boolean) => {
      setOpenState(v);
      onOpenChange?.(v);
    },
    [onOpenChange]
  );
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey && !isTypingTarget(e.target)) {
        e.preventDefault();
        setOpen(!open);
      } else if (e.key === 'Escape' && open) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  useEffect(() => {
    if (open) {
      returnFocus.current = document.activeElement as HTMLElement | null;
      setTimeout(() => closeRef.current?.focus(), 0);
    } else {
      returnFocus.current?.focus?.();
    }
  }, [open]);

  return (
    <>
      {showTrigger && (
        <button
          type="button"
          aria-label="Show keyboard shortcuts"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          className="inline-flex items-center justify-center min-w-[40px] min-h-[40px] rounded-xl border border-line bg-surface text-fg-muted hover:text-fg hover:bg-elevated text-sm font-bold transition cursor-pointer"
        >
          <Keyboard className="w-4 h-4" aria-hidden />
        </button>
      )}
      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[160] flex items-center justify-center p-4 bg-black/70"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setOpen(false);
            }}
          >
            <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="animate-fadeIn w-full max-w-sm rounded-2xl border border-line bg-surface p-5 text-fg shadow-2xl">
              <div className="flex items-center justify-between mb-3">
                <h2 id={titleId} className="font-display text-base font-bold text-fg">
                  Keyboard shortcuts
                </h2>
                <button
                  ref={closeRef}
                  type="button"
                  aria-label="Close shortcuts"
                  onClick={() => setOpen(false)}
                  className="p-2 rounded-lg text-fg-muted hover:text-fg hover:bg-elevated transition"
                >
                  <X className="w-4 h-4" aria-hidden />
                </button>
              </div>
              <dl className="space-y-2">
                {shortcuts.map((s) => (
                  <div key={s.keys} className="flex items-center justify-between gap-3 text-sm">
                    <dt>
                      <kbd className="px-2 py-0.5 rounded-md border border-line bg-elevated text-xs font-mono text-fg">
                        {s.keys}
                      </kbd>
                    </dt>
                    <dd className="text-fg-muted text-right">{s.description}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
