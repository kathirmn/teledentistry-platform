'use strict';
const crypto = require('crypto');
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
function createHttpApi({ config, store, tokens, ice, audit, logger, limiters, healthChecks, hooks = {} }) {
  const log = logger.child({ component: 'http' });

  function clientIp(req) {
    const sock = req.socket && req.socket.remoteAddress;
    if (!config.trustProxy) return sock || 'unknown';
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!xff.length) return sock || 'unknown';
    return xff[Math.max(0, xff.length - config.trustProxyHops)] || sock || 'unknown';
  }

  function send(res, status, body, extra = {}) {
    if (res.headersSent) return;
    const payload = body === undefined ? '' : JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extra,
    });
    res.end(payload);
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      const ct = String(req.headers['content-type'] || '');
      const len = Number(req.headers['content-length'] || 0);
      if (len > BODY_LIMIT) return reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Body too large'));
      let size = 0;
      const chunks = [];
      let done = false;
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
      req.on('error', (e) => !done && ((done = true), reject(e)));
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
    if (claims.role === 'mobile-cam' && (claims.pe ?? 0) !== (await store.getPairingEpoch(claims.roomId))) {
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
  const route = (method, pattern, fn) => routes.push({ method, re: new RegExp(`^${pattern}$`), fn });

  route('POST', '/api/rooms', async ({ req, res, ip }) => {
    await rateLimit('create', ip, res);
    const { name } = parseBody(httpSchemas.createRoom, await readJson(req));
    let roomId;
    for (let i = 0; i < 8; i++) {
      const cand = generateRoomId();
      if (!(await store.getRoom(cand))) {
        roomId = cand;
        break;
      }
    }
    if (!roomId) throw new HttpError(503, 'UNAVAILABLE', 'Could not allocate room id');
    await store.ensureRoom(roomId);
    const sub = tokens.newParticipantId();
    const { token, expiresAt } = await tokens.signRoom({ roomId, role: 'junior-dentist', name, sub });
    const invite = await tokens.signInvite({ roomId });
    audit.record({ event: 'session_created', roomId, actorId: sub, role: 'junior-dentist', ip });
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
    await store.ensureRoom(roomId);
    const sub = tokens.newParticipantId();
    const { token, expiresAt } = await tokens.signRoom({ roomId, role: 'senior-doctor', name, sub });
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
    const epoch = await store.getPairingEpoch(roomId);
    if (claims.pe !== epoch) throw new HttpError(401, 'REVOKED', 'Pairing token was revoked');
    const first = await store.consumeJti(roomId, claims.jti, config.tokenTtlSeconds.pairing + 60);
    if (!first) throw new HttpError(401, 'UNAUTHORIZED', 'Pairing token already used');
    const sub = `m-${crypto.randomUUID()}`;
    const { token, expiresAt } = await tokens.signRoom({ roomId, role: 'mobile-cam', name: 'Mobile Camera', sub, pe: epoch });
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
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    return true;
  }

  async function handle(req, res) {
    const pathname = (req.url || '/').split('?')[0];
    if (pathname !== '/api' && !pathname.startsWith('/api/')) return false;
    const started = Date.now();
    const ip = clientIp(req);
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
        const [status, body] = await r.fn({ req, res, ip, m });
        send(res, status, body);
        log.debug({ method: req.method, path: clean, status, latencyMs: Date.now() - started }, 'http');
        return true;
      }
      throw matched ? new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed') : new HttpError(404, 'NOT_FOUND', 'Not found');
    } catch (err) {
      if (err instanceof HttpError) {
        if (err.status >= 500) log.error({ err: err.message }, 'http error');
        send(res, err.status, { error: { code: err.code, message: err.message } });
      } else {
        log.error({ err: err && err.stack }, 'unhandled http error');
        send(res, 500, { error: { code: 'INTERNAL', message: 'Internal error' } });
      }
      return true;
    }
  }

  return { handle, clientIp, generateRoomId };
}

module.exports = { createHttpApi, generateRoomId };
