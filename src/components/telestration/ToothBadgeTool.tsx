'use client';

import React, { useState } from 'react';
import { DENTAL_TEETH, CLINICAL_CONDITION_TAGS, ToothInfo, getToothByFdi } from '@/lib/dental-constants';
import { Search } from 'lucide-react';

interface ToothBadgeToolProps {
  system: 'FDI' | 'Universal';
  selectedTooth: ToothInfo | null;
  selectedTag: string;
  onSelectTooth: (tooth: ToothInfo) => void;
  onSelectTag: (tag: string) => void;
  onToggleSystem: () => void;
}

const Q_UR = ['18', '17', '16', '15', '14', '13', '12', '11'];
const Q_UL = ['21', '22', '23', '24', '25', '26', '27', '28'];
const Q_LR = ['48', '47', '46', '45', '44', '43', '42', '41'];
const Q_LL = ['31', '32', '33', '34', '35', '36', '37', '38'];

/**
 * 4-Quadrant Anatomical Dental Chart for docked Freeze & Annotate Studio inspector rail.
 */
export function ToothBadgeTool({
  system,
  selectedTooth,
  selectedTag,
  onSelectTooth,
  onSelectTag,
  onToggleSystem,
}: ToothBadgeToolProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const q = searchTerm.trim().toLowerCase();

  const matches = (t: ToothInfo) =>
    !q || t.fdi.includes(q) || t.universal.includes(q) || t.name.toLowerCase().includes(q);

  const renderQuadrant = (fdis: string[], label: string) => (
    <div role="group" aria-label={label} className="grid grid-cols-4 gap-1">
      {fdis.map((fdi) => {
        const tooth = getToothByFdi(fdi) ?? DENTAL_TEETH[0];
        const badgeLabel = system === 'FDI' ? tooth.fdi : tooth.universal;
        const isSelected = selectedTooth?.fdi === tooth.fdi;
        const hit = matches(tooth);
        return (
          <button
            key={tooth.fdi}
            type="button"
            title={`${tooth.name} (${system === 'FDI' ? tooth.fdi : `#${tooth.universal}`})`}
            onClick={() => onSelectTooth(tooth)}
            aria-pressed={isSelected}
            className={`h-8 rounded-md font-mono text-xs font-bold clinical-nums transition-all duration-150 active:scale-[0.95] cursor-pointer ${
              isSelected
                ? 'bg-accent text-accent-fg border border-accent shadow-sm'
                : hit
                ? 'bg-elevated hover:bg-sunken text-fg border border-line'
                : 'bg-elevated/40 text-fg-subtle/40 border border-line/40'
            }`}
          >
            {badgeLabel}
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="w-full space-y-3 text-xs select-none">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-fg-muted uppercase tracking-wider">4-Quadrant Tooth Chart</span>
        <button
          type="button"
          onClick={onToggleSystem}
          aria-label={`Numbering system ${system}, click to switch`}
          className="px-2.5 py-1 rounded-lg bg-accent-soft text-accent-soft-fg border border-accent/40 text-xs font-mono font-semibold transition-all duration-150 active:scale-[0.97] cursor-pointer"
        >
          {system}
        </button>
      </div>

      {/* Quick Search */}
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-fg-subtle absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden />
        <input
          type="text"
          placeholder="Filter tooth # or name..."
          aria-label="Filter tooth number or name"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="w-full h-8 bg-canvas border border-line rounded-lg pl-8 pr-2.5 text-fg placeholder:text-fg-subtle focus:outline-none focus:border-accent text-xs"
        />
      </div>

      {/* Anatomical 4-Quadrant Grid with Midline & Arch Dividers */}
      <div className="rounded-xl border border-line bg-canvas p-2 space-y-1.5">
        <div className="flex justify-between text-[10px] font-medium text-fg-subtle px-0.5">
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

        <div className="flex justify-between text-[10px] font-medium text-fg-subtle px-0.5">
          <span>LR (Q4)</span>
          <span>LL (Q3)</span>
        </div>
      </div>

      {/* Selected Tooth Readout */}
      {selectedTooth && (
        <p className="text-xs text-fg-muted">
          Selected:{' '}
          <strong className="text-fg font-mono clinical-nums">
            {system === 'FDI' ? selectedTooth.fdi : `#${selectedTooth.universal}`}
          </strong>{' '}
          &mdash; {selectedTooth.name}
        </p>
      )}

      {/* Clinical Condition Pills */}
      <div className="pt-2 border-t border-line">
        <p className="text-xs font-semibold text-fg-muted mb-1.5">Clinical condition tag</p>
        <div className="flex flex-wrap gap-1.5">
          {CLINICAL_CONDITION_TAGS.map((tag) => {
            const isSelected = selectedTag === tag.label;
            return (
              <button
                key={tag.label}
                type="button"
                onClick={() => onSelectTag(tag.label)}
                aria-pressed={isSelected}
                style={{
                  borderColor: isSelected ? tag.color : undefined,
                  backgroundColor: isSelected ? `${tag.color}22` : undefined,
                  color: isSelected ? tag.color : undefined,
                }}
                className={`px-2.5 py-1 rounded-lg text-xs border font-medium transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                  isSelected ? '' : 'bg-elevated border-line text-fg-muted hover:text-fg'
                }`}
              >
                {tag.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
