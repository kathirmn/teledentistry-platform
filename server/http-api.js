'use strict';
const crypto = require('crypto');
const zlib = require('zlib');
const { httpSchemas, ROOM_ID_PATTERN } = require('./validation');
const { TokenError } = require('./tokens');

const BODY_LIMIT = 64 * 1024;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function generateRoomId() {
  let s = 'CASE-';
  for (let i = 0; i < 6; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return s;
}

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * HTTP API (all routes under /api). `hooks.onPairingRevoked(roomId)` is injected by the socket layer.
 * Returns {handle(req,res) -> Promise<boolean>} where true means "handled" (every /api/* request is).
 */
function createHttpApi({ config, store, tokens, ice, audit, logger, limiters, healthChecks, readyChecks, isShuttingDown = () => false, metrics = null, hooks = {}, institutionAuth = null, staffAuth = null, superadminAuth = null, repository = null }) {
  const log = logger.child({ component: 'http' });

  function clientIp(req) {
    const sock = req.socket && req.socket.remoteAddress;
    if (!config.trustProxy) return sock || 'unknown';
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!xff.length) return sock || 'unknown';
    return xff[Math.max(0, xff.length - config.trustProxyHops)] || sock || 'unknown';
  }

  const GZIP_MIN = 1024;
  const START = Symbol('start');
  const acceptsGzip = (req) => /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
  const timing = (res) => `total;dur=${(Number(process.hrtime.bigint() - (res[START] || process.hrtime.bigint())) / 1e6).toFixed(1)}`;

  /** JSON response; gzip when body > 1KB and the client accepts it; Server-Timing on every API response. */
  function send(req, res, status, body, extra = {}) {
    if (res.headersSent) return Promise.resolve();
    const payload = body === undefined ? '' : JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Server-Timing': timing(res),
      ...extra,
    };
    if (payload.length > GZIP_MIN && acceptsGzip(req)) {
      return new Promise((resolve) => {
        zlib.gzip(payload, { level: 4 }, (err, buf) => {
          if (res.headersSent) return resolve();
          if (err) {
            res.writeHead(status, headers);
            res.end(payload);
          } else {
            res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Content-Length': buf.length });
            res.end(buf);
          }
          resolve();
        });
      });
    }
    res.writeHead(status, headers);
    res.end(payload);
    return Promise.resolve();
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      const ct = String(req.headers['content-type'] || '');
      const len = Number(req.headers['content-length'] || 0);
      if (len > BODY_LIMIT) return reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Body too large'));
      let size = 0;
      const chunks = [];
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        reject(new HttpError(408, 'REQUEST_TIMEOUT', 'Request body timed out'));
      }, 30_000);
      timer.unref();
      req.on('data', (c) => {
        if (done) return;
        size += c.length;
        if (size > BODY_LIMIT) {
          done = true;
          reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Body too large'));
          req.resume();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        clearTimeout(timer);
        if (done) return;
        done = true;
        if (size === 0) return resolve({});
        if (!ct.includes('application/json')) return reject(new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected application/json'));
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new HttpError(400, 'INVALID_JSON', 'Malformed JSON'));
        }
      });
      req.on('error', (e) => {
        clearTimeout(timer);
        if (!done) { done = true; reject(e); }
      });
    });
  }

  const parseBody = (schema, body) => {
    const r = schema.safeParse(body);
    if (!r.success) throw new HttpError(400, 'INVALID', `Invalid request: ${r.error.issues[0].path.join('.') || 'body'}: ${r.error.issues[0].message}`);
    return r.data;
  };

  async function authRoom(req) {
    const h = String(req.headers.authorization || '');
    const m = /^Bearer (.+)$/i.exec(h);
    if (!m) throw new HttpError(401, 'UNAUTHORIZED', 'Missing bearer token');
    let claims;
    try {
      claims = await tokens.verifyRoom(m[1]);
    } catch (e) {
      throw new HttpError(401, 'UNAUTHORIZED', e instanceof TokenError ? e.message : 'Invalid token');
    }
    const epochs = await store.getEpochs(claims.roomId); // one store round trip per authenticated request
    if ((claims.re ?? 0) !== epochs.roomEpoch) throw new HttpError(401, 'ENDED', 'This consultation has ended');
    if (claims.role === 'mobile-cam' && (claims.pe ?? 0) !== epochs.pairingEpoch) {
      throw new HttpError(401, 'REVOKED', 'Mobile pairing was revoked');
    }
    return claims;
  }

  function requireJunior(claims, roomId) {
    if (claims.role !== 'junior-dentist' || claims.roomId !== roomId) throw new HttpError(403, 'FORBIDDEN', 'Only the room host may do this');
  }

  const paramRoom = (raw) => {
    const id = decodeURIComponent(raw || '').toUpperCase();
    if (!ROOM_ID_PATTERN.test(id)) throw new HttpError(400, 'INVALID', 'Invalid room id');
    return id;
  };

  const inviteUrl = (roomId, inviteToken) => `${config.appUrl}/?room=${roomId}&invite=${inviteToken}`;

  async function rateLimit(name, ip, res) {
    const r = await limiters.limit(name, ip);
    if (!r.ok) {
      res.setHeader('Retry-After', String(r.retryAfterSec));
      throw new HttpError(429, 'RATE_LIMITED', 'Too many requests');
    }
  }

  // ------------------------------- routes -------------------------------
  const routes = [];
  const HANDLED = Symbol('handled'); // route wrote the response itself (streaming)
  const route = (method, pattern, fn) =>
    routes.push({ method, re: new RegExp(`^${pattern}$`), fn, label: pattern.replace(/\(\[\^\/\]\+\)/g, ':roomId') });

  route('POST', '/api/rooms', async ({ req, res, ip }) => {
    await rateLimit('create', ip, res);
    const { name, institutionId, departmentId, chairLabel, departmentLabel } = parseBody(httpSchemas.createRoom, await readJson(req));
    let resolvedDeptName = null;
    if (institutionId && repository) {
      const inst = await repository.getInstitution(institutionId);
      if (!inst) throw new HttpError(400, 'INVALID', 'Unknown institution');
      if (inst.status !== 'active') throw new HttpError(403, 'INSTITUTION_SUSPENDED', 'This institution is currently suspended.');
      if (departmentId) {
        const dept = await repository.getDepartmentById(departmentId);
        if (!dept || dept.institutionId !== inst.id || dept.status !== 'active') {
          throw new HttpError(400, 'INVALID', 'Unknown or inactive department');
        }
        resolvedDeptName = dept.name;
      }
      const liveStats = hooks.getLiveStats ? hooks.getLiveStats() : null;
      const activeCount = liveStats?.perInstitutionChairs?.[inst.id] ?? 0;
      const maxRooms = inst.settings?.maxActiveRooms ?? 25;
      if (activeCount >= maxRooms) {
        throw new HttpError(429, 'CHAIR_LIMIT_REACHED', `Maximum active chairs (${maxRooms}) reached for ${inst.name}.`);
      }
    }
    let roomId;
    for (let i = 0; i < 8; i++) {
      const cand = generateRoomId();
      if (!(await store.getRoom(cand))) {
        roomId = cand;
        break;
      }
    }
    if (!roomId) throw new HttpError(503, 'UNAVAILABLE', 'Could not allocate room id');
    const init = {};
    if (institutionId) init.institutionId = institutionId;
    if (departmentId) init.departmentId = departmentId;
    if (resolvedDeptName) init.departmentName = resolvedDeptName;
    if (chairLabel) init.chairLabel = chairLabel;
    const computedLabel = departmentLabel || [resolvedDeptName, chairLabel].filter(Boolean).join(' · ');
    if (computedLabel) init.departmentLabel = computedLabel;
    await store.ensureRoom(roomId, init);
    const sub = tokens.newParticipantId();
    const { token, expiresAt } = await tokens.signRoom({ roomId, role: 'junior-dentist', name, sub });
    const invite = await tokens.signInvite({ roomId });
    audit.record({ event: 'session_created', roomId, actorId: sub, role: 'junior-dentist', ip, ...(institutionId ? { meta: { institutionId } } : {}) });
    return [201, { roomId, token, inviteUrl: inviteUrl(roomId, invite.token), inviteToken: invite.token, expiresAt }];
  });

  route('POST', '/api/rooms/([^/]+)/join', async ({ req, res, ip, m }) => {
    await rateLimit('join', ip, res);
    const roomId = paramRoom(m[1]);
    const { invite, name } = parseBody(httpSchemas.joinRoom, await readJson(req));
    let claims;
    try {
      claims = await tokens.verifyInvite(invite);
    } catch (e) {
      throw new HttpError(401, 'UNAUTHORIZED', e.message || 'Invalid invite');
    }
    if (claims.roomId !== roomId) throw new HttpError(401, 'UNAUTHORIZED', 'Invite is for a different room');
    const re = await store.getRoomEpoch(roomId);
    if (re > 0) throw new HttpError(410, 'ENDED', 'This consultation has ended');
    await store.ensureRoom(roomId);
    const sub = tokens.newParticipantId();
    const { token, expiresAt } = await tokens.signRoom({ roomId, role: 'senior-doctor', name, sub, re });
    return [200, { token, role: 'senior-doctor', roomId, expiresAt }];
  });

  route('POST', '/api/rooms/([^/]+)/invite', async ({ req, m }) => {
    const roomId = paramRoom(m[1]);
    requireJunior(await authRoom(req), roomId);
    const inv = await tokens.signInvite({ roomId });
    return [200, { inviteUrl: inviteUrl(roomId, inv.token), inviteToken: inv.token, expiresAt: inv.expiresAt }];
  });

  route('POST', '/api/rooms/([^/]+)/pairing', async ({ req, ip, m }) => {
    const roomId = paramRoom(m[1]);
    const claims = await authRoom(req);
    requireJunior(claims, roomId);
    await store.ensureRoom(roomId);
    const pe = await store.getPairingEpoch(roomId);
    const { token, expiresAt } = await tokens.signPairing({ roomId, pe });
    const path = `/room/${roomId}/mobile?pt=${token}`;
    const lanUrls = [];
    if (config.enableLocalHttps && config.localIp) {
      lanUrls.push(`http://${config.localIp}:${config.port}${path}`, `https://${config.localIp}:${config.httpsPort}${path}`);
    }
    return [200, { pairingToken: token, url: `${config.appUrl}${path}`, lanUrls, expiresAt }];
  });

  route('POST', '/api/rooms/([^/]+)/pairing/redeem', async ({ req, res, ip, m }) => {
    await rateLimit('join', ip, res);
    const roomId = paramRoom(m[1]);
    const { pairingToken } = parseBody(httpSchemas.redeemPairing, await readJson(req));
    let claims;
    try {
      claims = await tokens.verifyPairing(pairingToken);
    } catch (e) {
      throw new HttpError(401, 'UNAUTHORIZED', e.message || 'Invalid pairing token');
    }
    if (claims.roomId !== roomId) throw new HttpError(401, 'UNAUTHORIZED', 'Pairing token is for a different room');
    const { pairingEpoch: epoch, roomEpoch: re } = await store.getEpochs(roomId);
    if (claims.pe !== epoch) throw new HttpError(401, 'REVOKED', 'Pairing token was revoked');
    // Ended rooms are rejected before the single-use jti is consumed.
    if (re > 0) throw new HttpError(410, 'ENDED', 'This consultation has ended');
    const first = await store.consumeJti(roomId, claims.jti, config.tokenTtlSeconds.pairing + 60);
    if (!first) throw new HttpError(401, 'UNAUTHORIZED', 'Pairing token already used');
    const sub = `m-${crypto.randomUUID()}`;
    const { token, expiresAt } = await tokens.signRoom({ roomId, role: 'mobile-cam', name: 'Mobile Camera', sub, pe: epoch, re });
    audit.record({ event: 'mobile_paired', roomId, actorId: sub, role: 'mobile-cam', ip });
    return [200, { token, role: 'mobile-cam', roomId, expiresAt }];
  });

  route('POST', '/api/rooms/([^/]+)/pairing/revoke', async ({ req, ip, m }) => {
    const roomId = paramRoom(m[1]);
    const claims = await authRoom(req);
    requireJunior(claims, roomId);
    await store.bumpPairingEpoch(roomId);
    if (hooks.onPairingRevoked) await hooks.onPairingRevoked(roomId);
    audit.record({ event: 'pairing_revoked', roomId, actorId: claims.sub, role: claims.role, ip });
    return [200, { ok: true }];
  });

  route('POST', '/api/rooms/([^/]+)/end', async ({ req, ip, m }) => {
    const roomId = paramRoom(m[1]);
    const claims = await authRoom(req);
    requireJunior(claims, roomId);
    const summary = hooks.onSessionEnd ? await hooks.onSessionEnd(roomId, claims, ip) : null;
    return [200, { ok: true, endedAt: summary ? summary.endedAt : Date.now() }];
  });

  route('GET', '/api/ice-servers', async ({ req }) => {
    const claims = await authRoom(req);
    return [200, await ice.getIceServers({ label: claims.sub })];
  });

  route('POST', '/api/livekit-token', async ({ req }) => {
    if (!config.livekit) throw new HttpError(404, 'NOT_FOUND', 'SFU not configured');
    const claims = await authRoom(req);
    const { AccessToken } = require('livekit-server-sdk');
    const at = new AccessToken(config.livekit.apiKey, config.livekit.apiSecret, { identity: claims.sub, name: claims.name, ttl: '1h' });
    at.addGrant({ roomJoin: true, room: claims.roomId, canPublish: true, canSubscribe: true, canPublishData: true });
    return [200, { url: config.livekit.url, token: await at.toJwt() }];
  });

  route('POST', '/api/audit', async ({ req, ip }) => {
    const claims = await authRoom(req);
    const { event, meta } = parseBody(httpSchemas.audit, await readJson(req));
    audit.record({ event, roomId: claims.roomId, actorId: claims.sub, role: claims.role, ip, meta });
    return [204, undefined];
  });

  // Liveness: cheap, never touches dependencies. Readiness: cached dependency status (503 while draining).
  route('GET', '/api/health/live', async () => [200, { status: 'ok' }]);
  route('GET', '/api/health/ready', async () => {
    if (isShuttingDown()) return [503, { status: 'shutting_down' }];
    const checks = await readyChecks();
    const bad = checks.redis === 'down' || checks.postgres === 'down';
    return [bad ? 503 : 200, { status: bad ? 'unready' : 'ready', checks }];
  });

  const adminKeyBuf = config.adminApiKey ? crypto.createHash('sha256').update(config.adminApiKey).digest() : null;
  const csvCell = (v) => {
    if (v === null || v === undefined) return '';
    let t = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; // neutralise spreadsheet formula injection
    return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  };
  const CSV_COLS = ['id', 'ts', 'event', 'room_id', 'actor_id', 'role', 'ip_hash', 'meta'];
  const EXPORT_LIMIT = 50_000;

  route('GET', '/api/admin/audit', async ({ req, res, ip }) => {
    if (!adminKeyBuf) throw new HttpError(404, 'NOT_FOUND', 'Not found');
    await rateLimit('admin', ip, res);
    const m = /^Bearer (.+)$/i.exec(String(req.headers.authorization || ''));
    const given = crypto.createHash('sha256').update(m ? m[1] : '').digest();
    if (!m || !crypto.timingSafeEqual(given, adminKeyBuf)) throw new HttpError(401, 'UNAUTHORIZED', 'Invalid admin key');
    if (!audit.hasDb || !audit.hasDb()) throw new HttpError(501, 'NOT_IMPLEMENTED', 'Audit export requires DATABASE_URL (Postgres); audit events are only in the log stream.');
    const q = new URL(req.url, 'http://x').searchParams;
    const date = (name) => {
      const raw = q.get(name);
      if (!raw) return undefined;
      const d = new Date(raw);
      if (Number.isNaN(d.getTime())) throw new HttpError(400, 'INVALID', `${name} must be an ISO-8601 date`);
      return d;
    };
    const from = date('from');
    const to = date('to');
    const roomRaw = q.get('roomId');
    const roomId = roomRaw ? roomRaw.toUpperCase() : undefined;
    if (roomId && !ROOM_ID_PATTERN.test(roomId)) throw new HttpError(400, 'INVALID', 'Invalid roomId');
    const format = (q.get('format') || 'json').toLowerCase();
    if (format !== 'json' && format !== 'csv') throw new HttpError(400, 'INVALID', 'format must be csv or json');

    const gz = acceptsGzip(req);
    const headers = {
      'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="audit-export.${format}"`,
      'Cache-Control': 'no-store',
      'Server-Timing': timing(res),
      ...(gz ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}),
    };
    res.writeHead(200, headers);
    const out = gz ? zlib.createGzip({ level: 4 }) : res;
    if (gz) out.pipe(res);
    const write = async (chunk) => {
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    };
    let count = 0;
    try {
      if (format === 'csv') await write(CSV_COLS.join(',') + '\n');
      else await write('[');
      for await (const row of audit.exportRows({ from, to, roomId, limit: EXPORT_LIMIT })) {
        if (format === 'csv') await write(CSV_COLS.map((c) => csvCell(row[c])).join(',') + '\n');
        else await write((count ? ',' : '') + JSON.stringify(row));
        count += 1;
      }
      if (format === 'json') await write(']');
    } catch (err) {
      log.error({ err: err.message }, 'audit export failed mid-stream');
      res.destroy(err); // truncated body signals failure to the client
      return HANDLED;
    }
    await new Promise((r) => out.end(r));
    audit.record({ event: 'audit_exported', roomId, role: 'admin', ip, meta: { rows: count, format, truncated: count >= EXPORT_LIMIT } });
    return HANDLED;
  });

  // ------------------------------- public institutions ---------------------------
  route('GET', '/api/institutions', async () => {
    const institutions = repository ? await repository.listPublicActiveInstitutions() : [];
    return [200, { institutions }];
  });

  // ------------------------------- institution admin -------------------------------
  async function requireInstitutionAdmin(req) {
    if (!institutionAuth) throw new HttpError(404, 'NOT_FOUND', 'Not found');
    const session = await institutionAuth.verifySessionCookie(req.headers.cookie);
    if (!session) throw new HttpError(401, 'UNAUTHORIZED', 'Institution admin authentication required');
    return session;
  }

  route('POST', '/api/institution/login', async ({ req, res, ip }) => {
    if (!institutionAuth) throw new HttpError(404, 'NOT_FOUND', 'Not found');
    await rateLimit('institutionLogin', ip, res);
    const { institutionId, email, password } = parseBody(httpSchemas.institutionLogin, await readJson(req));
    const verified = await institutionAuth.authenticate({ institutionId, email, password });
    if (!verified) {
      audit.record({ event: 'institution_login_failed', role: 'institution-admin', ip, meta: { institutionId } });
      throw new HttpError(401, 'UNAUTHORIZED', 'Invalid institution credentials');
    }
    const { token, expiresAt } = institutionAuth.signSession(verified);
    res.setHeader('Set-Cookie', institutionAuth.buildSetCookieHeader(token));
    audit.record({ event: 'institution_login', actorId: verified.email, role: 'institution-admin', ip, meta: { institutionId: verified.institutionId } });
    return [200, { institutionId: verified.institutionId, institutionName: verified.institutionName, email: verified.email, expiresAt }];
  });

  route('POST', '/api/institution/logout', async ({ res }) => {
    if (institutionAuth) res.setHeader('Set-Cookie', institutionAuth.buildClearCookieHeader());
    return [200, { ok: true }];
  });

  route('GET', '/api/institution/me', async ({ req }) => {
    const admin = await requireInstitutionAdmin(req);
    return [200, { institutionId: admin.institutionId, institutionName: admin.institutionName, email: admin.email }];
  });

  route('GET', '/api/institution/rooms', async ({ req }) => {
    const admin = await requireInstitutionAdmin(req);
    const rooms = hooks.listInstitutionRooms ? await hooks.listInstitutionRooms(admin.institutionId) : [];
    return [200, { institutionId: admin.institutionId, rooms }];
  });

  route('GET', '/api/institution/ice-servers', async ({ req }) => {
    const admin = await requireInstitutionAdmin(req);
    return [200, await ice.getIceServers({ label: `obs-${admin.institutionId}` })];
  });

  route('POST', '/api/institution/rooms/([^/]+)/livekit-token', async ({ req, m }) => {
    const admin = await requireInstitutionAdmin(req);
    if (!config.livekit) throw new HttpError(404, 'NOT_FOUND', 'SFU not configured');
    const roomId = paramRoom(m[1]);
    const r = await store.getRoom(roomId);
    if (!r || !r.institutionId || r.institutionId !== admin.institutionId || r.endedAt) {
      throw new HttpError(403, 'FORBIDDEN', 'Access denied for this room');
    }
    const { AccessToken } = require('livekit-server-sdk');
    const identity = `obs-${crypto.randomUUID()}`;
    const at = new AccessToken(config.livekit.apiKey, config.livekit.apiSecret, { identity, name: 'Institution Monitor', ttl: '1h' });
    at.addGrant({ roomJoin: true, room: roomId, canPublish: false, canSubscribe: true, canPublishData: false, hidden: true });
    return [200, { url: config.livekit.url, token: await at.toJwt() }];
  });

  // ------------------------------- institution admin governance --------------------
  function requireSameOriginMutation(req) {
    if (superadminAuth && !superadminAuth.verifySameOrigin(req)) {
      throw new HttpError(403, 'FORBIDDEN_ORIGIN', 'Cross-origin mutation rejected');
    }
  }

  route('GET', '/api/institution/admin/departments', async ({ req }) => {
    const admin = await requireInstitutionAdmin(req);
    const departments = repository ? await repository.listDepartments(admin.institutionId, { includeArchived: true }) : [];
    return [200, { departments }];
  });

  route('POST', '/api/institution/admin/departments', async ({ req }) => {
    requireSameOriginMutation(req);
    const admin = await requireInstitutionAdmin(req);
    const body = parseBody(httpSchemas.createDepartment, await readJson(req));
    try {
      const department = await repository.createDepartment({ institutionId: admin.institutionId, ...body });
      return [201, { department }];
    } catch (err) {
      if (err && err.code === '23505') throw new HttpError(409, 'CONFLICT', 'A department with this name already exists.');
      throw err;
    }
  });

  route('PATCH', '/api/institution/admin/departments/([^/]+)', async ({ req, m }) => {
    requireSameOriginMutation(req);
    const admin = await requireInstitutionAdmin(req);
    const deptId = decodeURIComponent(m[1]).trim();
    const existing = await repository.getDepartmentById(deptId);
    if (!existing || existing.institutionId !== admin.institutionId) {
      throw new HttpError(404, 'NOT_FOUND', 'Department not found');
    }
    const patch = parseBody(httpSchemas.updateDepartment, await readJson(req));
    try {
      const department = await repository.updateDepartment(deptId, patch);
      return [200, { department }];
    } catch (err) {
      if (err && err.code === '23505') throw new HttpError(409, 'CONFLICT', 'A department with this name already exists.');
      throw err;
    }
  });

  route('DELETE', '/api/institution/admin/departments/([^/]+)', async ({ req, m }) => {
    requireSameOriginMutation(req);
    const admin = await requireInstitutionAdmin(req);
    const deptId = decodeURIComponent(m[1]).trim();
    const existing = await repository.getDepartmentById(deptId);
    if (!existing || existing.institutionId !== admin.institutionId) {
      throw new HttpError(404, 'NOT_FOUND', 'Department not found');
    }
    const rooms = hooks.listInstitutionRooms ? await hooks.listInstitutionRooms(admin.institutionId) : [];
    if (rooms.some((r) => r.departmentId === deptId)) {
      throw new HttpError(409, 'CONFLICT', 'Cannot delete department while active chairs are running. Archive it instead.');
    }
    await repository.deleteDepartment(deptId);
    return [200, { ok: true }];
  });

  route('GET', '/api/institution/admin/staff', async ({ req }) => {
    const admin = await requireInstitutionAdmin(req);
    const staff = repository ? await repository.listStaffByInstitution(admin.institutionId) : [];
    return [200, { staff }];
  });

  route('POST', '/api/institution/admin/staff', async ({ req }) => {
    requireSameOriginMutation(req);
    const admin = await requireInstitutionAdmin(req);
    const body = parseBody(httpSchemas.createStaff, await readJson(req));
    for (const dId of body.departmentIds) {
      const d = await repository.getDepartmentById(dId);
      if (!d || d.institutionId !== admin.institutionId) {
        throw new HttpError(400, 'INVALID', 'Invalid department mapping for this institution');
      }
    }
    try {
      const member = await repository.createStaff({ institutionId: admin.institutionId, ...body });
      return [201, { staff: member }];
    } catch (err) {
      if (err && err.code === '23505') throw new HttpError(409, 'CONFLICT', 'A staff member with this email already exists.');
      throw err;
    }
  });

  route('PATCH', '/api/institution/admin/staff/([^/]+)', async ({ req, m }) => {
    requireSameOriginMutation(req);
    const admin = await requireInstitutionAdmin(req);
    const staffId = decodeURIComponent(m[1]).trim();
    const existing = await repository.getStaffById(staffId);
    if (!existing || existing.institutionId !== admin.institutionId) {
      throw new HttpError(404, 'NOT_FOUND', 'Staff member not found');
    }
    const patch = parseBody(httpSchemas.updateStaff, await readJson(req));
    if (patch.departmentIds) {
      for (const dId of patch.departmentIds) {
        const d = await repository.getDepartmentById(dId);
        if (!d || d.institutionId !== admin.institutionId) {
          throw new HttpError(400, 'INVALID', 'Invalid department mapping for this institution');
        }
      }
    }
    const updated = await repository.updateStaff(staffId, patch);
    if ((patch.forceSignOut || patch.password || patch.status === 'disabled') && hooks.disconnectInstitutionStaff) {
      hooks.disconnectInstitutionStaff({ staffId });
    } else if (hooks.onInstitutionPolicyUpdated) {
      hooks.onInstitutionPolicyUpdated(admin.institutionId);
    }
    return [200, { staff: updated }];
  });

  route('DELETE', '/api/institution/admin/staff/([^/]+)', async ({ req, m }) => {
    requireSameOriginMutation(req);
    const admin = await requireInstitutionAdmin(req);
    const staffId = decodeURIComponent(m[1]).trim();
    const existing = await repository.getStaffById(staffId);
    if (!existing || existing.institutionId !== admin.institutionId) {
      throw new HttpError(404, 'NOT_FOUND', 'Staff member not found');
    }
    await repository.deleteStaff(staffId);
    if (hooks.disconnectInstitutionStaff) hooks.disconnectInstitutionStaff({ staffId });
    return [200, { ok: true }];
  });

  route('GET', '/api/institution/admin/policies', async ({ req }) => {
    const admin = await requireInstitutionAdmin(req);
    const inst = await repository.getInstitution(admin.institutionId);
    if (!inst) throw new HttpError(404, 'NOT_FOUND', 'Institution not found');
    return [200, { policies: inst.settings }];
  });

  route('PATCH', '/api/institution/admin/policies', async ({ req }) => {
    requireSameOriginMutation(req);
    const admin = await requireInstitutionAdmin(req);
    const patch = parseBody(httpSchemas.updateFloorPolicies, await readJson(req));
    const updated = await repository.updateInstitution(admin.institutionId, { settings: patch });
    if (!updated) throw new HttpError(404, 'NOT_FOUND', 'Institution not found');
    if (hooks.onInstitutionPolicyUpdated) hooks.onInstitutionPolicyUpdated(admin.institutionId);
    return [200, { policies: updated.settings }];
  });

  // ------------------------------- senior staff ------------------------------------
  async function requireInstitutionStaff(req) {
    if (!staffAuth) throw new HttpError(404, 'NOT_FOUND', 'Not found');
    const session = await staffAuth.verifySessionCookie(req.headers.cookie);
    if (!session) throw new HttpError(401, 'UNAUTHORIZED', 'Senior staff authentication required');
    return session;
  }

  route('POST', '/api/institution/staff/login', async ({ req, res, ip }) => {
    if (!staffAuth) throw new HttpError(404, 'NOT_FOUND', 'Not found');
    await rateLimit('institutionLogin', ip, res);
    const { institutionId, email, password } = parseBody(httpSchemas.staffLogin, await readJson(req));
    const verified = await staffAuth.authenticate({ institutionId, email, password });
    if (!verified) {
      audit.record({ event: 'staff_login_failed', role: 'institution-staff', ip, meta: { institutionId } });
      throw new HttpError(401, 'UNAUTHORIZED', 'Invalid staff credentials');
    }
    const { token, expiresAt } = staffAuth.signSession(verified);
    res.setHeader('Set-Cookie', staffAuth.buildSetCookieHeader(token));
    audit.record({ event: 'staff_login', actorId: verified.email, role: 'institution-staff', ip, meta: { institutionId: verified.institutionId } });
    return [200, { ...verified, expiresAt }];
  });

  route('POST', '/api/institution/staff/logout', async ({ res }) => {
    if (staffAuth) res.setHeader('Set-Cookie', staffAuth.buildClearCookieHeader());
    return [200, { ok: true }];
  });

  route('GET', '/api/institution/staff/me', async ({ req }) => {
    const staff = await requireInstitutionStaff(req);
    const inst = repository ? await repository.getInstitution(staff.institutionId) : null;
    const allDepts = repository ? await repository.listDepartments(staff.institutionId) : [];
    const visibleDepts = staff.canViewAllDepartments
      ? allDepts
      : allDepts.filter((d) => staff.departmentIds.includes(d.id));
    return [
      200,
      {
        ...staff,
        departments: visibleDepts,
        policies: inst?.settings || {},
      },
    ];
  });

  route('GET', '/api/institution/staff/chairs', async ({ req }) => {
    const staff = await requireInstitutionStaff(req);
    const data = hooks.listStaffChairs ? await hooks.listStaffChairs(staff) : { chairs: [], onlineStaff: [] };
    return [200, { institutionId: staff.institutionId, ...data }];
  });

  route('POST', '/api/institution/staff/rooms/([^/]+)/join-token', async ({ req, m }) => {
    const staff = await requireInstitutionStaff(req);
    const roomId = paramRoom(m[1]);
    const body = parseBody(httpSchemas.staffJoinToken, await readJson(req).catch(() => ({})));
    const room = await store.getRoom(roomId);
    if (!room || room.endedAt || !room.institutionId || room.institutionId !== staff.institutionId) {
      throw new HttpError(403, 'FORBIDDEN', 'Access denied for this chair');
    }
    const inst = await repository.getInstitution(staff.institutionId);
    if (!inst || inst.status !== 'active') {
      throw new HttpError(403, 'INSTITUTION_SUSPENDED', 'Institution is suspended');
    }
    const fullStaff = await repository.getStaffById(staff.staffId);
    if (!repository.canStaffViewDepartment(fullStaff, inst, room.departmentId)) {
      throw new HttpError(403, 'DEPARTMENT_LOCKED', 'This chair belongs to a restricted department.');
    }
    if (hooks.validateStaffJoinToken) {
      const check = await hooks.validateStaffJoinToken(roomId, staff, body.approvalId);
      if (!check.ok) {
        throw new HttpError(check.status || 409, check.code || 'CHAIR_OCCUPIED', check.message || 'Chair is currently occupied');
      }
    }
    const re = await store.getRoomEpoch(roomId);
    const sub = `staff-${staff.staffId}`;
    const { token, expiresAt } = await tokens.signRoom({
      roomId,
      role: 'senior-doctor',
      name: staff.fullName,
      sub,
      re,
    });
    return [200, { token, role: 'senior-doctor', roomId, expiresAt }];
  });

  // ------------------------------- superadmin --------------------------------------
  function requireSuperadmin(req, { mutating = false } = {}) {
    if (!superadminAuth || !repository) throw new HttpError(404, 'NOT_FOUND', 'Not found');
    if (mutating && !superadminAuth.verifySameOrigin(req)) {
      throw new HttpError(403, 'FORBIDDEN_ORIGIN', 'Cross-origin mutation rejected');
    }
    const sa = superadminAuth.verifySessionCookie(req.headers.cookie);
    if (!sa) throw new HttpError(401, 'UNAUTHORIZED', 'Superadmin authentication required');
    return sa;
  }

  route('POST', '/api/superadmin/login', async ({ req, res, ip }) => {
    if (!superadminAuth || !repository) throw new HttpError(404, 'NOT_FOUND', 'Not found');
    if (!superadminAuth.verifySameOrigin(req)) throw new HttpError(403, 'FORBIDDEN_ORIGIN', 'Origin not allowed');
    await rateLimit('superadminLogin', ip, res);
    const { email, password } = parseBody(httpSchemas.superadminLogin, await readJson(req));
    const verified = superadminAuth.authenticate({ email, password });
    if (!verified) {
      await repository.recordSuperadminAudit({ actorEmail: email, action: 'superadmin_login_failed', targetType: 'superadmin', ipHash: audit.hashIp(ip) });
      throw new HttpError(401, 'UNAUTHORIZED', 'Invalid superadmin credentials');
    }
    const { token, expiresAt } = superadminAuth.signSession(verified);
    res.setHeader('Set-Cookie', superadminAuth.buildSetCookieHeader(token));
    await repository.recordSuperadminAudit({ actorEmail: verified.email, action: 'superadmin_login', targetType: 'superadmin', ipHash: audit.hashIp(ip) });
    return [200, { email: verified.email, role: 'superadmin', expiresAt }];
  });

  route('POST', '/api/superadmin/logout', async ({ req, res }) => {
    if (superadminAuth && !superadminAuth.verifySameOrigin(req)) throw new HttpError(403, 'FORBIDDEN_ORIGIN', 'Origin not allowed');
    if (superadminAuth) res.setHeader('Set-Cookie', superadminAuth.buildClearCookieHeader());
    return [200, { ok: true }];
  });

  route('GET', '/api/superadmin/me', async ({ req }) => {
    const sa = requireSuperadmin(req);
    return [200, { email: sa.email, role: 'superadmin' }];
  });

  route('GET', '/api/superadmin/overview', async ({ req }) => {
    requireSuperadmin(req);
    const [institutions, recentSessions, sessionsLast7d] = await Promise.all([
      repository.listInstitutions(),
      repository.listRecentSessionLogs(10),
      repository.countSessionsLast7Days(),
    ]);
    const live = hooks.getLiveStats ? hooks.getLiveStats() : { totalInstitutionalChairs: 0, perInstitutionChairs: {}, activeMonitors: 0 };
    return [
      200,
      {
        kpis: {
          totalInstitutions: institutions.length,
          activeInstitutions: institutions.filter((i) => i.status === 'active').length,
          suspendedInstitutions: institutions.filter((i) => i.status === 'suspended').length,
          liveChairsNow: live.totalInstitutionalChairs,
          activeMonitors: live.activeMonitors,
          sessionsLast7d,
        },
        perInstitution: institutions.map((i) => ({
          id: i.id,
          name: i.name,
          status: i.status,
          liveChairs: live.perInstitutionChairs[i.id] || 0,
        })),
        recentSessions,
      },
    ];
  });

  route('GET', '/api/superadmin/institutions', async ({ req }) => {
    requireSuperadmin(req);
    const institutions = await repository.listInstitutions();
    const live = hooks.getLiveStats ? hooks.getLiveStats() : { perInstitutionChairs: {} };
    const enriched = await Promise.all(
      institutions.map(async (inst) => ({
        ...inst,
        adminCount: (await repository.listAdminsByInstitution(inst.id)).length,
        liveChairs: live.perInstitutionChairs[inst.id] || 0,
      }))
    );
    return [200, { institutions: enriched }];
  });

  route('POST', '/api/superadmin/institutions', async ({ req, ip }) => {
    const sa = requireSuperadmin(req, { mutating: true });
    const body = parseBody(httpSchemas.createInstitution, await readJson(req));
    try {
      const created = await repository.createInstitution(body);
      await repository.recordSuperadminAudit({
        actorEmail: sa.email,
        action: 'institution_created',
        targetType: 'institution',
        targetId: created.id,
        metadata: { name: created.name },
        ipHash: audit.hashIp(ip),
      });
      return [201, { institution: created }];
    } catch (err) {
      if (err && err.code === '23505') throw new HttpError(409, 'CONFLICT', 'An institution with this slug already exists.');
      throw err;
    }
  });

  route('PATCH', '/api/superadmin/institutions/([^/]+)', async ({ req, ip, m }) => {
    const sa = requireSuperadmin(req, { mutating: true });
    const id = decodeURIComponent(m[1]).trim().toLowerCase();
    const patch = parseBody(httpSchemas.updateInstitution, await readJson(req));
    const updated = await repository.updateInstitution(id, patch);
    if (!updated) throw new HttpError(404, 'NOT_FOUND', 'Institution not found');
    if (patch.status === 'suspended') {
      if (hooks.disconnectInstitutionAdmins) hooks.disconnectInstitutionAdmins({ institutionId: id });
      if (hooks.disconnectInstitutionStaff) hooks.disconnectInstitutionStaff({ institutionId: id });
    }
    if (hooks.notifyPreviewDemand) hooks.notifyPreviewDemand(id);
    if (hooks.onInstitutionPolicyUpdated) hooks.onInstitutionPolicyUpdated(id);
    await repository.recordSuperadminAudit({
      actorEmail: sa.email,
      action: patch.status ? `institution_${patch.status}` : 'institution_updated',
      targetType: 'institution',
      targetId: id,
      metadata: { fields: Object.keys(patch) },
      ipHash: audit.hashIp(ip),
    });
    return [200, { institution: updated }];
  });

  route('DELETE', '/api/superadmin/institutions/([^/]+)', async ({ req, ip, m }) => {
    const sa = requireSuperadmin(req, { mutating: true });
    const id = decodeURIComponent(m[1]).trim().toLowerCase();
    const live = hooks.getLiveStats ? hooks.getLiveStats() : { perInstitutionChairs: {} };
    if ((live.perInstitutionChairs[id] || 0) > 0) {
      throw new HttpError(409, 'CONFLICT', 'Cannot delete institution while live consultation chairs are active. Suspend it or wait for chairs to end.');
    }
    const deleted = await repository.deleteInstitution(id);
    if (!deleted) throw new HttpError(404, 'NOT_FOUND', 'Institution not found');
    if (hooks.disconnectInstitutionAdmins) hooks.disconnectInstitutionAdmins({ institutionId: id });
    if (hooks.disconnectInstitutionStaff) hooks.disconnectInstitutionStaff({ institutionId: id });
    await repository.recordSuperadminAudit({
      actorEmail: sa.email,
      action: 'institution_deleted',
      targetType: 'institution',
      targetId: id,
      ipHash: audit.hashIp(ip),
    });
    return [200, { ok: true }];
  });

  route('GET', '/api/superadmin/institutions/([^/]+)/admins', async ({ req, m }) => {
    requireSuperadmin(req);
    const id = decodeURIComponent(m[1]).trim().toLowerCase();
    const inst = await repository.getInstitution(id);
    if (!inst) throw new HttpError(404, 'NOT_FOUND', 'Institution not found');
    const admins = await repository.listAdminsByInstitution(id);
    return [200, { admins }];
  });

  route('POST', '/api/superadmin/institutions/([^/]+)/admins', async ({ req, ip, m }) => {
    const sa = requireSuperadmin(req, { mutating: true });
    const id = decodeURIComponent(m[1]).trim().toLowerCase();
    const inst = await repository.getInstitution(id);
    if (!inst) throw new HttpError(404, 'NOT_FOUND', 'Institution not found');
    const body = parseBody(httpSchemas.createAdmin, await readJson(req));
    try {
      const admin = await repository.createAdmin({ institutionId: id, ...body });
      await repository.recordSuperadminAudit({
        actorEmail: sa.email,
        action: 'admin_created',
        targetType: 'institution_admin',
        targetId: admin.id,
        metadata: { institutionId: id, email: admin.email, roleLabel: admin.roleLabel },
        ipHash: audit.hashIp(ip),
      });
      return [201, { admin }];
    } catch (err) {
      if (err && err.code === '23505') throw new HttpError(409, 'CONFLICT', 'An admin with this email already exists for this institution.');
      throw err;
    }
  });

  route('PATCH', '/api/superadmin/admins/([^/]+)', async ({ req, ip, m }) => {
    const sa = requireSuperadmin(req, { mutating: true });
    const adminId = decodeURIComponent(m[1]).trim();
    const patch = parseBody(httpSchemas.updateAdmin, await readJson(req));
    const updated = await repository.updateAdmin(adminId, patch);
    if (!updated) throw new HttpError(404, 'NOT_FOUND', 'Admin account not found');
    if ((patch.forceSignOut || patch.password || patch.status === 'disabled') && hooks.disconnectInstitutionAdmins) {
      hooks.disconnectInstitutionAdmins({ adminId });
    }
    const action = patch.password
      ? 'admin_password_reset'
      : patch.forceSignOut
      ? 'admin_force_signout'
      : patch.status
      ? `admin_${patch.status}`
      : 'admin_updated';
    await repository.recordSuperadminAudit({
      actorEmail: sa.email,
      action,
      targetType: 'institution_admin',
      targetId: adminId,
      metadata: { institutionId: updated.institutionId, email: updated.email },
      ipHash: audit.hashIp(ip),
    });
    return [200, { admin: updated }];
  });

  route('DELETE', '/api/superadmin/admins/([^/]+)', async ({ req, ip, m }) => {
    const sa = requireSuperadmin(req, { mutating: true });
    const adminId = decodeURIComponent(m[1]).trim();
    const existing = await repository.getAdminById(adminId);
    if (!existing) throw new HttpError(404, 'NOT_FOUND', 'Admin account not found');
    await repository.deleteAdmin(adminId);
    if (hooks.disconnectInstitutionAdmins) hooks.disconnectInstitutionAdmins({ adminId });
    await repository.recordSuperadminAudit({
      actorEmail: sa.email,
      action: 'admin_deleted',
      targetType: 'institution_admin',
      targetId: adminId,
      metadata: { institutionId: existing.institutionId, email: existing.email },
      ipHash: audit.hashIp(ip),
    });
    return [200, { ok: true }];
  });

  route('GET', '/api/superadmin/institutions/([^/]+)/departments', async ({ req, m }) => {
    requireSuperadmin(req);
    const id = decodeURIComponent(m[1]).trim().toLowerCase();
    const inst = await repository.getInstitution(id);
    if (!inst) throw new HttpError(404, 'NOT_FOUND', 'Institution not found');
    const departments = await repository.listDepartments(id, { includeArchived: true });
    return [200, { departments }];
  });

  route('GET', '/api/superadmin/institutions/([^/]+)/staff', async ({ req, m }) => {
    requireSuperadmin(req);
    const id = decodeURIComponent(m[1]).trim().toLowerCase();
    const inst = await repository.getInstitution(id);
    if (!inst) throw new HttpError(404, 'NOT_FOUND', 'Institution not found');
    const staff = await repository.listStaffByInstitution(id);
    return [200, { staff }];
  });

  route('GET', '/api/superadmin/config', async ({ req }) => {
    requireSuperadmin(req);
    return [200, { config: await repository.getPlatformConfig() }];
  });

  route('PATCH', '/api/superadmin/config', async ({ req, ip }) => {
    const sa = requireSuperadmin(req, { mutating: true });
    const patch = parseBody(httpSchemas.updatePlatformConfig, await readJson(req));
    const updated = await repository.updatePlatformConfig(patch, sa.email);
    await repository.recordSuperadminAudit({
      actorEmail: sa.email,
      action: 'platform_config_updated',
      targetType: 'platform_config',
      targetId: 'global',
      metadata: { keys: Object.keys(patch) },
      ipHash: audit.hashIp(ip),
    });
    return [200, { config: updated }];
  });

  route('GET', '/api/superadmin/audit-logs', async ({ req }) => {
    requireSuperadmin(req);
    const q = new URL(req.url, 'http://x').searchParams;
    const action = q.get('action') || undefined;
    const targetType = q.get('targetType') || undefined;
    const limit = Math.min(100, Math.max(1, Number(q.get('limit') || 50) || 50));
    const offset = Math.max(0, Number(q.get('offset') || 0) || 0);
    return [200, await repository.listSuperadminAuditLogs({ action, targetType, limit, offset })];
  });

  route('GET', '/api/health', async () => {
    const checks = await healthChecks();
    const down = Object.values(checks).includes('down');
    const critical = checks.redis === 'down' || checks.postgres === 'down';
    return [critical ? 503 : 200, { status: down ? 'degraded' : 'ok', checks }];
  });

  // ------------------------------- dispatcher -------------------------------
  function applyCors(req, res) {
    const origin = req.headers.origin;
    if (!origin) return true;
    if (!config.isOriginAllowed(origin)) return false;
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    return true;
  }

  async function handle(req, res) {
    const pathname = (req.url || '/').split('?')[0];
    if (pathname !== '/api' && !pathname.startsWith('/api/')) return false;
    const started = Date.now();
    res[START] = process.hrtime.bigint();
    const ip = clientIp(req);
    let routeLabel = 'unmatched';
    const finish = () => {
      if (!metrics) return;
      metrics.httpRequests.inc([routeLabel, req.method, String(res.statusCode)]);
      metrics.httpDuration.observe([routeLabel], Number(process.hrtime.bigint() - res[START]) / 1e6);
    };
    res.once('close', finish);
    try {
      if (!applyCors(req, res)) throw new HttpError(403, 'FORBIDDEN_ORIGIN', 'Origin not allowed');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return true;
      }
      await rateLimit('general', ip, res);
      const clean = pathname.length > 5 ? pathname.replace(/\/+$/, '') : pathname;
      let matched = false;
      for (const r of routes) {
        const m = r.re.exec(clean);
        if (!m) continue;
        matched = true;
        if (r.method !== req.method) continue;
        routeLabel = r.label;
        const out = await r.fn({ req, res, ip, m });
        if (out === HANDLED) return true;
        await send(req, res, out[0], out[1]);
        log.debug({ method: req.method, path: clean, status: out[0], latencyMs: Date.now() - started }, 'http');
        return true;
      }
      throw matched ? new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed') : new HttpError(404, 'NOT_FOUND', 'Not found');
    } catch (err) {
      if (err instanceof HttpError) {
        if (err.status >= 500) log.error({ err: err.message }, 'http error');
        await send(req, res, err.status, { error: { code: err.code, message: err.message } });
      } else {
        log.error({ err: err && err.stack }, 'unhandled http error');
        await send(req, res, 500, { error: { code: 'INTERNAL', message: 'Internal error' } });
      }
      return true;
    }
  }

  return { handle, clientIp, generateRoomId };
}

module.exports = { createHttpApi, generateRoomId };
