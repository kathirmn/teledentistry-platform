import { describe, expect, it } from 'vitest';
import { aggregateOdontogram, orderedFindings, resolveBadgeTooth, DENTAL_TEETH } from '@/lib/dental-constants';

const b = (toothNumber: string, system: 'FDI' | 'Universal', conditionTag?: string) => ({
  toothNumber, system, conditionTag, color: '#ef4444',
});

describe('odontogram', () => {
  it('has 32 teeth', () => {
    expect(DENTAL_TEETH).toHaveLength(32);
  });
  it('resolves both numbering systems to the same tooth', () => {
    expect(resolveBadgeTooth('14', 'FDI')?.universal).toBe('5');
    expect(resolveBadgeTooth('#5', 'Universal')?.fdi).toBe('14');
    expect(resolveBadgeTooth('99', 'FDI')).toBeUndefined();
  });
  it('aggregates badges across snapshots regardless of system', () => {
    const summary = aggregateOdontogram([
      { id: 's1', annotations: { badges: [b('14', 'FDI', 'Caries / Decay'), b('36', 'FDI', 'Cracked / Fracture')] } },
      { id: 's2', annotations: { badges: [b('#5', 'Universal', 'Caries / Decay'), b('#5', 'Universal', 'Gingival Recession'), b('77', 'FDI')] } },
      { id: 's3' },
    ]);
    expect(summary.totalBadges).toBe(5);
    expect(summary.unmapped).toBe(1);
    const t14 = summary.byTooth.get('14')!;
    expect(t14.total).toBe(3);
    expect(t14.snapshotIds).toEqual(['s1', 's2']);
    expect(t14.conditions.find((c) => c.label === 'Caries / Decay')?.count).toBe(2);
    expect(orderedFindings(summary).map((f) => f.tooth.fdi)).toEqual(['14', '36']);
  });
});
