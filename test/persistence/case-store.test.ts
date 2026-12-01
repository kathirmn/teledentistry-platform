import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CASE_TTL_MS,
  clearCase,
  closeCaseDb,
  createEmptyCase,
  getCase,
  listCaseIds,
  mergeById,
  purgeExpiredCases,
  putCase,
} from '@/lib/persistence/case-store';
import { formatDuration, validatePatientAlias } from '@/lib/persistence/case-details';

beforeEach(async () => {
  await closeCaseDb();
  indexedDB.deleteDatabase('teledentistry');
});

describe('case-store', () => {
  it('creates, reads, updates and clears a case', async () => {
    const rec = createEmptyCase('CASE-ABC123');
    rec.caseDetails.chiefComplaint = 'Pain 36';
    await putCase(rec);
    const got = await getCase('CASE-ABC123');
    expect(got?.caseDetails.chiefComplaint).toBe('Pain 36');

    await putCase({ ...rec, caseDetails: { ...rec.caseDetails, chiefComplaint: 'Swelling' } });
    expect((await getCase('CASE-ABC123'))?.caseDetails.chiefComplaint).toBe('Swelling');

    await clearCase('CASE-ABC123');
    expect(await getCase('CASE-ABC123')).toBeNull();
  });

  it('keeps rooms isolated', async () => {
    await putCase(createEmptyCase('CASE-AAAAAA'));
    await putCase(createEmptyCase('CASE-BBBBBB'));
    expect((await listCaseIds()).sort()).toEqual(['CASE-AAAAAA', 'CASE-BBBBBB']);
    await clearCase('CASE-AAAAAA');
    expect(await listCaseIds()).toEqual(['CASE-BBBBBB']);
  });

  it('purges records older than 24h', async () => {
    const now = Date.now();
    await putCase({ ...createEmptyCase('CASE-OLD000'), updatedAt: now - CASE_TTL_MS - 1000 }, false);
    await putCase({ ...createEmptyCase('CASE-NEW000'), updatedAt: now - 1000 }, false);
    const removed = await purgeExpiredCases(now);
    expect(removed).toBe(1);
    expect(await listCaseIds()).toEqual(['CASE-NEW000']);
  });

  it('getCase treats expired records as missing and deletes them', async () => {
    const now = Date.now();
    await putCase({ ...createEmptyCase('CASE-OLD111'), updatedAt: now - CASE_TTL_MS - 5 }, false);
    expect(await getCase('CASE-OLD111', now)).toBeNull();
    expect(await listCaseIds()).toEqual([]);
  });

  it('mergeById dedupes and respects preference', () => {
    const a = [{ id: '1', v: 'a' }, { id: '2', v: 'b' }];
    const b = [{ id: '2', v: 'B' }, { id: '3', v: 'c' }];
    expect(mergeById(a, b).map((x) => x.v)).toEqual(['a', 'b', 'c']);
    expect(mergeById(a, b, true).map((x) => x.v)).toEqual(['a', 'B', 'c']);
  });
});

describe('case-details helpers', () => {
  it('validates aliases', () => {
    expect(validatePatientAlias('').level).toBeNull();
    expect(validatePatientAlias('CASE-A17').level).toBeNull();
    expect(validatePatientAlias('John Smith').level).toBe('warn');
    expect(validatePatientAlias('a@b.com').level).toBe('error');
    expect(validatePatientAlias('9876543210').level).toBe('error');
  });
  it('formats durations', () => {
    expect(formatDuration(45_000)).toBe('45s');
    expect(formatDuration(12 * 60_000 + 3000)).toBe('12m 03s');
    expect(formatDuration(65 * 60_000)).toBe('1h 05m');
    expect(formatDuration(-5)).toBe('0s');
  });
});
