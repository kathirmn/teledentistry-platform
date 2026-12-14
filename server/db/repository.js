'use strict';
const crypto = require('crypto');
const {
  DEFAULT_CHECKPOINTS,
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
    staffCrossDepartmentAccess: DEFAULT_INSTITUTION_SETTINGS.staffCrossDepartmentAccess,
    maxStaffGridChairs: DEFAULT_INSTITUTION_SETTINGS.maxStaffGridChairs,
    hybridGridMode: DEFAULT_INSTITUTION_SETTINGS.hybridGridMode,
    lanUltraHdEnabled: DEFAULT_INSTITUTION_SETTINGS.lanUltraHdEnabled,
    allowSpecificStaffRequest: DEFAULT_INSTITUTION_SETTINGS.allowSpecificStaffRequest,
    occupiedChairPolicy: DEFAULT_INSTITUTION_SETTINGS.occupiedChairPolicy,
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

function mapDepartmentRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    institutionId: row.institution_id,
    name: row.name,
    code: row.code || null,
    chairCount: Number(row.chair_count || 20),
    checkpoints: Array.isArray(row.checkpoints) ? row.checkpoints : [...DEFAULT_CHECKPOINTS],
    status: row.status || 'active',
    sortOrder: Number(row.sort_order || 0),
    createdAt: row.created_at ? new Date(row.created_at).getTime() : Date.now(),
    updatedAt: row.updated_at ? new Date(row.updated_at).getTime() : Date.now(),
  };
}

function mapStaffRow(row, mappings = []) {
  if (!row) return null;
  const departmentIds = mappings.map((m) => m.departmentId);
  const primary = mappings.find((m) => m.isPrimary) || mappings[0] || null;
  return {
    id: row.id,
    institutionId: row.institution_id,
    fullName: row.full_name,
    email: row.email,
    designation: row.designation || 'Senior Staff',
    status: row.status || 'active',
    tokenVersion: Number(row.token_version || 1),
    canViewAllDepartments: row.can_view_all_departments === null || row.can_view_all_departments === undefined ? null : Boolean(row.can_view_all_departments),
    maxGridChairs: Number(row.max_grid_chairs || 20),
    departmentIds,
    primaryDepartmentId: primary ? primary.departmentId : null,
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
  const cachedDepartmentsById = new Map(); // deptId -> Department
  const cachedDepartmentsByInst = new Map(); // instId -> Department[]
  const cachedStaffById = new Map(); // staffId -> Staff (without passwordHash)
  const memPasswordHashes = new Map(); // adminId -> passwordHash (memory mode only)
  const memStaffPasswordHashes = new Map(); // staffId -> passwordHash (memory mode only)
  const memAuditLogs = [];
  const memSessionLogs = [];
  let memAuditSeq = 1;
  let memSessionSeq = 1;

  function rebuildDeptIndex() {
    cachedDepartmentsByInst.clear();
    for (const d of cachedDepartmentsById.values()) {
      const list = cachedDepartmentsByInst.get(d.institutionId) || [];
      list.push(d);
      cachedDepartmentsByInst.set(d.institutionId, list);
    }
    for (const list of cachedDepartmentsByInst.values()) {
      list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    }
  }

  function seedMemoryStore() {
    cachedInstitutions.clear();
    cachedAdminsById.clear();
    cachedDepartmentsById.clear();
    cachedDepartmentsByInst.clear();
    cachedStaffById.clear();
    memPasswordHashes.clear();
    memStaffPasswordHashes.clear();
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

    const seededDepts = [];
    for (let i = 0; i < DEFAULT_DEPARTMENTS.length; i++) {
      const d = {
        id: crypto.randomUUID(),
        institutionId: 'vinayaka-missions',
        name: DEFAULT_DEPARTMENTS[i],
        code: DEFAULT_DEPARTMENTS[i].slice(0, 4).toUpperCase(),
        chairCount: 20,
        checkpoints: [...DEFAULT_CHECKPOINTS],
        status: 'active',
        sortOrder: i,
        createdAt: now,
        updatedAt: now,
      };
      cachedDepartmentsById.set(d.id, d);
      seededDepts.push(d);
    }
    rebuildDeptIndex();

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

    if (!config?.isProd) {
      const endo = seededDepts.find((d) => d.name === 'Endodontics') || seededDepts[0];
      const prostho = seededDepts.find((d) => d.name === 'Prosthodontics') || seededDepts[1] || endo;
      const devStaffHash = hashPassword('StaffPass2026!');
      const s1Id = crypto.randomUUID();
      const s2Id = crypto.randomUUID();
      cachedStaffById.set(s1Id, {
        id: s1Id,
        institutionId: 'vinayaka-missions',
        fullName: 'Dr. Alan (Endodontics)',
        email: 'staff1@vinayakamissions.edu',
        designation: 'Professor',
        status: 'active',
        tokenVersion: 1,
        canViewAllDepartments: null,
        maxGridChairs: 20,
        departmentIds: endo ? [endo.id] : [],
        primaryDepartmentId: endo ? endo.id : null,
        lastLoginAt: null,
        createdAt: now,
        updatedAt: now,
      });
      memStaffPasswordHashes.set(s1Id, devStaffHash);
      cachedStaffById.set(s2Id, {
        id: s2Id,
        institutionId: 'vinayaka-missions',
        fullName: 'Dr. Priya (Prosthodontics)',
        email: 'staff2@vinayakamissions.edu',
        designation: 'Reader',
        status: 'active',
        tokenVersion: 1,
        canViewAllDepartments: null,
        maxGridChairs: 20,
        departmentIds: prostho ? [prostho.id] : [],
        primaryDepartmentId: prostho ? prostho.id : null,
        lastLoginAt: null,
        createdAt: now,
        updatedAt: now,
      });
      memStaffPasswordHashes.set(s2Id, devStaffHash);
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
        const [cfgRes, instRes, adminRes, deptRes, staffRes, staffDeptRes] = await Promise.all([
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
          dbClient.queryWithRetry(
            'SELECT id, institution_id, name, code, chair_count, checkpoints, status, sort_order, created_at, updated_at FROM institution_departments ORDER BY sort_order ASC, name ASC',
            [],
            { idempotent: true }
          ),
          dbClient.queryWithRetry(
            'SELECT id, institution_id, full_name, email, designation, status, token_version, can_view_all_departments, max_grid_chairs, last_login_at, created_at, updated_at FROM institution_staff ORDER BY created_at ASC',
            [],
            { idempotent: true }
          ),
          dbClient.queryWithRetry(
            'SELECT staff_id, department_id, is_primary FROM institution_staff_departments',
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

        cachedDepartmentsById.clear();
        for (const r of deptRes.rows) {
          const dept = mapDepartmentRow(r);
          cachedDepartmentsById.set(dept.id, dept);
        }
        rebuildDeptIndex();

        const mappingsByStaff = new Map();
        for (const r of staffDeptRes.rows) {
          const arr = mappingsByStaff.get(r.staff_id) || [];
          arr.push({ departmentId: r.department_id, isPrimary: Boolean(r.is_primary) });
          mappingsByStaff.set(r.staff_id, arr);
        }

        cachedStaffById.clear();
        for (const r of staffRes.rows) {
          const staff = mapStaffRow(r, mappingsByStaff.get(r.id) || []);
          cachedStaffById.set(staff.id, staff);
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

  function getCachedDepartments(institutionId, { includeArchived = false } = {}) {
    if (!institutionId) return [];
    const list = cachedDepartmentsByInst.get(String(institutionId).trim().toLowerCase()) || [];
    return includeArchived ? list : list.filter((d) => d.status === 'active');
  }

  function getCachedDepartmentById(deptId) {
    if (!deptId) return null;
    return cachedDepartmentsById.get(deptId) || null;
  }

  function getCachedStaffById(staffId) {
    if (!staffId) return null;
    return cachedStaffById.get(staffId) || null;
  }

  function getCachedStaffByInstitution(institutionId) {
    if (!institutionId) return [];
    const slug = String(institutionId).trim().toLowerCase();
    return Array.from(cachedStaffById.values()).filter((s) => s.institutionId === slug);
  }

  function canStaffViewDepartment(staff, inst, departmentId) {
    if (!staff || !inst) return false;
    const crossDept =
      staff.canViewAllDepartments !== null && staff.canViewAllDepartments !== undefined
        ? staff.canViewAllDepartments
        : (inst.settings?.staffCrossDepartmentAccess ?? true);
    if (crossDept) return true;
    if (!departmentId) return false;
    return Array.isArray(staff.departmentIds) && staff.departmentIds.includes(departmentId);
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
      .map((inst) => {
        const activeDepts = getCachedDepartments(inst.id);
        return {
          id: inst.id,
          name: inst.name,
          shortName: inst.shortName,
          departments: activeDepts.length ? activeDepts.map((d) => d.name) : inst.departments,
          departmentDetails: activeDepts.map((d) => ({
            id: d.id,
            name: d.name,
            code: d.code,
            chairCount: d.chairCount,
            checkpoints: d.checkpoints,
          })),
          features: inst.settings.features,
        };
      });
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
      for (let i = 0; i < departments.length; i++) {
        const d = {
          id: crypto.randomUUID(),
          institutionId: slug,
          name: departments[i],
          code: String(departments[i]).slice(0, 4).toUpperCase(),
          chairCount: 20,
          checkpoints: [...DEFAULT_CHECKPOINTS],
          status: 'active',
          sortOrder: i,
          createdAt: now,
          updatedAt: now,
        };
        cachedDepartmentsById.set(d.id, d);
      }
      rebuildDeptIndex();
      return inst;
    }

    const res = await dbClient.queryWithRetry(
      `INSERT INTO institutions (id, name, short_name, status, departments, settings)
       VALUES ($1, $2, $3, 'active', $4::jsonb, $5::jsonb)
       RETURNING id, name, short_name, status, departments, settings, created_at, updated_at`,
      [slug, name.trim(), (shortName || name).trim(), JSON.stringify(departments), JSON.stringify(mergedSettings)],
      { idempotent: false }
    );
    for (let i = 0; i < departments.length; i++) {
      await dbClient.queryWithRetry(
        `INSERT INTO institution_departments (institution_id, name, sort_order, checkpoints)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (institution_id, lower(name)) DO NOTHING`,
        [slug, String(departments[i]).trim(), i, JSON.stringify(DEFAULT_CHECKPOINTS)],
        { idempotent: true }
      );
    }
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
      for (const [did, d] of cachedDepartmentsById.entries()) {
        if (d.institutionId === slug) cachedDepartmentsById.delete(did);
      }
      rebuildDeptIndex();
      for (const [sid, s] of cachedStaffById.entries()) {
        if (s.institutionId === slug) {
          cachedStaffById.delete(sid);
          memStaffPasswordHashes.delete(sid);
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

  // ---- Departments ----
  async function syncInstitutionDepartmentsJson(slug) {
    const activeNames = getCachedDepartments(slug).map((d) => d.name);
    const inst = cachedInstitutions.get(slug);
    if (inst) inst.departments = activeNames;
    if (useDb) {
      await dbClient.queryWithRetry(
        'UPDATE institutions SET departments = $2::jsonb, updated_at = now() WHERE id = $1',
        [slug, JSON.stringify(activeNames)],
        { idempotent: true }
      );
    }
  }

  async function listDepartments(institutionId, { includeArchived = false } = {}) {
    await ensureFreshCache();
    return getCachedDepartments(institutionId, { includeArchived });
  }

  async function getDepartmentById(deptId) {
    await ensureFreshCache();
    return getCachedDepartmentById(deptId);
  }

  async function createDepartment({ institutionId, name, code = null, chairCount = 20, checkpoints = DEFAULT_CHECKPOINTS }) {
    const slug = String(institutionId).trim().toLowerCase();
    const cleanName = String(name).trim();
    const cleanCode = code ? String(code).trim().toUpperCase() : null;
    const cleanCheckpoints = Array.isArray(checkpoints) && checkpoints.length ? checkpoints : [...DEFAULT_CHECKPOINTS];
    const cleanChairs = Math.max(1, Math.min(100, Number(chairCount) || 20));

    if (!useDb) {
      const existing = getCachedDepartments(slug, { includeArchived: true });
      if (existing.some((d) => d.name.toLowerCase() === cleanName.toLowerCase())) {
        const err = new Error('Department already exists');
        err.code = '23505';
        throw err;
      }
      const now = Date.now();
      const dept = {
        id: crypto.randomUUID(),
        institutionId: slug,
        name: cleanName,
        code: cleanCode,
        chairCount: cleanChairs,
        checkpoints: [...cleanCheckpoints],
        status: 'active',
        sortOrder: existing.length,
        createdAt: now,
        updatedAt: now,
      };
      cachedDepartmentsById.set(dept.id, dept);
      rebuildDeptIndex();
      await syncInstitutionDepartmentsJson(slug);
      return dept;
    }

    const orderRes = await dbClient.queryWithRetry(
      'SELECT COALESCE(MAX(sort_order), -1)::int + 1 AS next_order FROM institution_departments WHERE institution_id = $1',
      [slug],
      { idempotent: true }
    );
    const nextOrder = orderRes.rows[0]?.next_order ?? 0;
    const res = await dbClient.queryWithRetry(
      `INSERT INTO institution_departments (institution_id, name, code, chair_count, checkpoints, status, sort_order)
       VALUES ($1, $2, $3, $4, $5::jsonb, 'active', $6)
       RETURNING id, institution_id, name, code, chair_count, checkpoints, status, sort_order, created_at, updated_at`,
      [slug, cleanName, cleanCode, cleanChairs, JSON.stringify(cleanCheckpoints), nextOrder],
      { idempotent: false }
    );
    invalidateCache();
    await warmCache();
    await syncInstitutionDepartmentsJson(slug);
    return mapDepartmentRow(res.rows[0]);
  }

  async function updateDepartment(deptId, patch) {
    await ensureFreshCache();
    const current = cachedDepartmentsById.get(deptId);
    if (!current) return null;

    const nextName = patch.name !== undefined ? String(patch.name).trim() : current.name;
    const nextCode = patch.code !== undefined ? (patch.code ? String(patch.code).trim().toUpperCase() : null) : current.code;
    const nextChairs = patch.chairCount !== undefined ? Math.max(1, Math.min(100, Number(patch.chairCount) || 20)) : current.chairCount;
    const nextCheckpoints = patch.checkpoints !== undefined ? patch.checkpoints : current.checkpoints;
    const nextStatus = patch.status !== undefined ? patch.status : current.status;
    const nextOrder = patch.sortOrder !== undefined ? Number(patch.sortOrder) : current.sortOrder;

    if (!useDb) {
      if (
        nextName.toLowerCase() !== current.name.toLowerCase() &&
        getCachedDepartments(current.institutionId, { includeArchived: true }).some(
          (d) => d.id !== deptId && d.name.toLowerCase() === nextName.toLowerCase()
        )
      ) {
        const err = new Error('Department name already exists');
        err.code = '23505';
        throw err;
      }
      const updated = {
        ...current,
        name: nextName,
        code: nextCode,
        chairCount: nextChairs,
        checkpoints: nextCheckpoints,
        status: nextStatus,
        sortOrder: nextOrder,
        updatedAt: Date.now(),
      };
      cachedDepartmentsById.set(deptId, updated);
      rebuildDeptIndex();
      await syncInstitutionDepartmentsJson(current.institutionId);
      return updated;
    }

    const res = await dbClient.queryWithRetry(
      `UPDATE institution_departments
       SET name = $2, code = $3, chair_count = $4, checkpoints = $5::jsonb, status = $6, sort_order = $7, updated_at = now()
       WHERE id = $1
       RETURNING id, institution_id, name, code, chair_count, checkpoints, status, sort_order, created_at, updated_at`,
      [deptId, nextName, nextCode, nextChairs, JSON.stringify(nextCheckpoints), nextStatus, nextOrder],
      { idempotent: true }
    );
    invalidateCache();
    await warmCache();
    await syncInstitutionDepartmentsJson(current.institutionId);
    return res.rows[0] ? mapDepartmentRow(res.rows[0]) : null;
  }

  async function deleteDepartment(deptId) {
    await ensureFreshCache();
    const current = cachedDepartmentsById.get(deptId);
    if (!current) return false;

    if (!useDb) {
      cachedDepartmentsById.delete(deptId);
      rebuildDeptIndex();
      for (const s of cachedStaffById.values()) {
        if (s.departmentIds.includes(deptId)) {
          s.departmentIds = s.departmentIds.filter((id) => id !== deptId);
          if (s.primaryDepartmentId === deptId) s.primaryDepartmentId = s.departmentIds[0] || null;
        }
      }
      await syncInstitutionDepartmentsJson(current.institutionId);
      return true;
    }

    const res = await dbClient.queryWithRetry('DELETE FROM institution_departments WHERE id = $1 RETURNING id', [deptId], { idempotent: true });
    invalidateCache();
    await warmCache();
    await syncInstitutionDepartmentsJson(current.institutionId);
    return res.rowCount > 0;
  }

  // ---- Senior Staff & Department Mapping (NEVER expose password_hash in list queries) ----
  async function listStaffByInstitution(institutionId) {
    await ensureFreshCache();
    return getCachedStaffByInstitution(institutionId);
  }

  async function getStaffById(staffId) {
    await ensureFreshCache();
    return cachedStaffById.get(staffId) || null;
  }

  async function findStaffForLogin(institutionId, email) {
    const slug = String(institutionId).trim().toLowerCase();
    const normEmail = String(email || '').trim().toLowerCase();
    if (!useDb) {
      for (const s of cachedStaffById.values()) {
        if (s.institutionId === slug && s.email === normEmail) {
          return { ...s, passwordHash: memStaffPasswordHashes.get(s.id) || '' };
        }
      }
      return null;
    }
    const res = await dbClient.queryWithRetry(
      `SELECT id, institution_id, full_name, email, designation, password_hash, status, token_version, can_view_all_departments, max_grid_chairs, last_login_at, created_at, updated_at
       FROM institution_staff
       WHERE institution_id = $1 AND lower(email) = lower($2)
       LIMIT 1`,
      [slug, normEmail],
      { idempotent: true }
    );
    if (!res.rows[0]) return null;
    const mapRes = await dbClient.queryWithRetry(
      'SELECT department_id, is_primary FROM institution_staff_departments WHERE staff_id = $1',
      [res.rows[0].id],
      { idempotent: true }
    );
    const mappings = mapRes.rows.map((r) => ({ departmentId: r.department_id, isPrimary: Boolean(r.is_primary) }));
    return { ...mapStaffRow(res.rows[0], mappings), passwordHash: res.rows[0].password_hash };
  }

  async function recordStaffLogin(staffId) {
    if (!useDb) {
      const s = cachedStaffById.get(staffId);
      if (s) s.lastLoginAt = Date.now();
      return;
    }
    await dbClient.queryWithRetry('UPDATE institution_staff SET last_login_at = now() WHERE id = $1', [staffId], { idempotent: true }).catch(() => {});
    const s = cachedStaffById.get(staffId);
    if (s) s.lastLoginAt = Date.now();
  }

  async function createStaff({
    institutionId,
    fullName,
    email,
    designation = 'Senior Staff',
    password,
    departmentIds = [],
    primaryDepartmentId = null,
    canViewAllDepartments = null,
    maxGridChairs = 20,
  }) {
    const slug = String(institutionId).trim().toLowerCase();
    const normEmail = String(email).trim().toLowerCase();
    const pHash = hashPassword(password);
    const uniqueDepts = Array.from(new Set(departmentIds.filter(Boolean)));
    const primaryId = primaryDepartmentId && uniqueDepts.includes(primaryDepartmentId) ? primaryDepartmentId : uniqueDepts[0] || null;
    const clampedChairs = Math.max(1, Math.min(20, Number(maxGridChairs) || 20));

    if (!useDb) {
      for (const s of cachedStaffById.values()) {
        if (s.institutionId === slug && s.email === normEmail) {
          const err = new Error('Staff email already exists for this institution');
          err.code = '23505';
          throw err;
        }
      }
      const now = Date.now();
      const staff = {
        id: crypto.randomUUID(),
        institutionId: slug,
        fullName: fullName.trim(),
        email: normEmail,
        designation: designation.trim(),
        status: 'active',
        tokenVersion: 1,
        canViewAllDepartments: canViewAllDepartments === undefined ? null : canViewAllDepartments,
        maxGridChairs: clampedChairs,
        departmentIds: uniqueDepts,
        primaryDepartmentId: primaryId,
        lastLoginAt: null,
        createdAt: now,
        updatedAt: now,
      };
      cachedStaffById.set(staff.id, staff);
      memStaffPasswordHashes.set(staff.id, pHash);
      return staff;
    }

    const res = await dbClient.queryWithRetry(
      `INSERT INTO institution_staff (institution_id, full_name, email, designation, password_hash, status, can_view_all_departments, max_grid_chairs)
       VALUES ($1, $2, $3, $4, $5, 'active', $6, $7)
       RETURNING id, institution_id, full_name, email, designation, status, token_version, can_view_all_departments, max_grid_chairs, last_login_at, created_at, updated_at`,
      [slug, fullName.trim(), normEmail, designation.trim(), pHash, canViewAllDepartments ?? null, clampedChairs],
      { idempotent: false }
    );
    const staffId = res.rows[0].id;
    for (const deptId of uniqueDepts) {
      await dbClient.queryWithRetry(
        'INSERT INTO institution_staff_departments (staff_id, department_id, is_primary) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [staffId, deptId, deptId === primaryId],
        { idempotent: true }
      );
    }
    invalidateCache();
    await warmCache();
    return cachedStaffById.get(staffId);
  }

  async function updateStaff(staffId, patch) {
    await ensureFreshCache();
    const current = cachedStaffById.get(staffId);
    if (!current) return null;

    const bumpToken = Boolean(patch.forceSignOut || patch.password || (patch.status && patch.status === 'disabled'));
    const nextTokenVersion = bumpToken ? current.tokenVersion + 1 : current.tokenVersion;
    const nextName = patch.fullName !== undefined ? patch.fullName.trim() : current.fullName;
    const nextDesignation = patch.designation !== undefined ? patch.designation.trim() : current.designation;
    const nextStatus = patch.status !== undefined ? patch.status : current.status;
    const nextCanViewAll = patch.canViewAllDepartments !== undefined ? patch.canViewAllDepartments : current.canViewAllDepartments;
    const nextMaxChairs = patch.maxGridChairs !== undefined ? Math.max(1, Math.min(20, Number(patch.maxGridChairs) || 20)) : current.maxGridChairs;
    const nextHash = patch.password ? hashPassword(patch.password) : null;
    const nextDepts = patch.departmentIds !== undefined ? Array.from(new Set(patch.departmentIds.filter(Boolean))) : current.departmentIds;
    const nextPrimary =
      patch.primaryDepartmentId !== undefined
        ? patch.primaryDepartmentId && nextDepts.includes(patch.primaryDepartmentId)
          ? patch.primaryDepartmentId
          : nextDepts[0] || null
        : current.primaryDepartmentId && nextDepts.includes(current.primaryDepartmentId)
          ? current.primaryDepartmentId
          : nextDepts[0] || null;

    if (!useDb) {
      const updated = {
        ...current,
        fullName: nextName,
        designation: nextDesignation,
        status: nextStatus,
        tokenVersion: nextTokenVersion,
        canViewAllDepartments: nextCanViewAll,
        maxGridChairs: nextMaxChairs,
        departmentIds: nextDepts,
        primaryDepartmentId: nextPrimary,
        updatedAt: Date.now(),
      };
      cachedStaffById.set(staffId, updated);
      if (nextHash) memStaffPasswordHashes.set(staffId, nextHash);
      return updated;
    }

    if (nextHash) {
      await dbClient.queryWithRetry(
        `UPDATE institution_staff
         SET full_name = $2, designation = $3, status = $4, can_view_all_departments = $5, max_grid_chairs = $6, token_version = token_version + 1, password_hash = $7, updated_at = now()
         WHERE id = $1`,
        [staffId, nextName, nextDesignation, nextStatus, nextCanViewAll ?? null, nextMaxChairs, nextHash],
        { idempotent: true }
      );
    } else {
      await dbClient.queryWithRetry(
        `UPDATE institution_staff
         SET full_name = $2, designation = $3, status = $4, can_view_all_departments = $5, max_grid_chairs = $6, token_version = ${bumpToken ? 'token_version + 1' : 'token_version'}, updated_at = now()
         WHERE id = $1`,
        [staffId, nextName, nextDesignation, nextStatus, nextCanViewAll ?? null, nextMaxChairs],
        { idempotent: true }
      );
    }

    if (patch.departmentIds !== undefined || patch.primaryDepartmentId !== undefined) {
      await dbClient.queryWithRetry('DELETE FROM institution_staff_departments WHERE staff_id = $1', [staffId], { idempotent: true });
      for (const deptId of nextDepts) {
        await dbClient.queryWithRetry(
          'INSERT INTO institution_staff_departments (staff_id, department_id, is_primary) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
          [staffId, deptId, deptId === nextPrimary],
          { idempotent: true }
        );
      }
    }

    invalidateCache();
    await warmCache();
    return cachedStaffById.get(staffId) || null;
  }

  async function deleteStaff(staffId) {
    if (!useDb) {
      memStaffPasswordHashes.delete(staffId);
      return cachedStaffById.delete(staffId);
    }
    const res = await dbClient.queryWithRetry('DELETE FROM institution_staff WHERE id = $1 RETURNING id', [staffId], { idempotent: true });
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
    getCachedDepartments,
    getCachedDepartmentById,
    getCachedStaffById,
    getCachedStaffByInstitution,
    canStaffViewDepartment,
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
    listDepartments,
    getDepartmentById,
    createDepartment,
    updateDepartment,
    deleteDepartment,
    listStaffByInstitution,
    getStaffById,
    findStaffForLogin,
    recordStaffLogin,
    createStaff,
    updateStaff,
    deleteStaff,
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
