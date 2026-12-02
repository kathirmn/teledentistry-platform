'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ShieldCheck, X } from 'lucide-react';

/**
 * Unboxed clinical consent footnote + clean modal for full HIPAA / DISHA / DPDP / GDPR details.
 */
export function ConsentNotice({ variant = 'lobby', className = '' }: { variant?: 'lobby' | 'mobile'; className?: string }) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    const t = setTimeout(() => closeRef.current?.focus(), 0);
    return () => {
      window.removeEventListener('keydown', onKey);
      clearTimeout(t);
    };
  }, [open]);

  return (
    <div className={`text-xs text-fg-subtle leading-relaxed ${className}`}>
      <p>
        {variant === 'mobile'
          ? 'By starting this camera you confirm patient consent. Video streams encrypted to the clinic PC and is never stored on this phone.'
          : 'By continuing you confirm patient consent. Video and audio travel peer-to-peer; recordings and case files stay on this device only.'}{' '}
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="font-medium text-fg-muted hover:text-fg underline underline-offset-2 transition cursor-pointer"
        >
          Privacy &amp; compliance details
        </button>
      </p>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[160] flex items-center justify-center p-4 bg-black/60"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setOpen(false);
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
              className="animate-fadeIn w-full max-w-md rounded-2xl border border-line bg-surface p-6 text-fg shadow-2xl"
            >
              <div className="flex items-center justify-between mb-4">
                <h2 id={titleId} className="font-display text-base font-semibold text-fg flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-success" aria-hidden />
                  <span>Privacy &amp; clinical compliance</span>
                </h2>
                <button
                  ref={closeRef}
                  type="button"
                  aria-label="Close privacy details"
                  onClick={() => setOpen(false)}
                  className="p-1.5 rounded-lg text-fg-muted hover:text-fg hover:bg-elevated transition cursor-pointer"
                >
                  <X className="w-4 h-4" aria-hidden />
                </button>
              </div>
              <ul className="space-y-2.5 text-xs text-fg-muted leading-relaxed list-disc pl-4">
                <li>Media is end-to-end DTLS-SRTP encrypted between participants; relay servers only forward encrypted packets.</li>
                <li>Servers retain only session audit metadata (room code, role, event type, timestamp, hashed IP). No images, video, audio, notes, or patient names are uploaded.</li>
                <li>Case files and local recordings remain in this browser / on this device and are cleared via &ldquo;End &amp; Clear Case&rdquo; or after 24 hours.</li>
                <li>Designed to align with HIPAA (US), India&apos;s DISHA and DPDP Act 2023, and GDPR (EU): consent, data minimisation, and local custody.</li>
                <li>Withdraw consent anytime by leaving the call, stopping any local recording, and deleting saved files from this device.</li>
              </ul>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
