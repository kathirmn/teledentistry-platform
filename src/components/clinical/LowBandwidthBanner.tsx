'use client';

import React from 'react';
import { NetworkHealthStats } from '@/lib/webrtc-types';
import { Activity, Sliders, Cpu } from 'lucide-react';

/** Same shape as NetworkHealthStats but metrics may be null until the first getStats() sample arrives. */
export interface LowBandwidthStats extends Omit<NetworkHealthStats, 'rttMs' | 'packetLossPercent' | 'currentUplinkKbps'> {
  rttMs: number | null;
  packetLossPercent: number | null;
  currentUplinkKbps: number | null;
}

export interface LowBandwidthBannerProps {
  stats: LowBandwidthStats;
  /** RTCOutboundRtpStreamStats.qualityLimitationReason: 'none' | 'bandwidth' | 'cpu' | 'other'. */
  qualityLimitationReason?: string | null;
  onToggleForceMode: () => void;
}

const num = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

export function LowBandwidthBanner({ stats, qualityLimitationReason = null, onToggleForceMode }: LowBandwidthBannerProps) {
  const stage = stats.activeStage ?? (stats.activeTier === 'critical' ? 'survival' : stats.activeTier === 'moderate' ? 'balanced' : 'optimal');
  const tier = (() => {
    switch (stage) {
      case 'survival':
        return {
          label: 'Survival Mode',
          bg: 'bg-rose-950/40 text-rose-200 border-rose-800/60',
          desc: 'Audio + Intraoral Protected; secondary feeds paused',
        };
      case 'shed-2':
        return {
          label: '2 Feeds Paused',
          bg: 'bg-rose-950/40 text-rose-200 border-rose-800/60',
          desc: 'Audio + Intraoral Protected; face cams paused',
        };
      case 'shed-1':
        return {
          label: '1 Feed Paused',
          bg: 'bg-amber-950/40 text-amber-200 border-amber-800/60',
          desc: 'Audio + Intraoral Protected; webcam paused',
        };
      case 'balanced':
        return {
          label: 'Hotspot Balanced',
          bg: 'bg-amber-950/40 text-amber-200 border-amber-800/60',
          desc: 'Audio + Intraoral Protected; all cameras live',
        };
      default:
        return {
          label: 'Optimal',
          bg: 'bg-emerald-950/40 text-emerald-200 border-emerald-800/60',
          desc: 'Full multi-feed streaming with Opus RED audio',
        };
    }
  })();

  const measuring = !num(stats.rttMs) && !num(stats.packetLossPercent) && !num(stats.currentUplinkKbps);
  const limited = qualityLimitationReason && qualityLimitationReason !== 'none' ? qualityLimitationReason : null;

  const Metric = ({ name, value }: { name: string; value: string | null }) => (
    <span>
      {name}: <strong className="text-slate-100">{value ?? '--'}</strong>
    </span>
  );

  return (
    <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-slate-950/80 border-b border-slate-800 text-xs select-none">
      <div className="flex items-center gap-3 min-w-0">
        <div className={`flex items-center gap-1.5 px-2 py-0.5 rounded-md border font-semibold shrink-0 ${tier.bg}`}>
          <Activity className="w-3.5 h-3.5 motion-safe:animate-pulse" aria-hidden="true" />
          <span>{tier.label}</span>
        </div>

        <div className="hidden sm:flex items-center gap-3 text-slate-400 font-mono" aria-live="off">
          {measuring ? (
            <span className="italic">Measuring…</span>
          ) : (
            <>
              <Metric name="RTT" value={num(stats.rttMs) ? `${Math.round(stats.rttMs)}ms` : null} />
              <Metric name="Loss" value={num(stats.packetLossPercent) ? `${stats.packetLossPercent.toFixed(1)}%` : null} />
              <Metric name="Uplink" value={num(stats.currentUplinkKbps) ? `${Math.round(stats.currentUplinkKbps)} kbps` : null} />
            </>
          )}
        </div>

        {limited && (
          <span
            className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-amber-800/60 bg-amber-950/40 text-amber-200 font-medium shrink-0"
            title="Reported by the browser encoder (qualityLimitationReason)"
          >
            {limited === 'cpu' && <Cpu className="w-3.5 h-3.5" aria-hidden="true" />}
            {limited === 'cpu' ? 'Limited by CPU' : limited === 'bandwidth' ? 'Limited by bandwidth' : `Limited: ${limited}`}
          </span>
        )}

        <span className="hidden xl:inline text-slate-500 truncate">({tier.desc})</span>
      </div>

      <button
        type="button"
        onClick={onToggleForceMode}
        aria-pressed={stats.forcedLowBandwidth}
        className={`flex items-center gap-1 px-2.5 py-1 rounded-md border transition text-xs font-medium shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
          stats.forcedLowBandwidth
            ? 'bg-cyan-600 text-white border-cyan-400 shadow'
            : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-800'
        }`}
      >
        <Sliders className="w-3.5 h-3.5" aria-hidden="true" />
        {stats.forcedLowBandwidth ? 'Low-BW mode: FORCED ON' : 'Low-BW mode: AUTO'}
      </button>
    </div>
  );
}
