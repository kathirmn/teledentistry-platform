'use client';

import React, { useMemo, useState } from 'react';
import type { FreezeFramePayload } from '@/lib/webrtc-types';
import {
  ToothSystemName,
  aggregateOdontogram,
  getToothByFdi,
  orderedFindings,
  toothLabel,
} from '@/lib/dental-constants';

interface OdontogramProps {
  snapshots: FreezeFramePayload[];
  system: ToothSystemName;
  onSystemChange?: (s: ToothSystemName) => void;
  className?: string;
}

const Q_UR = ['18', '17', '16', '15', '14', '13', '12', '11'];
const Q_UL = ['21', '22', '23', '24', '25', '26', '27', '28'];
const Q_LR = ['48', '47', '46', '45', '44', '43', '42', '41'];
const Q_LL = ['31', '32', '33', '34', '35', '36', '37', '38'];

/** 32-tooth 4-quadrant chart summarising every tooth badge placed across all snapshots. */
export function Odontogram({ snapshots, system, onSystemChange, className = '' }: OdontogramProps) {
  const summary = useMemo(() => aggregateOdontogram(snapshots), [snapshots]);
  const findings = useMemo(() => orderedFindings(summary), [summary]);
  const [selectedFdi, setSelectedFdi] = useState<string | null>(null);

  const selectedTooth = selectedFdi ? getToothByFdi(selectedFdi) : null;
  const selectedSummary = selectedFdi ? summary.byTooth.get(selectedFdi) : undefined;

  const renderQuadrant = (quad: string[], label: string) => (
    <div role="group" aria-label={label} className="grid grid-cols-4 gap-1">
      {quad.map((fdi) => {
        const tooth = getToothByFdi(fdi)!;
        const f = summary.byTooth.get(fdi);
        const color = f ? f.conditions[0].color : undefined;
        const isSelected = selectedFdi === fdi;
        const desc = f
          ? `${tooth.name}: ${f.conditions.map((c) => `${c.label} x${c.count}`).join(', ')}`
          : `${tooth.name}: no findings`;
        return (
          <button
            key={fdi}
            type="button"
            title={desc}
            aria-label={desc}
            aria-pressed={isSelected}
            onClick={() => setSelectedFdi((prev) => (prev === fdi ? null : fdi))}
            className={`flex items-center justify-center h-8 rounded-md text-xs font-mono font-bold border clinical-nums transition-all duration-150 active:scale-[0.95] cursor-pointer ${
              f
                ? 'text-slate-950'
                : isSelected
                ? 'bg-accent text-accent-fg border-accent shadow-sm'
                : 'bg-elevated hover:bg-sunken text-fg-muted border-line'
            } ${isSelected && f ? 'ring-2 ring-accent ring-offset-1 ring-offset-surface' : ''}`}
            style={f ? { backgroundColor: color, borderColor: color } : undefined}
          >
            {toothLabel(tooth, system).replace('#', '')}
          </button>
        );
      })}
    </div>
  );

  return (
    <section aria-label="Odontogram summary" className={`text-fg ${className}`}>
      <div className="flex items-center justify-between mb-2.5">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
          Odontogram ({summary.totalBadges} finding{summary.totalBadges === 1 ? '' : 's'})
        </h4>
        {onSystemChange && (
          <button
            type="button"
            onClick={() => onSystemChange(system === 'FDI' ? 'Universal' : 'FDI')}
            aria-label={`Numbering system: ${system}. Click to switch.`}
            className="px-2.5 py-1 rounded-lg bg-accent-soft text-accent-soft-fg border border-accent/40 text-xs font-mono font-semibold cursor-pointer transition active:scale-[0.97]"
          >
            {system}
          </button>
        )}
      </div>

      <div className="rounded-xl border border-line bg-canvas p-2.5 space-y-1.5">
        <div className="text-[11px] font-medium text-fg-subtle flex justify-between px-0.5">
          <span>UR (Q1)</span>
          <span>UL (Q2)</span>
        </div>

        <div className="grid grid-cols-[1fr_auto_1fr] gap-2 items-center">
          {renderQuadrant(Q_UR, 'Upper right quadrant')}
          <span className="w-px self-stretch bg-line-strong" aria-hidden />
          {renderQuadrant(Q_UL, 'Upper left quadrant')}
        </div>

        <div className="h-px bg-line-strong my-1" aria-hidden />

        <div className="grid grid-cols-[1fr_auto_1fr] gap-2 items-center">
          {renderQuadrant(Q_LR, 'Lower right quadrant')}
          <span className="w-px self-stretch bg-line-strong" aria-hidden />
          {renderQuadrant(Q_LL, 'Lower left quadrant')}
        </div>

        <div className="text-[11px] font-medium text-fg-subtle flex justify-between px-0.5">
          <span>LR (Q4)</span>
          <span>LL (Q3)</span>
        </div>
      </div>

      {selectedTooth && (
        <div className="mt-2.5 p-2.5 rounded-xl bg-elevated border border-line text-xs space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-fg">
              <span className="font-mono clinical-nums">{toothLabel(selectedTooth, system)}</span> &mdash; {selectedTooth.name}
            </span>
          </div>
          {selectedSummary ? (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {selectedSummary.conditions.map((c) => (
                <span
                  key={c.label}
                  className="px-1.5 py-0.5 rounded border text-xs font-medium"
                  style={{ borderColor: c.color, color: c.color }}
                >
                  {c.label}
                  {c.count > 1 ? ` ×${c.count}` : ''}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-fg-muted">No clinical findings tagged on this tooth.</p>
          )}
        </div>
      )}

      {findings.length === 0 ? (
        <p className="mt-3 text-xs text-fg-muted">No tooth badges placed yet. Use the tooth tag tool in Freeze Studio.</p>
      ) : (
        <ul className="mt-3 space-y-1.5">
          {findings.map((f) => (
            <li key={f.tooth.fdi} className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="font-mono font-bold text-fg clinical-nums">{toothLabel(f.tooth, system)}</span>
              {f.conditions.map((c) => (
                <span
                  key={c.label}
                  className="px-1.5 py-0.5 rounded border text-xs font-medium"
                  style={{ borderColor: c.color, color: c.color }}
                >
                  {c.label}
                  {c.count > 1 ? ` ×${c.count}` : ''}
                </span>
              ))}
            </li>
          ))}
        </ul>
      )}
      {summary.unmapped > 0 && (
        <p className="mt-2 text-xs text-warning">{summary.unmapped} badge(s) used an unrecognised tooth number.</p>
      )}
    </section>
  );
}
