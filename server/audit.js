'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'db', 'migrations');

/**
 * Metadata-only audit trail. Postgres when DATABASE_URL is set, otherwise a structured pino line.
 * IPs are stored only as sha256(ip + salt). Never pass media, chat text or patient data in `meta`.
 */
function createAudit({ config, logger, Pool, dbClient = null } = {}) {
  let pool = null;
  let ownsPool = false;
  const log = logger.child({ component: 'audit' });
  const hashIp = (ip) => (ip ? crypto.createHash('sha256').update(String(ip) + config.auditIpSalt).digest('hex') : null);

  async function init() {
    if (dbClient && dbClient.isEnabled()) {
      pool = dbClient.getPool();
      ownsPool = false;
      await migrate();
      return;
    }
    if (!config.databaseUrl) return;
    const PoolCtor = Pool || require('pg').Pool;
    pool = new PoolCtor({ connectionString: config.databaseUrl, max: 5, idleTimeoutMillis: 20_000, connectionTimeoutMillis: 12_000, allowExitOnIdle: true });
    ownsPool = true;
    pool.on('error', (err) => log.error({ err: err.message }, 'pg pool error'));
    await migrate();
  }

  async function migrate() {
    const client = await pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock(727274)');
      await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
      const files = fs.existsSync(MIGRATIONS_DIR) ? fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort() : [];
      const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
      for (const f of files) {
        if (done.has(f)) continue;
        const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
        try {
          await client.query('BEGIN');
          await client.query(sql);
          await client.query('INSERT INTO schema_migrations(name) VALUES ($1) ON CONFLICT DO NOTHING', [f]);
          await client.query('COMMIT');
          log.info({ migration: f }, 'migration applied');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        }
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock(727274)').catch(() => {});
      client.release();
    }
  }

  /**
   * @param {{event:string, roomId?:string, actorId?:string, role?:string, ip?:string, meta?:object}} e
   * Fire-and-forget; never throws.
   */
  function record(e) {
    const row = { event: e.event, roomId: e.roomId || null, actorId: e.actorId || null, role: e.role || null, ipHash: hashIp(e.ip), meta: e.meta || {} };
    if (!pool) {
      log.info({ audit: true, ...row }, 'audit');
      return Promise.resolve();
    }
    return write(row).catch((err) => {
      log.error({ err: err.message, ...row }, 'audit write failed (logged instead)');
    });
  }

  async function write(r) {
    await pool.query('INSERT INTO audit_logs (event, room_id, actor_id, role, ip_hash, meta) VALUES ($1,$2,$3,$4,$5,$6)', [
      r.event, r.roomId, r.actorId, r.role, r.ipHash, JSON.stringify(r.meta),
    ]);
    if (r.event === 'session_created' && r.roomId) {
      await pool.query(
        "INSERT INTO consultation_rooms (id, host_id, status) VALUES ($1,$2,'open') ON CONFLICT (id) DO NOTHING",
        [r.roomId, r.actorId]
      );
    } else if (r.event === 'user_joined' && r.roomId && r.actorId) {
      await pool.query(
        "INSERT INTO consultation_rooms (id, status) VALUES ($1,'open') ON CONFLICT (id) DO NOTHING",
        [r.roomId]
      );
      await pool.query('INSERT INTO room_participants (room_id, participant_id, role) VALUES ($1,$2,$3)', [r.roomId, r.actorId, r.role]);
    } else if (r.event === 'session_ended' && r.roomId) {
      await pool.query("UPDATE consultation_rooms SET status='ended', ended_at=now() WHERE id=$1", [r.roomId]);
    } else if (r.event === 'user_left' && r.roomId && r.actorId) {
      await pool.query(
        'UPDATE room_participants SET left_at = now() WHERE id = (SELECT id FROM room_participants WHERE room_id=$1 AND participant_id=$2 AND left_at IS NULL ORDER BY id DESC LIMIT 1)',
        [r.roomId, r.actorId]
      );
    }
  }

  const EXPORT_BATCH = 2000;
  /** Async generator over audit rows (keyset pagination by id, bounded memory). Filters: from/to (Date), roomId. */
  async function* exportRows({ from, to, roomId, limit = 50_000 } = {}) {
    if (!pool) throw new Error('audit database not configured');
    let lastId = 0;
    let sent = 0;
    while (sent < limit) {
      const where = ['id > $1'];
      const args = [lastId];
      if (from) { args.push(from); where.push(`ts >= $${args.length}`); }
      if (to) { args.push(to); where.push(`ts <= $${args.length}`); }
      if (roomId) { args.push(roomId); where.push(`room_id = $${args.length}`); }
      args.push(Math.min(EXPORT_BATCH, limit - sent));
      const { rows } = await pool.query(
        `SELECT id, ts, event, room_id, actor_id, role, ip_hash, meta FROM audit_logs WHERE ${where.join(' AND ')} ORDER BY id LIMIT $${args.length}`,
        args
      );
      if (!rows.length) return;
      for (const row of rows) yield row;
      sent += rows.length;
      lastId = rows[rows.length - 1].id;
      if (rows.length < EXPORT_BATCH) return;
    }
  }

  return {
    init,
    record,
    exportRows,
    hasDb: () => Boolean(pool),
    hashIp,
    async health() {
      if (dbClient) return dbClient.healthStatus();
      if (!pool) return 'disabled';
      return 'ok';
    },
    async close() {
      if (pool && ownsPool) await pool.end().catch(() => {});
      pool = null;
    },
  };
}

module.exports = { createAudit };
