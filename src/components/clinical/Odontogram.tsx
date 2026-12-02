'use client';

import React, { useMemo } from 'react';
import type { FreezeFramePayload } from '@/lib/webrtc-types';
import {
  FDI_LOWER_ROW,
  FDI_UPPER_ROW,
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

/** 32-tooth chart summarising every tooth badge placed across all snapshots. */
export function Odontogram({ snapshots, system, onSystemChange, className = '' }: OdontogramProps) {
  const summary = useMemo(() => aggregateOdontogram(snapshots), [snapshots]);
  const findings = useMemo(() => orderedFindings(summary), [summary]);

  const renderRow = (row: string[], label: string) => (
    <div role="group" aria-label={label} className="grid gap-[2px]" style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}>
      {row.map((fdi) => {
        const tooth = getToothByFdi(fdi)!;
        const f = summary.byTooth.get(fdi);
        const color = f ? f.conditions[0].color : undefined;
        const desc = f
          ? `${tooth.name}: ${f.conditions.map((c) => `${c.label} x${c.count}`).join(', ')}`
          : `${tooth.name}: no findings`;
        return (
          <div
            key={fdi}
            title={desc}
            aria-label={desc}
            role="img"
            className={`flex items-center justify-center h-7 rounded text-[11px] font-mono font-bold border clinical-nums ${
              f ? 'text-slate-950' : 'bg-elevated text-fg-muted border-line'
            }`}
            style={f ? { backgroundColor: color, borderColor: color } : undefined}
          >
            {toothLabel(tooth, system).replace('#', '')}
          </div>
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
            className="px-2.5 py-1 rounded-lg bg-accent-soft text-accent-soft-fg border border-accent/40 text-xs font-mono font-semibold cursor-pointer"
          >
            {system}
          </button>
        )}
      </div>
      <div className="space-y-1">
        <div className="text-[11px] text-fg-subtle flex justify-between">
          <span>Upper right</span>
          <span>Upper left</span>
        </div>
        {renderRow(FDI_UPPER_ROW, 'Upper arch')}
        {renderRow(FDI_LOWER_ROW, 'Lower arch')}
        <div className="text-[11px] text-fg-subtle flex justify-between">
          <span>Lower right</span>
          <span>Lower left</span>
        </div>
      </div>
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
