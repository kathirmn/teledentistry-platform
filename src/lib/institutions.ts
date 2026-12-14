/**
 * Client-side mirror of server/institutions.js.
 * Keeps `/` Normal Mode untouched while enabling `/institution` and `/institution/admin`.
 */
export interface InstitutionConfig {
  id: string;
  name: string;
  shortName: string;
}

export const DEFAULT_INSTITUTION_ID = 'vinayaka-missions';

export const INSTITUTIONS: readonly InstitutionConfig[] = [
  {
    id: 'vinayaka-missions',
    name: 'Vinayaka Missions',
    shortName: 'Vinayaka Missions',
  },
];

export function getInstitutionById(id: string | null | undefined): InstitutionConfig | null {
  if (!id) return null;
  const norm = id.trim().toLowerCase();
  return INSTITUTIONS.find((inst) => inst.id === norm) ?? null;
}
