'use strict';
const crypto = require('crypto');
const { z } = require('zod');

const empty = (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const str = () => z.preprocess(empty, z.string().trim().optional());
const bool = () =>
  z.preprocess((v) => (empty(v) === undefined ? undefined : String(v).toLowerCase() === 'true'), z.boolean().optional());
const int = (min, max) => z.preprocess(empty, z.coerce.number().int().min(min).max(max).optional());
const url = () => z.preprocess(empty, z.string().url().optional());

const EnvSchema = z.object({
  NODE_ENV: str(),
  PORT: int(0, 65535),
  HTTPS_PORT: int(0, 65535),
  HOST: str(),
  APP_URL: url(),
  NEXT_PUBLIC_APP_URL: url(),
  ALLOWED_ORIGINS: str(),
  ROOM_TOKEN_SECRET: str(),
  AUDIT_IP_SALT: str(),
  ENABLE_LOCAL_HTTPS: bool(),
  TRUST_PROXY: bool(),
  TRUST_PROXY_HOPS: int(1, 10),
  REDIS_URL: str(),
  DATABASE_URL: str(),
  DIRECT_DATABASE_URL: str(),
  DATABASE_URL_UNPOOLED: str(),
  LOG_LEVEL: str(),
  SENTRY_DSN: str(),
  XIRSYS_GATEWAY: url(),
  XIRSYS_IDENT: str(),
  XIRSYS_SECRET: str(),
  XIRSYS_CHANNEL: str(),
  XIRSYS_CREDENTIAL_TTL_SECONDS: int(60, 86400),
  TURN_URLS: str(),
  TURN_USERNAME: str(),
  TURN_CREDENTIAL: str(),
  TURN_SHARED_SECRET: str(),
  TURN_CREDENTIAL_TTL_SECONDS: int(60, 86400),
  METRICS_TOKEN: str(),
  ADMIN_API_KEY: str(),
  ROOM_IDLE_TTL_MINUTES: int(1, 10080),
  LIVEKIT_URL: str(),
  LIVEKIT_API_KEY: str(),
  LIVEKIT_API_SECRET: str(),
  INSTITUTION_SESSION_SECRET: str(),
  INSTITUTION_ADMINS_JSON: str(),
  INSTITUTION_VINAYAKA_ADMIN_EMAIL: str(),
  INSTITUTION_VINAYAKA_ADMIN_PASSWORD: str(),
  INSTITUTION_VINAYAKA_ADMIN_PASSWORD_HASH: str(),
  SUPERADMIN_EMAIL: str(),
  SUPERADMIN_PASSWORD: str(),
  SUPERADMIN_PASSWORD_HASH: str(),
  SUPERADMIN_SESSION_SECRET: str(),
});

const normOrigin = (o) => String(o).trim().replace(/\/+$/, '').toLowerCase();

const PRIVATE_HOST = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[a-z0-9-]+\.local)$/i;

/**
 * Load and validate configuration. Pure: takes an env object, returns {config, warnings}.
 * Throws an Error (message lists every problem) when invalid. Fails fast in production.
 */
function loadConfig(env = process.env, overrides = {}) {
  const parsed = EnvSchema.safeParse({ ...env });
  if (!parsed.success) {
    throw new Error('Invalid environment: ' + parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  const e = { ...parsed.data, ...overrides };
  const warnings = [];
  const problems = [];
  const isProd = e.NODE_ENV === 'production';
  const port = e.PORT ?? 3000;

  let secret = e.ROOM_TOKEN_SECRET;
  if (secret && secret.length < 32) problems.push('ROOM_TOKEN_SECRET must be at least 32 characters');
  if (!secret) {
    if (isProd) problems.push('ROOM_TOKEN_SECRET is required in production (>= 32 chars)');
    else {
      secret = crypto.randomBytes(48).toString('base64url');
      warnings.push('ROOM_TOKEN_SECRET not set: generated an ephemeral secret (all tokens are invalidated on restart). Set it in .env for stable dev sessions.');
    }
  }

  let appUrl = e.APP_URL || e.NEXT_PUBLIC_APP_URL;
  if (!appUrl) {
    if (isProd) problems.push('APP_URL is required in production (public https URL of this app)');
    else appUrl = `http://localhost:${port}`;
  }
  if (appUrl) {
    appUrl = appUrl.replace(/\/+$/, '');
    const u = new URL(appUrl);
    if (isProd && u.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) {
      problems.push('APP_URL must be https:// in production');
    }
  }

  if (e.ADMIN_API_KEY && e.ADMIN_API_KEY.length < 32) problems.push('ADMIN_API_KEY must be at least 32 characters');
  if (e.METRICS_TOKEN && e.METRICS_TOKEN.length < 16) problems.push('METRICS_TOKEN must be at least 16 characters');
  if (e.INSTITUTION_SESSION_SECRET && e.INSTITUTION_SESSION_SECRET.length < 32) {
    problems.push('INSTITUTION_SESSION_SECRET must be at least 32 characters');
  }
  if (e.SUPERADMIN_SESSION_SECRET && e.SUPERADMIN_SESSION_SECRET.length < 32) {
    problems.push('SUPERADMIN_SESSION_SECRET must be at least 32 characters');
  }

  if (problems.length) throw new Error('Configuration error: ' + problems.join('; '));

  const explicitOrigins = (e.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(normOrigin);
  const allowedOrigins = Array.from(new Set([...explicitOrigins, normOrigin(new URL(appUrl).origin)]));
  const allowedSet = new Set(allowedOrigins);
  /** Strict allowlist (never '*'). Dev additionally allows localhost + private LAN IPs. */
  const isOriginAllowed = (origin) => {
    if (!origin || typeof origin !== 'string') return false;
    const o = normOrigin(origin);
    if (allowedSet.has(o)) return true;
    if (!isProd) {
      try {
        const u = new URL(o);
        return (u.protocol === 'http:' || u.protocol === 'https:') && PRIVATE_HOST.test(u.hostname);
      } catch {
        return false;
      }
    }
    return false;
  };

  const xirsysComplete = e.XIRSYS_IDENT && e.XIRSYS_SECRET && e.XIRSYS_CHANNEL;
  if ((e.XIRSYS_IDENT || e.XIRSYS_SECRET || e.XIRSYS_CHANNEL) && !xirsysComplete) {
    warnings.push('Xirsys partially configured (need XIRSYS_IDENT, XIRSYS_SECRET, XIRSYS_CHANNEL); ignoring.');
  }
  const livekitComplete = e.LIVEKIT_URL && e.LIVEKIT_API_KEY && e.LIVEKIT_API_SECRET;
  if ((e.LIVEKIT_URL || e.LIVEKIT_API_KEY || e.LIVEKIT_API_SECRET) && !livekitComplete) {
    warnings.push('LiveKit partially configured (need LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET); SFU disabled.');
  }
  const turnUrls = (e.TURN_URLS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if ((e.TURN_SHARED_SECRET || e.TURN_USERNAME) && !turnUrls.length) warnings.push('TURN credentials set but TURN_URLS is empty; TURN disabled.');
  if (isProd && e.ENABLE_LOCAL_HTTPS) warnings.push('ENABLE_LOCAL_HTTPS is ignored in production (terminate TLS at the proxy).');
  if (isProd && !e.REDIS_URL) warnings.push('REDIS_URL not set: rooms and rate limits are per-process (single instance only).');
  if (isProd && !e.METRICS_TOKEN) warnings.push('METRICS_TOKEN not set: /metrics is disabled (404) in production.');
  if (isProd && !e.DATABASE_URL) warnings.push('DATABASE_URL not set: audit events go to the log stream only.');

  const institutionAdmins = [];
  if (e.INSTITUTION_ADMINS_JSON) {
    try {
      const arr = JSON.parse(e.INSTITUTION_ADMINS_JSON);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (item && typeof item.institutionId === 'string' && typeof item.email === 'string') {
            institutionAdmins.push({
              institutionId: item.institutionId.trim().toLowerCase(),
              email: item.email.trim().toLowerCase(),
              ...(typeof item.password === 'string' && item.password ? { password: item.password } : {}),
              ...(typeof item.passwordHash === 'string' && item.passwordHash ? { passwordHash: item.passwordHash } : {}),
            });
          }
        }
      } else {
        warnings.push('INSTITUTION_ADMINS_JSON must be a JSON array; ignoring.');
      }
    } catch {
      warnings.push('INSTITUTION_ADMINS_JSON is invalid JSON; ignoring.');
    }
  }
  if (e.INSTITUTION_VINAYAKA_ADMIN_EMAIL && (e.INSTITUTION_VINAYAKA_ADMIN_PASSWORD || e.INSTITUTION_VINAYAKA_ADMIN_PASSWORD_HASH)) {
    institutionAdmins.push({
      institutionId: 'vinayaka-missions',
      email: e.INSTITUTION_VINAYAKA_ADMIN_EMAIL.trim().toLowerCase(),
      ...(e.INSTITUTION_VINAYAKA_ADMIN_PASSWORD ? { password: e.INSTITUTION_VINAYAKA_ADMIN_PASSWORD } : {}),
      ...(e.INSTITUTION_VINAYAKA_ADMIN_PASSWORD_HASH ? { passwordHash: e.INSTITUTION_VINAYAKA_ADMIN_PASSWORD_HASH } : {}),
    });
  }

  const config = {
    env: e.NODE_ENV || 'development',
    isProd,
    port,
    httpsPort: e.HTTPS_PORT ?? 3443,
    host: e.HOST || '0.0.0.0',
    appUrl,
    allowedOrigins,
    isOriginAllowed,
    roomTokenSecret: secret,
    auditIpSalt: e.AUDIT_IP_SALT || secret,
    enableLocalHttps: !isProd && e.ENABLE_LOCAL_HTTPS === true,
    trustProxy: e.TRUST_PROXY ?? isProd,
    trustProxyHops: e.TRUST_PROXY_HOPS ?? 1,
    redisUrl: e.REDIS_URL || null,
    databaseUrl: e.DATABASE_URL || null,
    directDatabaseUrl: e.DIRECT_DATABASE_URL || e.DATABASE_URL_UNPOOLED || e.DATABASE_URL || null,
    logLevel: e.LOG_LEVEL || (e.NODE_ENV === 'test' ? 'silent' : 'info'),
    sentryDsn: e.SENTRY_DSN || null,
    xirsys: xirsysComplete
      ? {
          gateway: e.XIRSYS_GATEWAY || 'https://global.xirsys.net',
          ident: e.XIRSYS_IDENT,
          secret: e.XIRSYS_SECRET,
          channel: e.XIRSYS_CHANNEL,
          credentialTtlSeconds: e.XIRSYS_CREDENTIAL_TTL_SECONDS ?? 3600,
        }
      : null,
    turn: {
      urls: turnUrls,
      username: e.TURN_USERNAME || null,
      credential: e.TURN_CREDENTIAL || null,
      sharedSecret: e.TURN_SHARED_SECRET || null,
      ttlSeconds: e.TURN_CREDENTIAL_TTL_SECONDS ?? 3600,
    },
    livekit: livekitComplete ? { url: e.LIVEKIT_URL, apiKey: e.LIVEKIT_API_KEY, apiSecret: e.LIVEKIT_API_SECRET } : null,
    metricsToken: e.METRICS_TOKEN || null,
    adminApiKey: e.ADMIN_API_KEY || null,
    roomIdleTtlMinutes: e.ROOM_IDLE_TTL_MINUTES ?? 30,
    tokenTtlSeconds: { room: 12 * 3600, invite: 24 * 3600, pairing: 5 * 60 },
    institutionSessionSecret: e.INSTITUTION_SESSION_SECRET || secret,
    institutionAdmins,
    superadminSessionSecret: e.SUPERADMIN_SESSION_SECRET || secret,
    superadmin: {
      email: e.SUPERADMIN_EMAIL ? e.SUPERADMIN_EMAIL.toLowerCase() : null,
      password: e.SUPERADMIN_PASSWORD || null,
      passwordHash: e.SUPERADMIN_PASSWORD_HASH || null,
    },
    localIp: null,
  };
  return { config: Object.freeze(config), warnings };
}

module.exports = { loadConfig, normOrigin };
