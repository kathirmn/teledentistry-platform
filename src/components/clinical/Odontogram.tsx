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
    <div role="group" aria-label={label} className="grid grid-cols-16 gap-[2px]" style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}>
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
            className={`flex items-center justify-center h-7 rounded text-xs font-mono font-bold border ${
              f ? 'text-slate-950' : 'bg-slate-900 text-slate-400 border-slate-800'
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
    <section aria-label="Odontogram summary" className={`text-slate-200 ${className}`}>
      <div className="flex items-center justify-between mb-2">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
          Odontogram ({summary.totalBadges} finding{summary.totalBadges === 1 ? '' : 's'})
        </h4>
        {onSystemChange && (
          <button
            type="button"
            onClick={() => onSystemChange(system === 'FDI' ? 'Universal' : 'FDI')}
            aria-label={`Numbering system: ${system}. Click to switch.`}
            className="px-2 py-0.5 rounded bg-cyan-950 text-cyan-300 border border-cyan-800 text-xs font-mono hover:bg-cyan-900"
          >
            {system}
          </button>
        )}
      </div>
      <div className="space-y-1">
        <div className="text-xs text-slate-400 flex justify-between"><span>Upper right</span><span>Upper left</span></div>
        {renderRow(FDI_UPPER_ROW, 'Upper arch')}
        {renderRow(FDI_LOWER_ROW, 'Lower arch')}
        <div className="text-xs text-slate-400 flex justify-between"><span>Lower right</span><span>Lower left</span></div>
      </div>
      {findings.length === 0 ? (
        <p className="mt-2 text-xs text-slate-400">No tooth badges placed yet. Use the tooth tag tool in the annotate studio.</p>
      ) : (
        <ul className="mt-2 space-y-1">
          {findings.map((f) => (
            <li key={f.tooth.fdi} className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="font-mono font-bold text-slate-100">{toothLabel(f.tooth, system)}</span>
              {f.conditions.map((c) => (
                <span
                  key={c.label}
                  className="px-1.5 py-0.5 rounded border text-xs"
                  style={{ borderColor: c.color, color: c.color }}
                >
                  {c.label}{c.count > 1 ? ` x${c.count}` : ''}
                </span>
              ))}
            </li>
          ))}
        </ul>
      )}
      {summary.unmapped > 0 && (
        <p className="mt-1 text-xs text-amber-400">{summary.unmapped} badge(s) used an unrecognised tooth number.</p>
      )}
    </section>
  );
}
