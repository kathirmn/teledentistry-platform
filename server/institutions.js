'use strict';

/**
 * Extensible registry of institutions enabled for Institution Mode & CCTV Admin Portal.
 * Normal Mode (/) rooms always have institutionId: null.
 */
const INSTITUTIONS = Object.freeze([
  Object.freeze({
    id: 'vinayaka-missions',
    name: 'Vinayaka Missions',
    shortName: 'Vinayaka Missions',
  }),
]);

const BY_ID = new Map(INSTITUTIONS.map((inst) => [inst.id, inst]));

function getInstitution(id) {
  if (typeof id !== 'string') return null;
  return BY_ID.get(id.trim().toLowerCase()) || null;
}

function isValidInstitutionId(id) {
  return Boolean(getInstitution(id));
}

module.exports = { INSTITUTIONS, getInstitution, isValidInstitutionId };
