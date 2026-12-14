// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import { io as ioc } from 'socket.io-client';
import { startApp, http, once, closeAll, joinAs } from './helpers.mjs';

const require = createRequire(import.meta.url);
const { createSuperadminAuth, DEV_FALLBACK_EMAIL, DEV_FALLBACK_PASSWORD } = require('../../server/superadmin-auth');
const { createDbClient } = require('../../server/db/client');

let ctx, call;
beforeEach(async () => {
  ctx = await startApp();
  call = http(ctx.url);
});
afterEach(async () => {
  closeAll();
  await ctx.app.close();
});

async function loginSuperadmin() {
  const res = await call('POST', '/api/superadmin/login', {
    body: { email: DEV_FALLBACK_EMAIL, password: DEV_FALLBACK_PASSWORD },
  });
  const setCookie = res.headers.get('set-cookie') || '';
  return { res, cookiePair: setCookie.split(';')[0] };
}

async function loginInstAdmin(institutionId, email, password) {
  const res = await call('POST', '/api/institution/login', {
    body: { institutionId, email, password },
  });
  const setCookie = res.headers.get('set-cookie') || '';
  return { res, cookiePair: setCookie.split(';')[0] };
}

function connectAdminSocket(url, cookiePair) {
  return new Promise((resolve, reject) => {
    const s = ioc(url, { transports: ['websocket'], extraHeaders: { cookie: cookiePair } });
    const t = setTimeout(() => { s.disconnect(); reject(new Error('socket timeout')); }, 3000);
    s.on('connect', () => { clearTimeout(t); resolve(s); });
    s.on('connect_error', (e) => { clearTimeout(t); reject(e); });
  });
}

describe('Neon DB client queryWithRetry semantics', () => {
  it('retries pre-execution wake errors (57P03) on writes, but only retries network timeouts when idempotent', async () => {
    let calls = 0;
    const fakePool = {
      on: () => {},
      end: async () => {},
      query: async () => {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error('the database system is starting up'), { code: '57P03' });
        return { rows: [{ ok: true }] };
      },
    };
    const origEnv = process.env.TEST_USE_NEON;
    process.env.TEST_USE_NEON = '1';
    try {
      const db = createDbClient({
        config: { env: 'test', databaseUrl: 'postgres://user:pass@ep-test.neon.tech/neondb' },
        Pool: function () { return fakePool; },
      });
      const res = await db.queryWithRetry('INSERT INTO x VALUES (1)', [], { idempotent: false });
      expect(res.rows[0].ok).toBe(true);
      expect(calls).toBe(2);

      // Non-idempotent write must NOT retry ETIMEDOUT
      calls = 0;
      fakePool.query = async () => {
        calls += 1;
        throw Object.assign(new Error('network timeout'), { code: 'ETIMEDOUT' });
      };
      await expect(db.queryWithRetry('INSERT INTO x VALUES (2)', [], { idempotent: false })).rejects.toThrow('network timeout');
      expect(calls).toBe(1);

      // Idempotent read DOES retry ETIMEDOUT
      calls = 0;
      fakePool.query = async () => {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error('network timeout'), { code: 'ETIMEDOUT' });
        return { rows: [{ ok: true }] };
      };
      const res2 = await db.queryWithRetry('SELECT 1', [], { idempotent: true });
      expect(res2.rows[0].ok).toBe(true);
      expect(calls).toBe(2);
      await db.close();
    } finally {
      if (origEnv === undefined) delete process.env.TEST_USE_NEON;
      else process.env.TEST_USE_NEON = origEnv;
    }
  });
});

describe('Superadmin auth, CSRF & rate limiting', () => {
  it('fails closed in production when superadmin env vars are missing', () => {
    const auth = createSuperadminAuth({
      config: { isProd: true, superadminSessionSecret: 'x'.repeat(40), superadmin: { email: null, password: null, passwordHash: null }, appUrl: 'https://example.com', isOriginAllowed: () => true },
    });
    expect(auth.authenticate({ email: DEV_FALLBACK_EMAIL, password: DEV_FALLBACK_PASSWORD })).toBeNull();
  });

  it('rejects cross-origin mutations and enforces login rate limit (5 / 15m)', async () => {
    const { res, cookiePair } = await loginSuperadmin();
    expect(res.status).toBe(200);

    const csrfRes = await call('POST', '/api/superadmin/institutions', {
      headers: { cookie: cookiePair, origin: 'https://evil.example.com' },
      body: { id: 'bad-college', name: 'Bad College' },
    });
    expect(csrfRes.status).toBe(403);

    // Exhaust 5 login attempts
    for (let i = 0; i < 4; i++) {
      await call('POST', '/api/superadmin/login', { body: { email: DEV_FALLBACK_EMAIL, password: 'wrong' } });
    }
    const sixth = await call('POST', '/api/superadmin/login', { body: { email: DEV_FALLBACK_EMAIL, password: 'wrong' } });
    expect(sixth.status).toBe(429);
  });
});

describe('Institution CRUD, Multi-Admin, Instant Revocation & Guardrails', () => {
  it('creates an institution + admin, enforces maxActiveRooms, revokes tokens & disconnects live sockets on suspend/reset', async () => {
    const { cookiePair: saCookie } = await loginSuperadmin();

    // Create Saveetha Dental College with maxActiveRooms: 1
    const createInst = await call('POST', '/api/superadmin/institutions', {
      headers: { cookie: saCookie },
      body: {
        id: 'saveetha-dental',
        name: 'Saveetha Dental College',
        departments: ['Prosthodontics', 'Endodontics'],
        settings: { maxActiveRooms: 1, observerAudioAllowed: false },
      },
    });
    expect(createInst.status).toBe(201);

    // Public list includes Saveetha alongside Vinayaka
    const pub = await call('GET', '/api/institutions');
    expect(pub.status).toBe(200);
    expect(pub.json.institutions.map((i) => i.id)).toContain('saveetha-dental');

    // Add admin (password < 10 chars rejected, >= 10 chars accepted, no passwordHash in response)
    const weakAdmin = await call('POST', '/api/superadmin/institutions/saveetha-dental/admins', {
      headers: { cookie: saCookie },
      body: { fullName: 'Dr. Dean', email: 'dean@saveetha.edu', roleLabel: 'Dean', password: 'short' },
    });
    expect(weakAdmin.status).toBe(400);

    const addAdmin = await call('POST', '/api/superadmin/institutions/saveetha-dental/admins', {
      headers: { cookie: saCookie },
      body: { fullName: 'Dr. Dean', email: 'dean@saveetha.edu', roleLabel: 'Dean', password: 'SaveethaDean2026!' },
    });
    expect(addAdmin.status).toBe(201);
    const adminId = addAdmin.json.admin.id;
    expect(addAdmin.json.admin.passwordHash).toBeUndefined();

    // Admin list never returns passwordHash
    const adminList = await call('GET', '/api/superadmin/institutions/saveetha-dental/admins', { headers: { cookie: saCookie } });
    expect(adminList.json.admins[0].passwordHash).toBeUndefined();

    // Admin logs in & connects to CCTV wall
    const { res: admRes, cookiePair: admCookie } = await loginInstAdmin('saveetha-dental', 'dean@saveetha.edu', 'SaveethaDean2026!');
    expect(admRes.status).toBe(200);
    const admSock = await connectAdminSocket(ctx.url, admCookie);
    admSock.emit('institution-wall-join', {});

    // Create 1 active room -> succeeds; 2nd room -> 429 CHAIR_LIMIT_REACHED
    const r1 = await call('POST', '/api/rooms', { body: { name: 'Dr. One', institutionId: 'saveetha-dental' } });
    expect(r1.status).toBe(201);
    const j1 = await joinAs(ctx.url, r1.json.roomId, r1.json.token);

    const r2 = await call('POST', '/api/rooms', { body: { name: 'Dr. Two', institutionId: 'saveetha-dental' } });
    expect(r2.status).toBe(429);

    // Guarded delete returns 409 Conflict while live chair is active
    const delBusy = await call('DELETE', '/api/superadmin/institutions/saveetha-dental', { headers: { cookie: saCookie } });
    expect(delBusy.status).toBe(409);

    // Resetting admin password bumps tokenVersion -> old cookie immediately 401 & live socket receives REVOKED
    const revokedP = once(admSock, 'observer-error');
    const resetRes = await call('PATCH', `/api/superadmin/admins/${adminId}`, {
      headers: { cookie: saCookie },
      body: { password: 'NewSaveethaPass2026!' },
    });
    expect(resetRes.status).toBe(200);
    expect((await revokedP).code).toBe('REVOKED');

    const meAfterReset = await call('GET', '/api/institution/me', { headers: { cookie: admCookie } });
    expect(meAfterReset.status).toBe(401);

    // Suspending institution blocks new rooms (403) and removes from public /api/institutions
    const susp = await call('PATCH', '/api/superadmin/institutions/saveetha-dental', {
      headers: { cookie: saCookie },
      body: { status: 'suspended' },
    });
    expect(susp.status).toBe(200);
    const r3 = await call('POST', '/api/rooms', { body: { name: 'Dr. Three', institutionId: 'saveetha-dental' } });
    expect(r3.status).toBe(403);
    const pubAfter = await call('GET', '/api/institutions');
    expect(pubAfter.json.institutions.map((i) => i.id)).not.toContain('saveetha-dental');

    // Audit logs recorded every action
    const logs = await call('GET', '/api/superadmin/audit-logs', { headers: { cookie: saCookie } });
    expect(logs.status).toBe(200);
    expect(logs.json.logs.map((l) => l.action)).toEqual(
      expect.arrayContaining(['institution_created', 'admin_created', 'admin_password_reset', 'institution_suspended'])
    );

    j1.sock.disconnect();
    admSock.disconnect();
  });
});
