'use strict';
const crypto = require('crypto');
const { hashPassword, verifyPassword } = require('./db/migrate');

const COOKIE_NAME = 'td_superadmin_session';
const SESSION_TTL_SECONDS = 4 * 3600;
const DEV_FALLBACK_EMAIL = 'superadmin@teledentistry.local';
const DEV_FALLBACK_PASSWORD = 'SuperAdmin2026!';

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
 * Env-only Superadmin authentication & HMAC-SHA256 HttpOnly cookie service.
 * Fails closed in production if SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD* are missing.
 */
function createSuperadminAuth({ config, logger }) {
  const log = logger ? logger.child({ component: 'superadmin-auth' }) : null;
  const secretKey = crypto.createHash('sha256').update(String(config.superadminSessionSecret || config.roomTokenSecret)).digest();

  let configuredEmail = config.superadmin?.email || null;
  let configuredHash = config.superadmin?.passwordHash || null;
  if (!configuredHash && config.superadmin?.password) {
    configuredHash = hashPassword(config.superadmin.password);
  }

  if (!config.isProd && (!configuredEmail || !configuredHash)) {
    configuredEmail = DEV_FALLBACK_EMAIL;
    configuredHash = hashPassword(DEV_FALLBACK_PASSWORD);
    log &&
      log.warn(
        { email: DEV_FALLBACK_EMAIL },
        'Using dev-only fallback credentials for /superadmin. Set SUPERADMIN_EMAIL + SUPERADMIN_PASSWORD_HASH in production.'
      );
  }

  function authenticate({ email, password }) {
    if (!configuredEmail || !configuredHash) return null;
    const normEmail = String(email || '').trim().toLowerCase();
    const emailOk = timingEqualStr(normEmail, configuredEmail);
    const passOk = verifyPassword(password, configuredHash);
    if (!emailOk || !passOk) return null;
    return { role: 'superadmin', email: configuredEmail };
  }

  function signSession({ email }) {
    const now = Math.floor(Date.now() / 1000);
    const exp = now + SESSION_TTL_SECONDS;
    const payload = { role: 'superadmin', email, iat: now, exp };
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', secretKey).update(body).digest('base64url');
    return { token: `${body}.${sig}`, expiresAt: exp * 1000 };
  }

  function verifyToken(token) {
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
    if (!payload || payload.role !== 'superadmin' || typeof payload.email !== 'string' || typeof payload.exp !== 'number') {
      return null;
    }
    if (payload.exp * 1000 <= Date.now()) return null;
    if (!configuredEmail || !timingEqualStr(payload.email, configuredEmail)) return null;
    return { role: 'superadmin', email: payload.email, exp: payload.exp };
  }

  function verifySessionCookie(cookieHeader) {
    const cookies = parseCookies(cookieHeader);
    return verifyToken(cookies[COOKIE_NAME]);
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

  function verifySameOrigin(req) {
    const origin = req.headers.origin;
    if (origin) return config.isOriginAllowed(origin);
    const referer = req.headers.referer;
    if (referer) {
      try {
        return config.isOriginAllowed(new URL(referer).origin);
      } catch {
        return false;
      }
    }
    // Non-browser API clients without Origin/Referer (e.g. unit tests) are allowed when no browser origin is present
    return true;
  }

  return {
    COOKIE_NAME,
    authenticate,
    signSession,
    verifyToken,
    verifySessionCookie,
    buildSetCookieHeader,
    buildClearCookieHeader,
    verifySameOrigin,
  };
}

module.exports = { createSuperadminAuth, COOKIE_NAME, DEV_FALLBACK_EMAIL, DEV_FALLBACK_PASSWORD };
