'use strict';

const PRE_EXEC_RETRY_CODES = new Set(['57P01', '57P03', '08001', '08006']);
const NETWORK_RETRY_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND']);

function isLocalHostname(urlStr) {
  try {
    const u = new URL(urlStr);
    return /^(localhost|127\.0\.0\.1|::1)$/i.test(u.hostname);
  } catch {
    return false;
  }
}

function buildSslOption(urlStr) {
  if (!urlStr || isLocalHostname(urlStr)) return undefined;
  return { rejectUnauthorized: true };
}

function shouldRetry(err, idempotent) {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  if (PRE_EXEC_RETRY_CODES.has(code)) return true;
  if (idempotent && NETWORK_RETRY_CODES.has(code)) return true;
  const msg = String(err.message || '');
  if (idempotent && /Connection terminated unexpectedly|timeout/i.test(msg)) return true;
  return false;
}

/**
 * Neon Serverless PostgreSQL pool & resilience wrapper.
 * - max: 5, idleTimeoutMillis: 20s, connectionTimeoutMillis: 12s, statement_timeout: 8s, allowExitOnIdle: true
 * - healthStatus() never fires SELECT 1 so Neon compute suspends cleanly when idle.
 */
function createDbClient({ config, logger, Pool } = {}) {
  const log = logger ? logger.child({ component: 'db' }) : null;
  const enabled = Boolean(config.databaseUrl) && (config.env !== 'test' || process.env.TEST_USE_NEON === '1');
  let pool = null;
  let lastErrorAt = 0;

  if (enabled) {
    const PoolCtor = Pool || require('pg').Pool;
    pool = new PoolCtor({
      connectionString: config.databaseUrl,
      max: 5,
      idleTimeoutMillis: 20_000,
      connectionTimeoutMillis: 12_000,
      statement_timeout: 8_000,
      allowExitOnIdle: true,
      ssl: buildSslOption(config.databaseUrl),
    });
    pool.on('error', (err) => {
      lastErrorAt = Date.now();
      log && log.warn({ err: err.message, code: err.code }, 'pg pool idle client error (Neon suspend/reset handled)');
    });
  }

  async function queryWithRetry(sql, params = [], { idempotent = true } = {}) {
    if (!pool) throw new Error('Database pool is not enabled');
    try {
      return await pool.query(sql, params);
    } catch (err) {
      if (!shouldRetry(err, idempotent)) {
        lastErrorAt = Date.now();
        throw err;
      }
      log && log.warn({ code: err.code, msg: err.message, idempotent }, 'retrying transient Neon query after 300ms');
      await new Promise((r) => setTimeout(r, 300));
      try {
        return await pool.query(sql, params);
      } catch (err2) {
        lastErrorAt = Date.now();
        throw err2;
      }
    }
  }

  function createDirectClient() {
    const url = config.directDatabaseUrl || config.databaseUrl;
    if (!url) return null;
    const { Client } = require('pg');
    return new Client({
      connectionString: url,
      connectionTimeoutMillis: 15_000,
      statement_timeout: 30_000,
      ssl: buildSslOption(url),
    });
  }

  function healthStatus() {
    if (!pool) return 'disabled';
    if (lastErrorAt && Date.now() - lastErrorAt < 60_000) return 'degraded';
    return 'ok';
  }

  async function close() {
    if (pool) {
      await pool.end().catch(() => {});
      pool = null;
    }
  }

  return {
    isEnabled: () => Boolean(pool),
    getPool: () => pool,
    queryWithRetry,
    createDirectClient,
    healthStatus,
    close,
  };
}

module.exports = { createDbClient, shouldRetry };
