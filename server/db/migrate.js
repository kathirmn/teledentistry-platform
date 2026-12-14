'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');
const DEFAULT_DEPARTMENTS = ['Endodontics', 'Prosthodontics', 'Periodontics', 'Orthodontics', 'Oral Surgery'];

const DEFAULT_PLATFORM_CONFIG = Object.freeze({
  cctvPreviewIntervalSec: 4.5,
  maxConcurrentObservers: 2,
  maxActiveRooms: 25,
  defaultObserverAudioAllowed: true,
  allowNormalMode: true,
  maintenanceNotice: '',
  defaultFeatures: {
    mobileCompanion: true,
    localRecording: true,
    freezeStudio: true,
  },
});

const DEFAULT_INSTITUTION_SETTINGS = Object.freeze({
  maxActiveRooms: 25,
  maxConcurrentObservers: 2,
  cctvPreviewEnabled: true,
  cctvPreviewIntervalSec: 4.5,
  observerAudioAllowed: true,
  features: {
    mobileCompanion: true,
    localRecording: true,
    freezeStudio: true,
  },
});

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt:${salt.toString('hex')}:${key.toString('hex')}`;
}

function verifyPassword(password, storedHash) {
  if (typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  if (salt.length < 8 || (expected.length !== 32 && expected.length !== 64)) return false;
  const derived = crypto.scryptSync(String(password), salt, expected.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Run versioned SQL migrations in server/db/migrations/ using DIRECT_DATABASE_URL / DATABASE_URL_UNPOOLED
 * (falls back to pooled DATABASE_URL) and perform idempotent initial seed.
 */
async function runMigrations({ dbClient, config, logger } = {}) {
  const log = logger ? logger.child({ component: 'db-migrate' }) : null;
  if (!dbClient || !dbClient.isEnabled()) return { applied: [], seeded: false };

  const client = dbClient.createDirectClient();
  if (!client) return { applied: [], seeded: false };

  const applied = [];
  let seeded = false;

  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock(727275)');
    await client.query(
      'CREATE TABLE IF NOT EXISTS platform_schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())'
    );

    const files = fs.existsSync(MIGRATIONS_DIR)
      ? fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
      : [];
    const existing = new Set(
      (await client.query('SELECT version FROM platform_schema_migrations')).rows.map((r) => r.version)
    );

    for (const file of files) {
      if (existing.has(file)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO platform_schema_migrations(version) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
        await client.query('COMMIT');
        applied.push(file);
        log && log.info({ migration: file }, 'platform migration applied');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      }
    }

    // Idempotent seed for platform_config
    for (const [key, val] of Object.entries(DEFAULT_PLATFORM_CONFIG)) {
      await client.query(
        'INSERT INTO platform_config (key, value, updated_by) VALUES ($1, $2::jsonb, $3) ON CONFLICT (key) DO NOTHING',
        [key, JSON.stringify(val), 'system-seed']
      );
    }

    // Idempotent initial seed for institutions + vinayaka-missions admin
    const instCountRes = await client.query('SELECT COUNT(*)::int AS cnt FROM institutions');
    if (instCountRes.rows[0].cnt === 0) {
      await client.query(
        `INSERT INTO institutions (id, name, short_name, status, departments, settings)
         VALUES ($1, $2, $3, 'active', $4::jsonb, $5::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [
          'vinayaka-missions',
          'Vinayaka Missions',
          'Vinayaka Missions',
          JSON.stringify(DEFAULT_DEPARTMENTS),
          JSON.stringify(DEFAULT_INSTITUTION_SETTINGS),
        ]
      );

      const envAdmins = (config.institutionAdmins || []).filter((a) => a.institutionId === 'vinayaka-missions');
      for (const a of envAdmins) {
        const pHash = a.passwordHash || (a.password ? hashPassword(a.password) : null);
        if (!pHash) continue;
        await client.query(
          `INSERT INTO institution_admins (institution_id, full_name, email, role_label, password_hash, status)
           VALUES ($1, $2, $3, 'Admin', $4, 'active')
           ON CONFLICT DO NOTHING`,
          ['vinayaka-missions', 'Vinayaka Admin', a.email.toLowerCase(), pHash]
        );
      }
      if (envAdmins.length === 0 && !config.isProd) {
        await client.query(
          `INSERT INTO institution_admins (institution_id, full_name, email, role_label, password_hash, status)
           VALUES ('vinayaka-missions', 'Vinayaka Admin', 'admin@vinayakamissions.edu', 'Admin', $1, 'active')
           ON CONFLICT DO NOTHING`,
          [hashPassword('VinayakaAdmin2026!')]
        );
      }
      seeded = true;
      log && log.info('seeded default institution (vinayaka-missions) into Neon');
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(727275)').catch(() => {});
    await client.end().catch(() => {});
  }

  return { applied, seeded };
}

module.exports = {
  runMigrations,
  hashPassword,
  verifyPassword,
  DEFAULT_DEPARTMENTS,
  DEFAULT_PLATFORM_CONFIG,
  DEFAULT_INSTITUTION_SETTINGS,
};
