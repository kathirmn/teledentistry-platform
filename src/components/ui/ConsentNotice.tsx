import React from 'react';
import { ShieldCheck } from 'lucide-react';

/** Telehealth consent + local-storage privacy notice (HIPAA / India DISHA & DPDP / GDPR aligned). */
export function ConsentNotice({ variant = 'lobby', className = '' }: { variant?: 'lobby' | 'mobile'; className?: string }) {
  return (
    <section aria-label="Telehealth consent and privacy notice" className={`rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs text-slate-300 ${className}`}>
      <div className="flex items-start gap-2">
        <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" aria-hidden />
        <div className="min-w-0">
          <p>
            <strong className="text-slate-100">Consent &amp; privacy.</strong>{' '}
            {variant === 'mobile'
              ? 'By starting this camera you confirm the patient has consented to this live teleconsultation. Video is sent directly to the clinic PC, encrypted, and is not stored on this phone.'
              : 'By continuing you confirm the patient has consented to this live teleconsultation. Video and audio travel peer-to-peer, encrypted. Recordings, snapshots and case files stay on this device only; nothing clinical is uploaded to our servers.'}
          </p>
          <details className="mt-1.5">
            <summary className="cursor-pointer font-semibold text-cyan-300 underline underline-offset-2">Details</summary>
            <ul className="mt-1.5 space-y-1 list-disc list-inside text-slate-400">
              <li>Media is end-to-end DTLS-SRTP encrypted between participants; relay servers (TURN) only forward encrypted packets.</li>
              <li>Our servers keep only metadata for the audit trail (room, role, event type, timestamp, hashed IP). No images, video, audio, notes or patient names.</li>
              <li>Case files and recordings are saved in this browser / on this device and are cleared when you choose &quot;End &amp; Clear Case&quot; or after 24 hours.</li>
              <li>Designed to align with HIPAA (US), India&apos;s DISHA and DPDP Act 2023 and GDPR (EU): consent, purpose limitation, data minimisation and local custody. You remain responsible for local legal compliance and for informing the patient.</li>
              <li>You can withdraw consent at any time by leaving the call; stop any local recording and delete saved files from this device.</li>
            </ul>
          </details>
        </div>
      </div>
    </section>
  );
}
