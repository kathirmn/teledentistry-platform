'use strict';
const crypto = require('crypto');
const { verifyPassword } = require('./db/migrate');

const COOKIE_NAME = 'td_staff_session';
const SESSION_TTL_SECONDS = 12 * 3600;

function parseCookies(header) {
  const out = {};
  if (!header || typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function timingEqualStr(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) {
    crypto.timingSafeEqual(ba, ba);
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Isolated Senior Staff authentication & HMAC-SHA256 HttpOnly cookie service backed by cached Neon repository.
 * Embeds tokenVersion in cookies for instant revocation on disable / password reset / force sign-out / suspend.
 */
function createStaffAuth({ config, repository }) {
  const secretKey = crypto
    .createHash('sha256')
    .update('staff:' + String(config.institutionSessionSecret || config.roomTokenSecret))
    .digest();

  async function authenticate({ institutionId, email, password }) {
    const inst = await repository.getInstitution(institutionId);
    if (!inst || inst.status !== 'active') return null;
    const staff = await repository.findStaffForLogin(inst.id, email);
    if (!staff || staff.status !== 'active') return null;
    if (!verifyPassword(password, staff.passwordHash)) return null;
    await repository.recordStaffLogin(staff.id);
    return {
      staffId: staff.id,
      institutionId: inst.id,
      institutionName: inst.name,
      email: staff.email,
      fullName: staff.fullName,
      designation: staff.designation,
      tokenVersion: staff.tokenVersion,
    };
  }

  function signSession({ staffId, institutionId, email, fullName, tokenVersion = 1 }) {
    const now = Math.floor(Date.now() / 1000);
    const exp = now + SESSION_TTL_SECONDS;
    const payload = {
      role: 'institution-staff',
      staffId,
      institutionId,
      email,
      fullName,
      tokenVersion,
      iat: now,
      exp,
    };
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', secretKey).update(body).digest('base64url');
    return { token: `${body}.${sig}`, expiresAt: exp * 1000 };
  }

  function parseAndVerifySignature(token) {
    if (typeof token !== 'string' || !token) return null;
    const dot = token.indexOf('.');
    if (dot <= 0) return null;
    const body = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    if (!body || !sig) return null;
    const expected = crypto.createHmac('sha256', secretKey).update(body).digest('base64url');
    if (!timingEqualStr(sig, expected)) return null;
    let payload;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (!payload || payload.role !== 'institution-staff') return null;
    if (
      typeof payload.staffId !== 'string' ||
      typeof payload.institutionId !== 'string' ||
      typeof payload.email !== 'string' ||
      typeof payload.exp !== 'number'
    ) {
      return null;
    }
    if (payload.exp * 1000 <= Date.now()) return null;
    return payload;
  }

  async function verifySessionCookie(cookieHeader) {
    const cookies = parseCookies(cookieHeader);
    const payload = parseAndVerifySignature(cookies[COOKIE_NAME]);
    if (!payload) return null;
    await repository.ensureFreshCache();
    const inst = repository.getCachedInstitution(payload.institutionId);
    if (!inst || inst.status !== 'active') return null;
    const staff = repository.getCachedStaffById(payload.staffId);
    if (!staff || staff.status !== 'active' || staff.institutionId !== inst.id) return null;
    if (Number(staff.tokenVersion) !== Number(payload.tokenVersion || 1)) return null;

    const crossDept =
      staff.canViewAllDepartments !== null && staff.canViewAllDepartments !== undefined
        ? staff.canViewAllDepartments
        : (inst.settings?.staffCrossDepartmentAccess ?? true);

    return {
      role: 'institution-staff',
      staffId: staff.id,
      institutionId: inst.id,
      institutionName: inst.name,
      email: staff.email,
      fullName: staff.fullName,
      designation: staff.designation,
      departmentIds: staff.departmentIds || [],
      primaryDepartmentId: staff.primaryDepartmentId || null,
      canViewAllDepartments: Boolean(crossDept),
      maxGridChairs: Math.min(staff.maxGridChairs || 20, inst.settings?.maxStaffGridChairs ?? 20),
      exp: payload.exp,
    };
  }

  const useSecureCookie = Boolean(config.isProd && String(config.appUrl || '').startsWith('https://'));

  function buildSetCookieHeader(token) {
    const parts = [
      `${COOKIE_NAME}=${encodeURIComponent(token)}`,
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      `Max-Age=${SESSION_TTL_SECONDS}`,
    ];
    if (useSecureCookie) parts.push('Secure');
    return parts.join('; ');
  }

  function buildClearCookieHeader() {
    const parts = [
      `${COOKIE_NAME}=`,
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      'Max-Age=0',
    ];
    if (useSecureCookie) parts.push('Secure');
    return parts.join('; ');
  }

  return {
    COOKIE_NAME,
    authenticate,
    signSession,
    verifySessionCookie,
    buildSetCookieHeader,
    buildClearCookieHeader,
  };
}

module.exports = { createStaffAuth, COOKIE_NAME };
