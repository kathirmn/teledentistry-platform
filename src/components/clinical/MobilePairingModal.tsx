'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  QrCode,
  Copy,
  Check,
  Smartphone,
  ShieldCheck,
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
      .then((mod) => (mod.default ?? mod).toDataURL(selectedUrl, { width: 260, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#0f172a', light: '#ffffff' } }))
      .then((u) => !cancelled && setQrDataUrl(u))
      .catch((e) => console.error('Failed to generate QR code', e));
    return () => {
      cancelled = true;
    };
  }, [isOpen, selectedUrl]);

  if (!isOpen) return null;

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
    'inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300';
  const loading = isGenerating || busy === 'gen';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4 animate-fadeIn">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pairing-title"
        tabIndex={-1}
        className="relative w-full max-w-md max-h-[95vh] overflow-y-auto bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl p-6 text-slate-100"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close mobile pairing"
          className="absolute top-4 right-4 p-1.5 text-slate-400 hover:text-white rounded-lg bg-slate-800 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-4 pr-10">
          <div className="p-2.5 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-cyan-400">
            <Smartphone className="w-6 h-6" aria-hidden="true" />
          </div>
          <div>
            <h3 id="pairing-title" className="text-base font-bold text-white">
              Connect mobile companion camera
            </h3>
            <p className="text-xs text-slate-400">Scan with iPhone or Android. The code works once and expires.</p>
          </div>
        </div>

        {/* Mobile live status */}
        {isMobileConnected && (
          <div className="flex flex-wrap items-center gap-2 mb-3 text-xs">
            <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-emerald-800 bg-emerald-950/50 text-emerald-200 font-semibold">
              <span className="w-2 h-2 rounded-full bg-emerald-400" aria-hidden="true" /> Phone connected
            </span>
            {mobileStatus && (
              <>
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md border ${
                    lowBattery ? 'border-rose-800 bg-rose-950/50 text-rose-200' : 'border-slate-700 bg-slate-950 text-slate-300'
                  }`}
                >
                  <BatteryIcon className="w-4 h-4" aria-hidden="true" />
                  {level != null ? `${Math.round(level * 100)}%` : 'Battery n/a'}
                  {mobileStatus.charging ? ' · charging' : lowBattery ? ' · low' : ''}
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md border ${
                    mobileStatus.wakeLockActive ? 'border-slate-700 bg-slate-950 text-slate-300' : 'border-amber-800 bg-amber-950/50 text-amber-200'
                  }`}
                  title="Screen wake lock keeps the phone awake during procedures"
                >
                  <Sun className="w-4 h-4" aria-hidden="true" />
                  {mobileStatus.wakeLockActive ? 'Screen kept awake' : 'Screen may sleep'}
                </span>
              </>
            )}
          </div>
        )}

        {/* QR */}
        <div className="relative flex flex-col items-center justify-center bg-white p-4 rounded-xl shadow-inner mb-3">
          {qrDataUrl && pairing ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={qrDataUrl}
              alt="Mobile pairing QR code"
              className={`w-56 h-56 select-none transition ${expired ? 'opacity-20 blur-sm' : ''}`}
            />
          ) : (
            <div className="w-56 h-56 flex items-center justify-center text-slate-400">
              {loading ? <Loader2 className="w-10 h-10 motion-safe:animate-spin" aria-label="Generating code" /> : <QrCode className="w-12 h-12" aria-hidden="true" />}
            </div>
          )}
          {expired && (
            <span className="absolute inset-0 flex items-center justify-center text-sm font-bold text-slate-800">Code expired</span>
          )}
          <span className="text-xs font-mono text-slate-600 mt-1" role="timer" aria-live="off">
            {!pairing ? 'No active pairing code' : expired ? 'Expired' : `Expires in ${formatDuration(remaining)}`}
          </span>
        </div>

        {pairing && pairing.lanUrls.length > 0 && (
          <div className="mb-3">
            <p className="text-xs text-slate-400 mb-1">Phone cannot open the link? Try a local-network address:</p>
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
                    className={`px-2 py-1 rounded-md border text-xs font-mono focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 ${
                      selectedUrl === u ? 'bg-cyan-600 border-cyan-400 text-white' : 'bg-slate-950 border-slate-700 text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    {host}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="bg-slate-950/70 border border-slate-800 p-3 rounded-lg mb-3 text-xs text-slate-300 space-y-1">
          <div className="flex items-center gap-1.5 text-cyan-400 font-semibold">
            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            <span>On the phone</span>
          </div>
          <p className="leading-relaxed">
            Scan, open the link and allow camera access. On a local network with a self-signed certificate tap <strong>Advanced</strong> then{' '}
            <strong>Proceed</strong>.
          </p>
        </div>

        {(error || actionError) && (
          <p role="alert" className="mb-3 text-xs text-rose-300">
            {error || actionError}
          </p>
        )}

        <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-lg p-2 mb-3">
          <input
            type="text"
            readOnly
            aria-label="Pairing link"
            value={pairing ? selectedUrl : ''}
            placeholder="Generating link…"
            className="flex-1 min-w-0 bg-transparent text-xs text-slate-300 font-mono truncate focus:outline-none px-1"
          />
          <button type="button" onClick={handleCopy} disabled={!pairing || expired} className={`${btn} bg-cyan-600 hover:bg-cyan-500 text-white`}>
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>

        <div className="flex flex-wrap gap-2 justify-between">
          <button
            type="button"
            onClick={() => run('gen', onGenerate)}
            disabled={loading || busy === 'revoke'}
            className={`${btn} bg-slate-800 hover:bg-slate-700 text-slate-100`}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" /> Regenerate
          </button>
          <button
            type="button"
            onClick={() => run('revoke', onRevoke)}
            disabled={(!pairing && !isMobileConnected) || busy !== null}
            className={`${btn} bg-rose-950/60 hover:bg-rose-900/70 text-rose-200 border border-rose-800`}
          >
            <Unplug className="w-3.5 h-3.5" aria-hidden="true" /> Revoke / Unpair mobile
          </button>
        </div>
      </div>
    </div>
  );
}
