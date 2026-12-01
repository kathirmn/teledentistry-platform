'use client';

import { useEffect, useRef } from 'react';

interface UseFootPedalHotkeyProps {
  onTriggerSnapshot: () => void;
  enabled?: boolean;
  /** Extra guard from the page (e.g. any custom modal open). A `[aria-modal="true"]` dialog is also detected automatically. */
  isModalOpen?: boolean;
  debounceMs?: number;
}

const TEXT_ENTRY_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"]';

/**
 * USB foot pedals emulate Space / NumpadEnter. Ignored while typing, while a modal is open,
 * on key auto-repeat, and debounced (default 500 ms) so a pedal bounce never double-captures.
 */
export function useFootPedalHotkey({
  onTriggerSnapshot,
  enabled = true,
  isModalOpen = false,
  debounceMs = 500,
}: UseFootPedalHotkeyProps) {
  const cbRef = useRef(onTriggerSnapshot);
  const lastRef = useRef(0);
  const handledRef = useRef(false);
  useEffect(() => {
    cbRef.current = onTriggerSnapshot;
  }, [onTriggerSnapshot]);

  useEffect(() => {
    if (!enabled) return;

    const isTyping = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      return !!el && (el.isContentEditable || (typeof el.matches === 'function' && el.matches(TEXT_ENTRY_SELECTOR)));
    };
    const isPedalKey = (e: KeyboardEvent) => e.code === 'Space' || e.key === ' ' || e.code === 'NumpadEnter';

    const onKeyDown = (e: KeyboardEvent) => {
      if (!isPedalKey(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTyping(e.target) || isTyping(document.activeElement)) return;
      if (isModalOpen || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      // Swallow the key so a focused button does not also "click"
      e.preventDefault();
      handledRef.current = true;
      if (e.repeat) return;
      const now = Date.now();
      if (now - lastRef.current < debounceMs) return;
      lastRef.current = now;
      cbRef.current();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (handledRef.current && isPedalKey(e)) {
        handledRef.current = false;
        e.preventDefault(); // Firefox/Chrome fire button click on Space keyup
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [enabled, isModalOpen, debounceMs]);
}
