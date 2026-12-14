'use strict';
const crypto = require('crypto');
const {
  DEFAULT_DEPARTMENTS,
  DEFAULT_INSTITUTION_SETTINGS,
  DEFAULT_PLATFORM_CONFIG,
  hashPassword,
} = require('./migrate');

const CACHE_TTL_MS = 60_000;

function mergeSettings(raw, platformCfg) {
  const base = {
    maxActiveRooms: platformCfg?.maxActiveRooms ?? DEFAULT_INSTITUTION_SETTINGS.maxActiveRooms,
    maxConcurrentObservers: platformCfg?.maxConcurrentObservers ?? DEFAULT_INSTITUTION_SETTINGS.maxConcurrentObservers,
    cctvPreviewEnabled: DEFAULT_INSTITUTION_SETTINGS.cctvPreviewEnabled,
    cctvPreviewIntervalSec: platformCfg?.cctvPreviewIntervalSec ?? DEFAULT_INSTITUTION_SETTINGS.cctvPreviewIntervalSec,
    observerAudioAllowed: platformCfg?.defaultObserverAudioAllowed ?? DEFAULT_INSTITUTION_SETTINGS.observerAudioAllowed,
    features: {
      ...(platformCfg?.defaultFeatures || DEFAULT_INSTITUTION_SETTINGS.features),
    },
  };
  if (!raw || typeof raw !== 'object') return base;
  return {
    ...base,
    ...raw,
    features: {
      ...base.features,
      ...(raw.features && typeof raw.features === 'object' ? raw.features : {}),
    },
  };
}

function mapInstitutionRow(row, platformCfg) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    shortName: row.short_name,
    status: row.status,
    departments: Array.isArray(row.departments) ? row.departments : [],
    settings: mergeSettings(row.settings, platformCfg),
    createdAt: row.created_at ? new Date(row.created_at).getTime() : Date.now(),
    updatedAt: row.updated_at ? new Date(row.updated_at).getTime() : Date.now(),
  };
}

function mapAdminRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    institutionId: row.institution_id,
    fullName: row.full_name,
    email: row.email,
    roleLabel: row.role_label,
    status: row.status,
    tokenVersion: Number(row.token_version || 1),
    lastLoginAt: row.last_login_at ? new Date(row.last_login_at).getTime() : null,
    createdAt: row.created_at ? new Date(row.created_at).getTime() : Date.now(),
    updatedAt: row.updated_at ? new Date(row.updated_at).getTime() : Date.now(),
  };
}

/**
 * Unified Neon + In-Memory repository with 60s TTL read-through cache and immediate invalidation.
 * Synchronous getters serve live Socket.io & 4.5s preview hot paths with zero DB queries.
 */
function createRepository({ dbClient, config } = {}) {
  const useDb = Boolean(dbClient && dbClient.isEnabled());

  // In-memory cache (for Neon mode) AND authoritative store (for memory mode)
  let cacheLoadedAt = 0;
  let warmPromise = null;
  let cachedPlatformConfig = { ...DEFAULT_PLATFORM_CONFIG, defaultFeatures: { ...DEFAULT_PLATFORM_CONFIG.defaultFeatures } };
  const cachedInstitutions = new Map(); // id -> Institution
  const cachedAdminsById = new Map(); // adminId -> Admin (without passwordHash)
  const memPasswordHashes = new Map(); // adminId -> passwordHash (memory mode only)
  const memAuditLogs = [];
  const memSessionLogs = [];
  let memAuditSeq = 1;
  let memSessionSeq = 1;

  function seedMemoryStore() {
    cachedInstitutions.clear();
    cachedAdminsById.clear();
    memPasswordHashes.clear();
    cachedPlatformConfig = { ...DEFAULT_PLATFORM_CONFIG, defaultFeatures: { ...DEFAULT_PLATFORM_CONFIG.defaultFeatures } };

    const now = Date.now();
    cachedInstitutions.set('vinayaka-missions', {
      id: 'vinayaka-missions',
      name: 'Vinayaka Missions',
      shortName: 'Vinayaka Missions',
      status: 'active',
      departments: [...DEFAULT_DEPARTMENTS],
      settings: mergeSettings({}, cachedPlatformConfig),
      createdAt: now,
      updatedAt: now,
    });

    const envAdmins = (config?.institutionAdmins || []).filter((a) => a.institutionId === 'vinayaka-missions');
    for (const a of envAdmins) {
      const pHash = a.passwordHash || (a.password ? hashPassword(a.password) : null);
      if (!pHash) continue;
      const id = crypto.randomUUID();
      cachedAdminsById.set(id, {
        id,
        institutionId: 'vinayaka-missions',
        fullName: 'Vinayaka Admin',
        email: a.email.toLowerCase(),
        roleLabel: 'Admin',
        status: 'active',
        tokenVersion: 1,
        lastLoginAt: null,
        createdAt: now,
        updatedAt: now,
      });
      memPasswordHashes.set(id, pHash);
    }
    if (envAdmins.length === 0 && !config?.isProd) {
      const id = crypto.randomUUID();
      cachedAdminsById.set(id, {
        id,
        institutionId: 'vinayaka-missions',
        fullName: 'Vinayaka Admin',
        email: 'admin@vinayakamissions.edu',
        roleLabel: 'Admin',
        status: 'active',
        tokenVersion: 1,
        lastLoginAt: null,
        createdAt: now,
        updatedAt: now,
      });
      memPasswordHashes.set(id, hashPassword('VinayakaAdmin2026!'));
    }
    cacheLoadedAt = Date.now();
  }

  if (!useDb) {
    seedMemoryStore();
  }

  async function warmCache() {
    if (!useDb) {
      cacheLoadedAt = Date.now();
      return;
    }
    if (warmPromise) return warmPromise;
    warmPromise = (async () => {
      try {
        const [cfgRes, instRes, adminRes] = await Promise.all([
          dbClient.queryWithRetry('SELECT key, value FROM platform_config', [], { idempotent: true }),
          dbClient.queryWithRetry(
            'SELECT id, name, short_name, status, departments, settings, created_at, updated_at FROM institutions ORDER BY created_at ASC',
            [],
            { idempotent: true }
          ),
          dbClient.queryWithRetry(
            'SELECT id, institution_id, full_name, email, role_label, status, token_version, last_login_at, created_at, updated_at FROM institution_admins ORDER BY created_at ASC',
            [],
            { idempotent: true }
          ),
        ]);

        const nextCfg = { ...DEFAULT_PLATFORM_CONFIG, defaultFeatures: { ...DEFAULT_PLATFORM_CONFIG.defaultFeatures } };
        for (const r of cfgRes.rows) {
          if (r.key in nextCfg) nextCfg[r.key] = r.value;
        }
        cachedPlatformConfig = nextCfg;

        cachedInstitutions.clear();
        for (const r of instRes.rows) {
          const inst = mapInstitutionRow(r, nextCfg);
          cachedInstitutions.set(inst.id, inst);
        }

        cachedAdminsById.clear();
        for (const r of adminRes.rows) {
          const admin = mapAdminRow(r);
          cachedAdminsById.set(admin.id, admin);
        }

        cacheLoadedAt = Date.now();
      } finally {
        warmPromise = null;
      }
    })();
    return warmPromise;
  }

  async function ensureFreshCache() {
    if (!useDb) return;
    if (cacheLoadedAt === 0 || Date.now() - cacheLoadedAt > CACHE_TTL_MS) {
      await warmCache();
    }
  }

  function invalidateCache() {
    if (!useDb) return;
    cacheLoadedAt = 0;
  }

  // ---- Synchronous Zero-DB Hot-Path Getters ----
  function getCachedInstitution(id) {
    if (!id) return null;
    return cachedInstitutions.get(String(id).trim().toLowerCase()) || null;
  }

  function getCachedAdminById(adminId) {
    if (!adminId) return null;
    return cachedAdminsById.get(adminId) || null;
  }

  function getCachedPlatformConfig() {
    return cachedPlatformConfig;
  }

  // ---- Institutions ----
  async function listInstitutions() {
    await ensureFreshCache();
    return Array.from(cachedInstitutions.values());
  }

  async function listPublicActiveInstitutions() {
    await ensureFreshCache();
    return Array.from(cachedInstitutions.values())
      .filter((inst) => inst.status === 'active')
      .map((inst) => ({
        id: inst.id,
        name: inst.name,
        shortName: inst.shortName,
        departments: inst.departments,
        features: inst.settings.features,
      }));
  }

  async function getInstitution(id) {
    await ensureFreshCache();
    return getCachedInstitution(id);
  }

  async function createInstitution({ id, name, shortName, departments = DEFAULT_DEPARTMENTS, settings = {} }) {
    const slug = String(id).trim().toLowerCase();
    const mergedSettings = mergeSettings(settings, cachedPlatformConfig);
    if (!useDb) {
      if (cachedInstitutions.has(slug)) {
        const err = new Error('Institution already exists');
        err.code = '23505';
        throw err;
      }
      const now = Date.now();
      const inst = {
        id: slug,
        name: name.trim(),
        shortName: (shortName || name).trim(),
        status: 'active',
        departments: [...departments],
        settings: mergedSettings,
        createdAt: now,
        updatedAt: now,
      };
      cachedInstitutions.set(slug, inst);
      return inst;
    }

    const res = await dbClient.queryWithRetry(
      `INSERT INTO institutions (id, name, short_name, status, departments, settings)
       VALUES ($1, $2, $3, 'active', $4::jsonb, $5::jsonb)
       RETURNING id, name, short_name, status, departments, settings, created_at, updated_at`,
      [slug, name.trim(), (shortName || name).trim(), JSON.stringify(departments), JSON.stringify(mergedSettings)],
      { idempotent: false }
    );
    invalidateCache();
    await warmCache();
    return mapInstitutionRow(res.rows[0], cachedPlatformConfig);
  }

  async function updateInstitution(id, patch) {
    const slug = String(id).trim().toLowerCase();
    await ensureFreshCache();
    const current = cachedInstitutions.get(slug);
    if (!current) return null;

    const nextName = patch.name !== undefined ? patch.name.trim() : current.name;
    const nextShort = patch.shortName !== undefined ? patch.shortName.trim() : current.shortName;
    const nextStatus = patch.status !== undefined ? patch.status : current.status;
    const nextDepts = patch.departments !== undefined ? patch.departments : current.departments;
    const nextSettings =
      patch.settings !== undefined
        ? mergeSettings({ ...current.settings, ...patch.settings, features: { ...current.settings.features, ...(patch.settings.features || {}) } }, cachedPlatformConfig)
        : current.settings;

    if (!useDb) {
      const updated = {
        ...current,
        name: nextName,
        shortName: nextShort,
        status: nextStatus,
        departments: nextDepts,
        settings: nextSettings,
        updatedAt: Date.now(),
      };
      cachedInstitutions.set(slug, updated);
      return updated;
    }

    const res = await dbClient.queryWithRetry(
      `UPDATE institutions
       SET name = $2, short_name = $3, status = $4, departments = $5::jsonb, settings = $6::jsonb, updated_at = now()
       WHERE id = $1
       RETURNING id, name, short_name, status, departments, settings, created_at, updated_at`,
      [slug, nextName, nextShort, nextStatus, JSON.stringify(nextDepts), JSON.stringify(nextSettings)],
      { idempotent: true }
    );
    invalidateCache();
    await warmCache();
    return res.rows[0] ? mapInstitutionRow(res.rows[0], cachedPlatformConfig) : null;
  }

  async function deleteInstitution(id) {
    const slug = String(id).trim().toLowerCase();
    if (!useDb) {
      const existed = cachedInstitutions.delete(slug);
      for (const [aid, a] of cachedAdminsById.entries()) {
        if (a.institutionId === slug) {
          cachedAdminsById.delete(aid);
          memPasswordHashes.delete(aid);
        }
      }
      return existed;
    }
    const res = await dbClient.queryWithRetry('DELETE FROM institutions WHERE id = $1 RETURNING id', [slug], { idempotent: true });
    invalidateCache();
    await warmCache();
    return res.rowCount > 0;
  }

  // ---- Admins (explicit column lists: NEVER expose password_hash in list queries) ----
  async function listAdminsByInstitution(institutionId) {
    const slug = String(institutionId).trim().toLowerCase();
    await ensureFreshCache();
    return Array.from(cachedAdminsById.values()).filter((a) => a.institutionId === slug);
  }

  async function getAdminById(adminId) {
    await ensureFreshCache();
    return cachedAdminsById.get(adminId) || null;
  }

  async function findAdminForLogin(institutionId, email) {
    const slug = String(institutionId).trim().toLowerCase();
    const normEmail = String(email || '').trim().toLowerCase();
    if (!useDb) {
      for (const a of cachedAdminsById.values()) {
        if (a.institutionId === slug && a.email === normEmail) {
          return { ...a, passwordHash: memPasswordHashes.get(a.id) || '' };
        }
      }
      return null;
    }
    const res = await dbClient.queryWithRetry(
      `SELECT id, institution_id, full_name, email, role_label, password_hash, status, token_version, last_login_at, created_at, updated_at
       FROM institution_admins
       WHERE institution_id = $1 AND lower(email) = lower($2)
       LIMIT 1`,
      [slug, normEmail],
      { idempotent: true }
    );
    if (!res.rows[0]) return null;
    return { ...mapAdminRow(res.rows[0]), passwordHash: res.rows[0].password_hash };
  }

  async function recordAdminLogin(adminId) {
    if (!useDb) {
      const a = cachedAdminsById.get(adminId);
      if (a) a.lastLoginAt = Date.now();
      return;
    }
    await dbClient.queryWithRetry('UPDATE institution_admins SET last_login_at = now() WHERE id = $1', [adminId], { idempotent: true }).catch(() => {});
    const a = cachedAdminsById.get(adminId);
    if (a) a.lastLoginAt = Date.now();
  }

  async function createAdmin({ institutionId, fullName, email, roleLabel = 'Admin', password }) {
    const slug = String(institutionId).trim().toLowerCase();
    const normEmail = String(email).trim().toLowerCase();
    const pHash = hashPassword(password);
    if (!useDb) {
      for (const a of cachedAdminsById.values()) {
        if (a.institutionId === slug && a.email === normEmail) {
          const err = new Error('Admin email already exists for this institution');
          err.code = '23505';
          throw err;
        }
      }
      const now = Date.now();
      const admin = {
        id: crypto.randomUUID(),
        institutionId: slug,
        fullName: fullName.trim(),
        email: normEmail,
        roleLabel: roleLabel.trim(),
        status: 'active',
        tokenVersion: 1,
        lastLoginAt: null,
        createdAt: now,
        updatedAt: now,
      };
      cachedAdminsById.set(admin.id, admin);
      memPasswordHashes.set(admin.id, pHash);
      return admin;
    }

    const res = await dbClient.queryWithRetry(
      `INSERT INTO institution_admins (institution_id, full_name, email, role_label, password_hash, status)
       VALUES ($1, $2, $3, $4, $5, 'active')
       RETURNING id, institution_id, full_name, email, role_label, status, token_version, last_login_at, created_at, updated_at`,
      [slug, fullName.trim(), normEmail, roleLabel.trim(), pHash],
      { idempotent: false }
    );
    invalidateCache();
    await warmCache();
    return mapAdminRow(res.rows[0]);
  }

  async function updateAdmin(adminId, patch) {
    await ensureFreshCache();
    const current = cachedAdminsById.get(adminId);
    if (!current) return null;

    const bumpToken = Boolean(patch.forceSignOut || patch.password || (patch.status && patch.status === 'disabled'));
    const nextTokenVersion = bumpToken ? current.tokenVersion + 1 : current.tokenVersion;
    const nextName = patch.fullName !== undefined ? patch.fullName.trim() : current.fullName;
    const nextRole = patch.roleLabel !== undefined ? patch.roleLabel.trim() : current.roleLabel;
    const nextStatus = patch.status !== undefined ? patch.status : current.status;
    const nextHash = patch.password ? hashPassword(patch.password) : null;

    if (!useDb) {
      const updated = {
        ...current,
        fullName: nextName,
        roleLabel: nextRole,
        status: nextStatus,
        tokenVersion: nextTokenVersion,
        updatedAt: Date.now(),
      };
      cachedAdminsById.set(adminId, updated);
      if (nextHash) memPasswordHashes.set(adminId, nextHash);
      return updated;
    }

    const res = nextHash
      ? await dbClient.queryWithRetry(
          `UPDATE institution_admins
           SET full_name = $2, role_label = $3, status = $4, token_version = token_version + 1, password_hash = $5, updated_at = now()
           WHERE id = $1
           RETURNING id, institution_id, full_name, email, role_label, status, token_version, last_login_at, created_at, updated_at`,
          [adminId, nextName, nextRole, nextStatus, nextHash],
          { idempotent: true }
        )
      : await dbClient.queryWithRetry(
          `UPDATE institution_admins
           SET full_name = $2, role_label = $3, status = $4, token_version = ${bumpToken ? 'token_version + 1' : 'token_version'}, updated_at = now()
           WHERE id = $1
           RETURNING id, institution_id, full_name, email, role_label, status, token_version, last_login_at, created_at, updated_at`,
          [adminId, nextName, nextRole, nextStatus],
          { idempotent: true }
        );
    invalidateCache();
    await warmCache();
    return res.rows[0] ? mapAdminRow(res.rows[0]) : null;
  }

  async function deleteAdmin(adminId) {
    if (!useDb) {
      memPasswordHashes.delete(adminId);
      return cachedAdminsById.delete(adminId);
    }
    const res = await dbClient.queryWithRetry('DELETE FROM institution_admins WHERE id = $1 RETURNING id', [adminId], { idempotent: true });
    invalidateCache();
    await warmCache();
    return res.rowCount > 0;
  }

  // ---- Platform Config ----
  async function getPlatformConfig() {
    await ensureFreshCache();
    return cachedPlatformConfig;
  }

  async function updatePlatformConfig(patch, updatedBy) {
    await ensureFreshCache();
    const next = {
      ...cachedPlatformConfig,
      ...patch,
      defaultFeatures: {
        ...cachedPlatformConfig.defaultFeatures,
        ...(patch.defaultFeatures || {}),
      },
    };
    if (!useDb) {
      cachedPlatformConfig = next;
      // Re-apply defaults to institutions that inherit defaults if needed
      return next;
    }
    for (const [k, v] of Object.entries(next)) {
      await dbClient.queryWithRetry(
        `INSERT INTO platform_config (key, value, updated_by, updated_at)
         VALUES ($1, $2::jsonb, $3, now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [k, JSON.stringify(v), updatedBy || 'superadmin'],
        { idempotent: true }
      );
    }
    invalidateCache();
    await warmCache();
    return cachedPlatformConfig;
  }

  // ---- Audit & Session Logs ----
  async function recordSuperadminAudit({ actorEmail, action, targetType, targetId = null, metadata = {}, ipHash = null }) {
    if (!useDb) {
      memAuditLogs.unshift({
        id: memAuditSeq++,
        actorEmail,
        action,
        targetType,
        targetId,
        metadata,
        ipHash,
        createdAt: Date.now(),
      });
      if (memAuditLogs.length > 500) memAuditLogs.pop();
      return;
    }
    await dbClient.queryWithRetry(
      `INSERT INTO superadmin_audit_logs (actor_email, action, target_type, target_id, metadata, ip_hash)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [actorEmail, action, targetType, targetId, JSON.stringify(metadata), ipHash],
      { idempotent: false }
    );
  }

  async function listSuperadminAuditLogs({ action, targetType, limit = 50, offset = 0 } = {}) {
    if (!useDb) {
      const filtered = memAuditLogs.filter((l) => (!action || l.action === action) && (!targetType || l.targetType === targetType));
      return { total: filtered.length, logs: filtered.slice(offset, offset + limit) };
    }
    const where = [];
    const args = [];
    if (action) {
      args.push(action);
      where.push(`action = $${args.length}`);
    }
    if (targetType) {
      args.push(targetType);
      where.push(`target_type = $${args.length}`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const countRes = await dbClient.queryWithRetry(`SELECT COUNT(*)::int AS total FROM superadmin_audit_logs ${clause}`, args, { idempotent: true });
    args.push(limit, offset);
    const rowsRes = await dbClient.queryWithRetry(
      `SELECT id, actor_email, action, target_type, target_id, metadata, ip_hash, created_at
       FROM superadmin_audit_logs ${clause}
       ORDER BY created_at DESC, id DESC
       LIMIT $${args.length - 1} OFFSET $${args.length}`,
      args,
      { idempotent: true }
    );
    return {
      total: countRes.rows[0].total,
      logs: rowsRes.rows.map((r) => ({
        id: Number(r.id),
        actorEmail: r.actor_email,
        action: r.action,
        targetType: r.target_type,
        targetId: r.target_id,
        metadata: r.metadata || {},
        ipHash: r.ip_hash,
        createdAt: new Date(r.created_at).getTime(),
      })),
    };
  }

  async function recordInstitutionSessionLog(entry) {
    if (!useDb) {
      memSessionLogs.unshift({ id: memSessionSeq++, ...entry, endedAt: entry.endedAt || Date.now() });
      if (memSessionLogs.length > 200) memSessionLogs.pop();
      return;
    }
    await dbClient.queryWithRetry(
      `INSERT INTO institution_session_logs
       (room_id, institution_id, department_label, started_at, ended_at, duration_sec, specialist_joined, snapshot_count, worst_network_stage, shed_count)
       VALUES ($1, $2, $3, to_timestamp($4 / 1000.0), to_timestamp($5 / 1000.0), $6, $7, $8, $9, $10)`,
      [
        entry.roomId,
        entry.institutionId,
        entry.departmentLabel || null,
        entry.startedAt || Date.now(),
        entry.endedAt || Date.now(),
        Math.max(0, Math.round(entry.durationSec || 0)),
        Boolean(entry.specialistJoined),
        Math.max(0, Number(entry.snapshotCount || 0)),
        entry.worstNetworkStage || 'optimal',
        Math.max(0, Number(entry.shedCount || 0)),
      ],
      { idempotent: false }
    );
  }

  async function listRecentSessionLogs(limit = 10) {
    if (!useDb) {
      return memSessionLogs.slice(0, limit);
    }
    const res = await dbClient.queryWithRetry(
      `SELECT id, room_id, institution_id, department_label, started_at, ended_at, duration_sec, specialist_joined, snapshot_count, worst_network_stage, shed_count
       FROM institution_session_logs
       ORDER BY ended_at DESC
       LIMIT $1`,
      [limit],
      { idempotent: true }
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      roomId: r.room_id,
      institutionId: r.institution_id,
      departmentLabel: r.department_label,
      startedAt: r.started_at ? new Date(r.started_at).getTime() : null,
      endedAt: r.ended_at ? new Date(r.ended_at).getTime() : Date.now(),
      durationSec: r.duration_sec,
      specialistJoined: r.specialist_joined,
      snapshotCount: r.snapshot_count,
      worstNetworkStage: r.worst_network_stage,
      shedCount: r.shed_count,
    }));
  }

  async function countSessionsLast7Days() {
    if (!useDb) {
      const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
      return memSessionLogs.filter((s) => (s.endedAt || 0) >= cutoff).length;
    }
    const res = await dbClient.queryWithRetry(
      `SELECT COUNT(*)::int AS cnt FROM institution_session_logs WHERE ended_at >= now() - interval '7 days'`,
      [],
      { idempotent: true }
    );
    return res.rows[0].cnt;
  }

  return {
    isDbBacked: () => useDb,
    warmCache,
    ensureFreshCache,
    invalidateCache,
    getCachedInstitution,
    getCachedAdminById,
    getCachedPlatformConfig,
    listInstitutions,
    listPublicActiveInstitutions,
    getInstitution,
    createInstitution,
    updateInstitution,
    deleteInstitution,
    listAdminsByInstitution,
    getAdminById,
    findAdminForLogin,
    recordAdminLogin,
    createAdmin,
    updateAdmin,
    deleteAdmin,
    getPlatformConfig,
    updatePlatformConfig,
    recordSuperadminAudit,
    listSuperadminAuditLogs,
    recordInstitutionSessionLog,
    listRecentSessionLogs,
    countSessionsLast7Days,
  };
}

module.exports = { createRepository, DEFAULT_DEPARTMENTS, DEFAULT_PLATFORM_CONFIG, DEFAULT_INSTITUTION_SETTINGS };
