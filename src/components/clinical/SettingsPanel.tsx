'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Settings, X } from 'lucide-react';
import { ThemeSwitcher } from '@/components/ui/ThemeProvider';
import { usePreference, type SnapshotBehaviour, type ToothSystem } from '@/lib/persistence/prefs';
import { useModalA11y } from '@/hooks/useModalA11y';
import type { LinkState } from '@/lib/webrtc-types';
import type { LiveMetrics } from '@/hooks/useBandwidthMonitor';

export interface DiagnosticLink {
  label: string;
  state: LinkState;
}

export interface SettingsPanelProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenShortcuts: () => void;
  links: DiagnosticLink[];
  metrics: LiveMetrics | null;
  activeTier: string;
  transport: 'p2p' | 'sfu';
  /** Peer connections used to read the selected ICE candidate type. */
  getPeerConnections: () => Array<{ pc: RTCPeerConnection }>;
}

const SNAPSHOT_OPTIONS: Array<{ id: SnapshotBehaviour; label: string; hint: string }> = [
  { id: 'open-studio', label: 'Open Freeze & Annotate', hint: 'Every capture opens the annotation studio immediately.' },
  { id: 'save-quietly', label: 'Save quietly to gallery', hint: 'Captures go straight to the case gallery without interrupting the procedure.' },
];

/** Returns the local candidate type (host / srflx / relay / prflx) of the nominated pair, or null. */
export async function readSelectedCandidateType(pcs: Array<{ pc: RTCPeerConnection }>): Promise<string | null> {
  for (const { pc } of pcs) {
    if (pc.iceConnectionState !== 'connected' && pc.iceConnectionState !== 'completed') continue;
    try {
      const report = await pc.getStats();
      const byId = new Map<string, Record<string, unknown>>();
      report.forEach((v) => byId.set(String(v.id), v as Record<string, unknown>));
      let pairId: string | undefined;
      byId.forEach((v) => {
        if (v.type === 'transport' && typeof v.selectedCandidatePairId === 'string') pairId = v.selectedCandidatePairId;
      });
      let pair = pairId ? byId.get(pairId) : undefined;
      if (!pair) {
        byId.forEach((v) => {
          if (!pair && v.type === 'candidate-pair' && (v.nominated === true || v.selected === true) && v.state === 'succeeded') pair = v;
        });
      }
      const local = pair && typeof pair.localCandidateId === 'string' ? byId.get(pair.localCandidateId) : undefined;
      if (local && typeof local.candidateType === 'string') return local.candidateType;
    } catch {
      /* stats unavailable */
    }
  }
  return null;
}

const LINK_TEXT: Record<LinkState, string> = {
  none: 'Not connected',
  connecting: 'Connecting',
  connected: 'Connected',
  reconnecting: 'Reconnecting',
  failed: 'Failed',
};

const fmt = (v: number | null | undefined, unit: string, digits = 0) => (typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(digits)} ${unit}` : 'n/a');

export function SettingsPanel({ isOpen, onClose, onOpenShortcuts, links, metrics, activeTier, transport, getPeerConnections }: SettingsPanelProps) {
  const ref = useRef<HTMLDivElement>(null);
  useModalA11y(isOpen, ref, onClose);
  const [snapshotBehaviour, setSnapshotBehaviour] = usePreference('snapshotBehaviour');
  const [shutterSound, setShutterSound] = usePreference('shutterSound');
  const [toothSystem, setToothSystem] = usePreference('toothSystem');
  const [candidateType, setCandidateType] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const poll = async () => {
      const t = await readSelectedCandidateType(getPeerConnections());
      if (!cancelled) setCandidateType(t);
    };
    void poll();
    const id = setInterval(() => void poll(), 3000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [isOpen, getPeerConnections]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl"
      >
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-800">
          <h2 id="settings-title" className="flex items-center gap-2 text-sm font-bold">
            <Settings className="w-4 h-4 text-cyan-400" aria-hidden="true" /> Settings &amp; diagnostics
          </h2>
          <button type="button" onClick={onClose} aria-label="Close settings" className="p-1.5 rounded hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400">
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 space-y-6 text-sm">
          <section aria-labelledby="settings-appearance">
            <h3 id="settings-appearance" className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Appearance</h3>
            <div className="flex items-center justify-between gap-3">
              <span>Colour theme</span>
              <ThemeSwitcher />
            </div>
          </section>

          <section aria-labelledby="settings-capture">
            <h3 id="settings-capture" className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Snapshots</h3>
            <fieldset className="space-y-2">
              <legend className="sr-only">When a snapshot is captured</legend>
              {SNAPSHOT_OPTIONS.map((o) => (
                <label key={o.id} className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="snapshot-behaviour"
                    checked={snapshotBehaviour === o.id}
                    onChange={() => setSnapshotBehaviour(o.id)}
                    className="mt-1 accent-cyan-500"
                  />
                  <span>
                    <span className="block font-medium">{o.label}</span>
                    <span className="block text-xs text-slate-400">{o.hint}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <label className="mt-3 flex items-center justify-between gap-3 cursor-pointer">
              <span>Shutter sound</span>
              <input type="checkbox" checked={shutterSound} onChange={(e) => setShutterSound(e.target.checked)} className="w-4 h-4 accent-cyan-500" />
            </label>
            <label className="mt-3 flex items-center justify-between gap-3">
              <span>Tooth numbering system</span>
              <select
                value={toothSystem}
                onChange={(e) => setToothSystem(e.target.value as ToothSystem)}
                className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs"
              >
                <option value="FDI">FDI (ISO 3950)</option>
                <option value="Universal">Universal (US)</option>
              </select>
            </label>
          </section>

          <section aria-labelledby="settings-keys">
            <h3 id="settings-keys" className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Keyboard</h3>
            <button
              type="button"
              onClick={onOpenShortcuts}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 text-xs font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
            >
              <Keyboard className="w-3.5 h-3.5" aria-hidden="true" /> Keyboard shortcuts
            </button>
          </section>

          <section aria-labelledby="settings-diag">
            <h3 id="settings-diag" className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Diagnostics</h3>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
              <dt className="text-slate-400">Media transport</dt>
              <dd className="font-mono">{transport === 'sfu' ? 'SFU (LiveKit)' : 'P2P (WebRTC mesh)'}</dd>
              {links.length === 0 && (
                <>
                  <dt className="text-slate-400">Links</dt>
                  <dd>No peers yet</dd>
                </>
              )}
              {links.map((l) => (
                <React.Fragment key={l.label}>
                  <dt className="text-slate-400">{l.label} link</dt>
                  <dd>{LINK_TEXT[l.state]}</dd>
                </React.Fragment>
              ))}
              <dt className="text-slate-400">ICE candidate</dt>
              <dd className="font-mono">{candidateType ?? 'n/a'}{candidateType === 'relay' ? ' (TURN relay)' : ''}</dd>
              <dt className="text-slate-400">Bandwidth tier</dt>
              <dd>{activeTier}</dd>
              <dt className="text-slate-400">Round-trip time</dt>
              <dd>{fmt(metrics?.rttMs, 'ms')}</dd>
              <dt className="text-slate-400">Packet loss</dt>
              <dd>{fmt(metrics?.packetLossPercent, '%', 1)}</dd>
              <dt className="text-slate-400">Uplink estimate</dt>
              <dd>{fmt(metrics?.uplinkKbps, 'kbps')}</dd>
              <dt className="text-slate-400">Sending</dt>
              <dd>{fmt(metrics?.sentKbps, 'kbps')}</dd>
              <dt className="text-slate-400">Frame rate</dt>
              <dd>{fmt(metrics?.fps, 'fps')}</dd>
              <dt className="text-slate-400">Encoder limit</dt>
              <dd>{metrics?.qualityLimitationReason || 'n/a'}</dd>
            </dl>
          </section>
        </div>
      </div>
    </div>
  );
}
