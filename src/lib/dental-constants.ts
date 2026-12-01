export interface ToothInfo {
  fdi: string;
  universal: string;
  name: string;
  quadrant: 'UR' | 'UL' | 'LL' | 'LR';
  type: 'Incisor' | 'Canine' | 'Premolar' | 'Molar';
}

export const DENTAL_TEETH: ToothInfo[] = [
  // Upper Right (Quadrant 1 in FDI)
  { fdi: '18', universal: '1', name: 'Maxillary Right 3rd Molar', quadrant: 'UR', type: 'Molar' },
  { fdi: '17', universal: '2', name: 'Maxillary Right 2nd Molar', quadrant: 'UR', type: 'Molar' },
  { fdi: '16', universal: '3', name: 'Maxillary Right 1st Molar', quadrant: 'UR', type: 'Molar' },
  { fdi: '15', universal: '4', name: 'Maxillary Right 2nd Premolar', quadrant: 'UR', type: 'Premolar' },
  { fdi: '14', universal: '5', name: 'Maxillary Right 1st Premolar', quadrant: 'UR', type: 'Premolar' },
  { fdi: '13', universal: '6', name: 'Maxillary Right Canine', quadrant: 'UR', type: 'Canine' },
  { fdi: '12', universal: '7', name: 'Maxillary Right Lateral Incisor', quadrant: 'UR', type: 'Incisor' },
  { fdi: '11', universal: '8', name: 'Maxillary Right Central Incisor', quadrant: 'UR', type: 'Incisor' },

  // Upper Left (Quadrant 2 in FDI)
  { fdi: '21', universal: '9', name: 'Maxillary Left Central Incisor', quadrant: 'UL', type: 'Incisor' },
  { fdi: '22', universal: '10', name: 'Maxillary Left Lateral Incisor', quadrant: 'UL', type: 'Incisor' },
  { fdi: '23', universal: '11', name: 'Maxillary Left Canine', quadrant: 'UL', type: 'Canine' },
  { fdi: '24', universal: '12', name: 'Maxillary Left 1st Premolar', quadrant: 'UL', type: 'Premolar' },
  { fdi: '25', universal: '13', name: 'Maxillary Left 2nd Premolar', quadrant: 'UL', type: 'Premolar' },
  { fdi: '26', universal: '14', name: 'Maxillary Left 1st Molar', quadrant: 'UL', type: 'Molar' },
  { fdi: '27', universal: '15', name: 'Maxillary Left 2nd Molar', quadrant: 'UL', type: 'Molar' },
  { fdi: '28', universal: '16', name: 'Maxillary Left 3rd Molar', quadrant: 'UL', type: 'Molar' },

  // Lower Left (Quadrant 3 in FDI)
  { fdi: '38', universal: '17', name: 'Mandibular Left 3rd Molar', quadrant: 'LL', type: 'Molar' },
  { fdi: '37', universal: '18', name: 'Mandibular Left 2nd Molar', quadrant: 'LL', type: 'Molar' },
  { fdi: '36', universal: '19', name: 'Mandibular Left 1st Molar', quadrant: 'LL', type: 'Molar' },
  { fdi: '35', universal: '20', name: 'Mandibular Left 2nd Premolar', quadrant: 'LL', type: 'Premolar' },
  { fdi: '34', universal: '21', name: 'Mandibular Left 1st Premolar', quadrant: 'LL', type: 'Premolar' },
  { fdi: '33', universal: '22', name: 'Mandibular Left Canine', quadrant: 'LL', type: 'Canine' },
  { fdi: '32', universal: '23', name: 'Mandibular Left Lateral Incisor', quadrant: 'LL', type: 'Incisor' },
  { fdi: '31', universal: '24', name: 'Mandibular Left Central Incisor', quadrant: 'LL', type: 'Incisor' },

  // Lower Right (Quadrant 4 in FDI)
  { fdi: '41', universal: '25', name: 'Mandibular Right Central Incisor', quadrant: 'LR', type: 'Incisor' },
  { fdi: '42', universal: '26', name: 'Mandibular Right Lateral Incisor', quadrant: 'LR', type: 'Incisor' },
  { fdi: '43', universal: '27', name: 'Mandibular Right Canine', quadrant: 'LR', type: 'Canine' },
  { fdi: '44', universal: '28', name: 'Mandibular Right 1st Premolar', quadrant: 'LR', type: 'Premolar' },
  { fdi: '45', universal: '29', name: 'Mandibular Right 2nd Premolar', quadrant: 'LR', type: 'Premolar' },
  { fdi: '46', universal: '30', name: 'Mandibular Right 1st Molar', quadrant: 'LR', type: 'Molar' },
  { fdi: '47', universal: '31', name: 'Mandibular Right 2nd Molar', quadrant: 'LR', type: 'Molar' },
  { fdi: '48', universal: '32', name: 'Mandibular Right 3rd Molar', quadrant: 'LR', type: 'Molar' },
];

export const CLINICAL_CONDITION_TAGS = [
  { label: 'Caries / Decay', color: '#ef4444' }, // Red
  { label: 'Prep Margin', color: '#06b6d4' },    // Cyan
  { label: 'Cracked / Fracture', color: '#f59e0b' }, // Amber
  { label: 'Gingival Recession', color: '#ec4899' }, // Pink
  { label: 'Endodontic Canal', color: '#8b5cf6' }, // Purple
  { label: 'Calculus / Plaque', color: '#84cc16' }, // Lime
  { label: 'Sound / Clear', color: '#10b981' },   // Green
];

// ---------------------------------------------------------------------------
// Odontogram helpers (pure)
// ---------------------------------------------------------------------------
export type ToothSystemName = 'FDI' | 'Universal';

export const FDI_UPPER_ROW = ['18', '17', '16', '15', '14', '13', '12', '11', '21', '22', '23', '24', '25', '26', '27', '28'];
export const FDI_LOWER_ROW = ['48', '47', '46', '45', '44', '43', '42', '41', '31', '32', '33', '34', '35', '36', '37', '38'];

const BY_FDI = new Map(DENTAL_TEETH.map((t) => [t.fdi, t]));
const BY_UNIVERSAL = new Map(DENTAL_TEETH.map((t) => [t.universal, t]));

export function getToothByFdi(fdi: string): ToothInfo | undefined {
  return BY_FDI.get(fdi);
}

/** Label for a tooth in the requested numbering system ("14" / "#5"). */
export function toothLabel(tooth: ToothInfo, system: ToothSystemName): string {
  return system === 'FDI' ? tooth.fdi : `#${tooth.universal}`;
}

/** Resolves a badge's `toothNumber` ('14', '#5', '5') to its tooth, honouring the badge's own system. */
export function resolveBadgeTooth(toothNumber: string, system: ToothSystemName): ToothInfo | undefined {
  const raw = toothNumber.trim().replace(/^#/, '');
  if (system === 'Universal') return BY_UNIVERSAL.get(raw) ?? (toothNumber.trim().startsWith('#') ? undefined : BY_FDI.get(raw));
  return BY_FDI.get(raw);
}

export function conditionColor(label: string | undefined, fallback = '#94a3b8'): string {
  return CLINICAL_CONDITION_TAGS.find((t) => t.label === label)?.color ?? fallback;
}

export interface ToothFinding {
  tooth: ToothInfo;
  /** condition label -> number of badges placing it */
  conditions: Array<{ label: string; color: string; count: number }>;
  total: number;
  /** ids of snapshots that contain a badge on this tooth */
  snapshotIds: string[];
}

export interface OdontogramSummary {
  /** keyed by FDI number; only teeth with at least one badge */
  byTooth: Map<string, ToothFinding>;
  totalBadges: number;
  /** badges whose number could not be mapped to one of the 32 teeth */
  unmapped: number;
}

interface SnapshotLike {
  id: string;
  annotations?: { badges?: Array<{ toothNumber: string; system: ToothSystemName; conditionTag?: string; color: string }> };
}

/** Aggregates every DentalBadge placed across all snapshots into per-tooth findings. */
export function aggregateOdontogram(snapshots: SnapshotLike[]): OdontogramSummary {
  const byTooth = new Map<string, ToothFinding>();
  let totalBadges = 0;
  let unmapped = 0;
  for (const snap of snapshots) {
    for (const b of snap.annotations?.badges ?? []) {
      totalBadges += 1;
      const tooth = resolveBadgeTooth(b.toothNumber, b.system);
      if (!tooth) {
        unmapped += 1;
        continue;
      }
      let f = byTooth.get(tooth.fdi);
      if (!f) {
        f = { tooth, conditions: [], total: 0, snapshotIds: [] };
        byTooth.set(tooth.fdi, f);
      }
      f.total += 1;
      if (!f.snapshotIds.includes(snap.id)) f.snapshotIds.push(snap.id);
      const label = b.conditionTag || 'Flagged';
      const existing = f.conditions.find((c) => c.label === label);
      if (existing) existing.count += 1;
      else f.conditions.push({ label, color: conditionColor(label, b.color), count: 1 });
    }
  }
  return { byTooth, totalBadges, unmapped };
}

/** Findings ordered by FDI quadrant sequence (upper arch then lower) for tables. */
export function orderedFindings(summary: OdontogramSummary): ToothFinding[] {
  const order = [...FDI_UPPER_ROW, ...FDI_LOWER_ROW];
  return order.map((fdi) => summary.byTooth.get(fdi)).filter((f): f is ToothFinding => !!f);
}
