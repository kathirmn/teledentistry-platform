'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Activity, Keyboard, Settings, SlidersHorizontal, X } from 'lucide-react';
import { AnimatePresence, m } from 'framer-motion';
import { MODAL_BACKDROP, MODAL_DIALOG, SPRING_SNAPPY } from '@/lib/motion';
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

const fmt = (v: number | null | undefined, unit: string, digits = 0) =>
  typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(digits)} ${unit}` : 'n/a';

export function SettingsPanel({ isOpen, onClose, onOpenShortcuts, links, metrics, activeTier, transport, getPeerConnections }: SettingsPanelProps) {
  const ref = useRef<HTMLDivElement>(null);
  useModalA11y(isOpen, ref, onClose);
  const [tab, setTab] = useState<'general' | 'diagnostics'>('general');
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
            aria-labelledby="settings-title"
            tabIndex={-1}
            {...MODAL_DIALOG}
            className="w-full max-w-lg max-h-[90vh] flex flex-col rounded-2xl border border-line bg-surface/95 glass-specular text-fg shadow-2xl overflow-hidden focus:outline-none"
          >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-line shrink-0">
          <h2 id="settings-title" className="flex items-center gap-2 text-sm font-semibold text-fg">
            <Settings className="w-4 h-4 text-accent" aria-hidden="true" /> Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-1.5 rounded-lg text-fg-muted hover:text-fg hover:bg-elevated transition active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Segmented Tabs */}
        <div className="px-5 pt-3 pb-2 border-b border-line bg-sunken/40 shrink-0">
          <div role="tablist" aria-label="Settings sections" className="inline-flex p-1 rounded-xl bg-sunken border border-line gap-1">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'general'}
              onClick={() => setTab('general')}
              className={`relative inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                tab === 'general' ? 'text-fg' : 'text-fg-muted hover:text-fg'
              }`}
            >
              {tab === 'general' && (
                <m.span layoutId="settings-tab-pill" transition={SPRING_SNAPPY} className="absolute inset-0 rounded-lg bg-surface shadow-sm border border-line" aria-hidden />
              )}
              <span className="relative z-10 inline-flex items-center gap-1.5">
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" /> General
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'diagnostics'}
              onClick={() => setTab('diagnostics')}
              className={`relative inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                tab === 'diagnostics' ? 'text-fg' : 'text-fg-muted hover:text-fg'
              }`}
            >
              {tab === 'diagnostics' && (
                <m.span layoutId="settings-tab-pill" transition={SPRING_SNAPPY} className="absolute inset-0 rounded-lg bg-surface shadow-sm border border-line" aria-hidden />
              )}
              <span className="relative z-10 inline-flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5" aria-hidden="true" /> Diagnostics
              </span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 text-sm">
          {tab === 'general' ? (
            <div className="space-y-6">
              <section aria-labelledby="settings-appearance">
                <h3 id="settings-appearance" className="text-[11px] font-semibold uppercase tracking-wider text-fg-subtle mb-2.5">
                  Appearance
                </h3>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-fg">Colour theme</span>
                  <ThemeSwitcher />
                </div>
              </section>

              <div className="border-t border-line" />

              <section aria-labelledby="settings-capture" className="space-y-3">
                <h3 id="settings-capture" className="text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">
                  Snapshots &amp; Charting
                </h3>
                <fieldset className="space-y-2.5">
                  <legend className="sr-only">When a snapshot is captured</legend>
                  {SNAPSHOT_OPTIONS.map((o) => (
                    <label
                      key={o.id}
                      className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition ${
                        snapshotBehaviour === o.id ? 'border-accent/60 bg-accent-soft/40' : 'border-line bg-sunken/30 hover:bg-elevated/50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="snapshot-behaviour"
                        checked={snapshotBehaviour === o.id}
                        onChange={() => setSnapshotBehaviour(o.id)}
                        className="mt-0.5 accent-[rgb(var(--accent))]"
                      />
                      <span>
                        <span className="block font-medium text-fg text-xs">{o.label}</span>
                        <span className="block text-xs text-fg-muted mt-0.5">{o.hint}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
                <label className="flex items-center justify-between gap-3 cursor-pointer pt-1">
                  <span className="text-fg">Shutter sound</span>
                  <input
                    type="checkbox"
                    checked={shutterSound}
                    onChange={(e) => setShutterSound(e.target.checked)}
                    className="w-4 h-4 accent-[rgb(var(--accent))]"
                  />
                </label>
                <label className="flex items-center justify-between gap-3">
                  <span className="text-fg">Tooth numbering system</span>
                  <select
                    value={toothSystem}
                    onChange={(e) => setToothSystem(e.target.value as ToothSystem)}
                    className="bg-sunken border border-line rounded-lg px-2.5 py-1.5 text-xs text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <option value="FDI">FDI (ISO 3950)</option>
                    <option value="Universal">Universal (US)</option>
                  </select>
                </label>
              </section>

              <div className="border-t border-line" />

              <section aria-labelledby="settings-keys" className="flex items-center justify-between gap-3">
                <div>
                  <h3 id="settings-keys" className="text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">
                    Keyboard
                  </h3>
                  <p className="text-xs text-fg-muted mt-0.5">View shortcuts for mute, freeze, and studio tools</p>
                </div>
                <button
                  type="button"
                  onClick={onOpenShortcuts}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-line bg-elevated hover:bg-sunken text-xs font-medium text-fg transition active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <Keyboard className="w-3.5 h-3.5 text-fg-muted" aria-hidden="true" /> Shortcuts
                </button>
              </section>
            </div>
          ) : (
            <section aria-labelledby="settings-diag">
              <h3 id="settings-diag" className="text-[11px] font-semibold uppercase tracking-wider text-fg-subtle mb-3">
                Live WebRTC Telemetry
              </h3>
              <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-xs bg-sunken/50 border border-line rounded-xl p-4">
                <dt className="text-fg-muted">Media transport</dt>
                <dd className="font-mono text-fg text-right">{transport === 'sfu' ? 'SFU (LiveKit)' : 'P2P (WebRTC mesh)'}</dd>
                {links.length === 0 && (
                  <>
                    <dt className="text-fg-muted">Links</dt>
                    <dd className="text-fg text-right">No peers yet</dd>
                  </>
                )}
                {links.map((l) => (
                  <React.Fragment key={l.label}>
                    <dt className="text-fg-muted">{l.label} link</dt>
                    <dd className="text-fg text-right">{LINK_TEXT[l.state]}</dd>
                  </React.Fragment>
                ))}
                <dt className="text-fg-muted">ICE candidate</dt>
                <dd className="font-mono text-fg text-right">
                  {candidateType ?? 'n/a'}
                  {candidateType === 'relay' ? ' (TURN relay)' : ''}
                </dd>
                <dt className="text-fg-muted">Bandwidth tier</dt>
                <dd className="text-fg text-right">{activeTier}</dd>
                <dt className="text-fg-muted">Round-trip time</dt>
                <dd className="clinical-nums text-fg text-right">{fmt(metrics?.rttMs, 'ms')}</dd>
                <dt className="text-fg-muted">Packet loss</dt>
                <dd className="clinical-nums text-fg text-right">{fmt(metrics?.packetLossPercent, '%', 1)}</dd>
                <dt className="text-fg-muted">Uplink estimate</dt>
                <dd className="clinical-nums text-fg text-right">{fmt(metrics?.uplinkKbps, 'kbps')}</dd>
                <dt className="text-fg-muted">Sending</dt>
                <dd className="clinical-nums text-fg text-right">{fmt(metrics?.sentKbps, 'kbps')}</dd>
                <dt className="text-fg-muted">Frame rate</dt>
                <dd className="clinical-nums text-fg text-right">{fmt(metrics?.fps, 'fps')}</dd>
                <dt className="text-fg-muted">Encoder limit</dt>
                <dd className="text-fg text-right">{metrics?.qualityLimitationReason || 'n/a'}</dd>
              </dl>
            </section>
          )}
        </div>
          </m.div>
        </m.div>
      )}
    </AnimatePresence>
  );
}
