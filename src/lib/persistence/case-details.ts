/** Structured clinical case metadata + pure helpers (no browser APIs). */

export interface CaseDetails {
  /** Pseudonym / case code. Never a real patient name. */
  patientAlias: string;
  clinicName: string;
  chiefComplaint: string;
  provisionalDiagnosis: string;
  treatmentPlan: string;
  followUp: string;
  notes: string;
}

export const EMPTY_CASE_DETAILS: CaseDetails = {
  patientAlias: '',
  clinicName: '',
  chiefComplaint: '',
  provisionalDiagnosis: '',
  treatmentPlan: '',
  followUp: '',
  notes: '',
};

export const CASE_FIELD_LIMITS = {
  patientAlias: 40,
  clinicName: 120,
  chiefComplaint: 500,
  provisionalDiagnosis: 500,
  treatmentPlan: 1500,
  followUp: 800,
  notes: 3000,
} as const;

export function normalizeCaseDetails(input: Partial<CaseDetails> | null | undefined): CaseDetails {
  const out: CaseDetails = { ...EMPTY_CASE_DETAILS };
  if (!input) return out;
  (Object.keys(EMPTY_CASE_DETAILS) as Array<keyof CaseDetails>).forEach((k) => {
    const v = input[k];
    if (typeof v === 'string') out[k] = v.slice(0, CASE_FIELD_LIMITS[k]);
  });
  return out;
}

export interface AliasValidation {
  /** 'error' blocks export, 'warn' is advisory, null is fine. */
  level: 'error' | 'warn' | null;
  message: string;
}

const ALIAS_ALLOWED = /^[A-Za-z0-9][A-Za-z0-9 _\-./]*$/;

/**
 * Validates a patient pseudonym. We cannot know if a string is a real name, so
 * we block obvious identifiers (email, phone, long digit runs) and warn on
 * "Firstname Lastname"-looking input.
 */
export function validatePatientAlias(alias: string): AliasValidation {
  const v = alias.trim();
  if (v === '') return { level: null, message: '' };
  if (v.length > CASE_FIELD_LIMITS.patientAlias) {
    return { level: 'error', message: `Keep the alias under ${CASE_FIELD_LIMITS.patientAlias} characters.` };
  }
  if (/@/.test(v) || /\d{7,}/.test(v.replace(/[\s\-.]/g, ''))) {
    return { level: 'error', message: 'Looks like an email or phone/ID number. Use a pseudonym such as CASE-A17.' };
  }
  if (!ALIAS_ALLOWED.test(v)) {
    return { level: 'error', message: 'Use letters, digits, space, - _ . / only.' };
  }
  if (/^[A-Za-z]{2,}(?:\s+[A-Za-z]{2,}){1,3}$/.test(v) && !/\d/.test(v)) {
    return { level: 'warn', message: 'This looks like a real name. Prefer a pseudonym or case code (e.g. PT-A17).' };
  }
  return { level: null, message: '' };
}

/** "1h 05m", "12m 03s", "45s". Negative / NaN input yields "0s". */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0s';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}
