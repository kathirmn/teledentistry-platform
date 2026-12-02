'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  QrCode,
  Copy,
  Check,
  Smartphone,
  X,
  RefreshCw,
  Unplug,
  BatteryLow,
  BatteryMedium,
  BatteryFull,
  BatteryCharging,
  Sun,
  Loader2,
} from 'lucide-react';
import { AnimatePresence, m } from 'framer-motion';
import { MODAL_BACKDROP, MODAL_DIALOG } from '@/lib/motion';
import { formatDuration } from '@/lib/format';
import { useModalA11y } from '@/hooks/useModalA11y';

export interface PairingInfo {
  url: string;
  lanUrls: string[];
  /** Epoch ms (values < 1e12 are treated as epoch seconds). */
  expiresAt: number;
}

export interface MobileStatus {
  batteryLevel: number | null; // 0..1
  charging: boolean | null;
  wakeLockActive: boolean;
}

export interface MobilePairingModalProps {
  isOpen: boolean;
  onClose: () => void;
  pairing: PairingInfo | null;
  /** Requests a fresh single-use pairing token (POST /pairing). Also called once automatically when opened with no pairing. */
  onGenerate: () => void | Promise<void>;
  /** Revokes the token and unpairs the phone (POST /pairing/revoke). */
  onRevoke: () => void | Promise<void>;
  isGenerating?: boolean;
  error?: string | null;
  isMobileConnected?: boolean;
  mobileStatus?: MobileStatus | null;
}

const toMs = (t: number) => (t < 1e12 ? t * 1000 : t);

export function MobilePairingModal({
  isOpen,
  onClose,
  pairing,
  onGenerate,
  onRevoke,
  isGenerating = false,
  error = null,
  isMobileConnected = false,
  mobileStatus = null,
}: MobilePairingModalProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [selectedUrl, setSelectedUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<null | 'gen' | 'revoke'>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const autoRequested = useRef(false);
  useModalA11y(isOpen, ref, onClose);

  // Auto-generate once per open when nothing is paired yet
  useEffect(() => {
    if (!isOpen) {
      autoRequested.current = false;
      return;
    }
    if (!pairing && !isGenerating && !autoRequested.current) {
      autoRequested.current = true;
      void onGenerate();
    }
  }, [isOpen, pairing, isGenerating, onGenerate]);

  useEffect(() => {
    if (pairing) setSelectedUrl(pairing.url);
  }, [pairing]);

  useEffect(() => {
    if (!isOpen) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isOpen]);

  const remaining = pairing ? Math.max(0, Math.floor((toMs(pairing.expiresAt) - now) / 1000)) : 0;
  const expired = Boolean(pairing) && remaining <= 0;

  useEffect(() => {
    if (!isOpen || !selectedUrl) {
      setQrDataUrl('');
      return;
    }
    let cancelled = false;
    import('qrcode')
      .then((mod) =>
        (mod.default ?? mod).toDataURL(selectedUrl, {
          width: 260,
          margin: 2,
          errorCorrectionLevel: 'M',
          color: { dark: '#0f172a', light: '#ffffff' },
        }),
      )
      .then((u) => !cancelled && setQrDataUrl(u))
      .catch((e) => console.error('Failed to generate QR code', e));
    return () => {
      cancelled = true;
    };
  }, [isOpen, selectedUrl]);

  const run = async (kind: 'gen' | 'revoke', fn: () => void | Promise<void>) => {
    setBusy(kind);
    setActionError(null);
    try {
      await fn();
    } catch (e) {
      setActionError((e as Error)?.message || 'Request failed');
    } finally {
      setBusy(null);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(selectedUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked */
    }
  };

  const level = mobileStatus?.batteryLevel;
  const BatteryIcon =
    mobileStatus?.charging ? BatteryCharging : level == null ? BatteryMedium : level < 0.2 ? BatteryLow : level < 0.6 ? BatteryMedium : BatteryFull;
  const lowBattery = level != null && level < 0.2 && !mobileStatus?.charging;
  const btn =
    'inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium transition active:scale-[0.97] disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-accent';
  const loading = isGenerating || busy === 'gen';

  return (
    <AnimatePresence>
      {isOpen && (
        <m.div
          {...MODAL_BACKDROP}
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onMouseDown={(e) => e.target === e.currentTarget && onClose()}
        >
          <m.div
            ref={ref}
            role="dialog"
            aria-modal="true"
            aria-labelledby="pairing-title"
            tabIndex={-1}
            {...MODAL_DIALOG}
            className="relative w-full max-w-md max-h-[95vh] overflow-y-auto bg-surface/95 glass-specular border border-line rounded-2xl shadow-2xl p-6 text-fg focus:outline-none"
          >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close mobile pairing"
          className="absolute top-4 right-4 p-1.5 text-fg-muted hover:text-fg rounded-lg hover:bg-elevated transition active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>

        <div className="flex items-center gap-3 mb-4 pr-10">
          <div className="p-2.5 rounded-xl bg-accent-soft border border-accent/25 text-accent">
            <Smartphone className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h3 id="pairing-title" className="text-base font-semibold text-fg">
              Connect mobile companion camera
            </h3>
            <p className="text-xs text-fg-muted">Single-use pairing code for iPhone or Android.</p>
          </div>
        </div>

        {/* Mobile live status */}
        {isMobileConnected && (
          <div className="flex flex-wrap items-center gap-2 mb-4 text-xs">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-success/30 bg-success-soft text-success font-medium">
              <span className="w-2 h-2 rounded-full bg-success live-pulse" aria-hidden="true" /> Phone connected
            </span>
            {mobileStatus && (
              <>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border clinical-nums ${
                    lowBattery ? 'border-danger/30 bg-danger-soft text-danger' : 'border-line bg-sunken text-fg-muted'
                  }`}
                >
                  <BatteryIcon className="w-3.5 h-3.5" aria-hidden="true" />
                  {level != null ? `${Math.round(level * 100)}%` : 'Battery n/a'}
                  {mobileStatus.charging ? ' · charging' : lowBattery ? ' · low' : ''}
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border ${
                    mobileStatus.wakeLockActive ? 'border-line bg-sunken text-fg-muted' : 'border-warning/30 bg-warning-soft text-warning'
                  }`}
                  title="Screen wake lock keeps the phone awake during procedures"
                >
                  <Sun className="w-3.5 h-3.5" aria-hidden="true" />
                  {mobileStatus.wakeLockActive ? 'Screen awake' : 'Screen may sleep'}
                </span>
              </>
            )}
          </div>
        )}

        {/* White-framed QR card */}
        <div className="relative flex flex-col items-center justify-center bg-white p-4 rounded-xl border border-line shadow-sm mb-3">
          {qrDataUrl && pairing ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={qrDataUrl}
              alt="Mobile pairing QR code"
              className={`w-52 h-52 select-none transition ${expired ? 'opacity-20 blur-sm' : ''}`}
            />
          ) : (
            <div className="w-52 h-52 flex items-center justify-center text-slate-400">
              {loading ? (
                <Loader2 className="w-9 h-9 motion-safe:animate-spin" aria-label="Generating code" />
              ) : (
                <QrCode className="w-11 h-11" aria-hidden="true" />
              )}
            </div>
          )}
          {expired && (
            <span className="absolute inset-0 flex items-center justify-center text-sm font-semibold text-slate-900">Code expired</span>
          )}
          <span className="text-xs font-mono clinical-nums text-slate-600 mt-1.5" role="timer" aria-live="off">
            {!pairing ? 'No active pairing code' : expired ? 'Expired' : `Expires in ${formatDuration(remaining)}`}
          </span>
        </div>

        {/* 3 plain numbered steps */}
        <ol className="bg-sunken/60 border border-line rounded-xl p-3.5 mb-3 text-xs text-fg-muted space-y-1.5 list-decimal list-inside">
          <li>Open the camera app on your phone.</li>
          <li>Scan the QR code above to open the companion viewfinder.</li>
          <li>Allow camera access to start streaming into this room.</li>
        </ol>

        {pairing && pairing.lanUrls.length > 0 && (
          <div className="mb-3">
            <p className="text-[11px] text-fg-subtle mb-1.5">Alternate local network addresses:</p>
            <div className="flex flex-wrap gap-1.5">
              {[pairing.url, ...pairing.lanUrls.filter((u) => u !== pairing.url)].map((u) => {
                let host = u;
                try {
                  host = new URL(u).host;
                } catch {
                  /* keep raw */
                }
                return (
                  <button
                    key={u}
                    type="button"
                    onClick={() => setSelectedUrl(u)}
                    aria-pressed={selectedUrl === u}
                    className={`px-2 py-1 rounded-md border text-xs font-mono transition active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                      selectedUrl === u
                        ? 'bg-accent border-accent text-accent-fg'
                        : 'bg-sunken border-line text-fg-muted hover:text-fg hover:bg-elevated'
                    }`}
                  >
                    {host}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {(error || actionError) && (
          <p role="alert" className="mb-3 text-xs text-danger">
            {error || actionError}
          </p>
        )}

        <div className="flex items-center gap-2 bg-sunken border border-line rounded-xl p-1.5 mb-3">
          <input
            type="text"
            readOnly
            aria-label="Pairing link"
            value={pairing ? selectedUrl : ''}
            placeholder="Generating link…"
            className="flex-1 min-w-0 bg-transparent text-xs text-fg-muted font-mono truncate focus:outline-none px-2"
          />
          <button
            type="button"
            onClick={handleCopy}
            disabled={!pairing || expired}
            className={`${btn} bg-accent hover:bg-accent-hover text-accent-fg`}
          >
            {copied ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
            {copied ? 'Copied' : 'Copy link'}
          </button>
        </div>

        <div className="flex flex-wrap gap-2 justify-between">
          <button
            type="button"
            onClick={() => run('gen', onGenerate)}
            disabled={loading || busy === 'revoke'}
            className={`${btn} bg-elevated hover:bg-sunken text-fg border border-line`}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" /> Refresh code
          </button>
          <button
            type="button"
            onClick={() => run('revoke', onRevoke)}
            disabled={(!pairing && !isMobileConnected) || busy !== null}
            aria-label="Revoke / unpair mobile"
            className={`${btn} bg-danger-soft hover:bg-danger/20 text-danger border border-danger/30`}
          >
            <Unplug className="w-3.5 h-3.5" aria-hidden="true" /> Unpair mobile
          </button>
        </div>
          </m.div>
        </m.div>
      )}
    </AnimatePresence>
  );
}
