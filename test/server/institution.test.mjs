// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import { io as ioc } from 'socket.io-client';
import { startApp, http, joinAs, once, expectNone, closeAll } from './helpers.mjs';

const require = createRequire(import.meta.url);
const { createInstitutionAuth, DEV_FALLBACK_EMAIL, DEV_FALLBACK_PASSWORD } = require('../../server/institution-auth');
const { createRepository } = require('../../server/db/repository');
const { isValidInstitutionId } = require('../../server/institutions');

let ctx, call;
beforeEach(async () => {
  ctx = await startApp();
  call = http(ctx.url);
});
afterEach(async () => {
  closeAll();
  await ctx.app.close();
});

async function loginAdmin(email = DEV_FALLBACK_EMAIL, password = DEV_FALLBACK_PASSWORD, institutionId = 'vinayaka-missions') {
  const res = await call('POST', '/api/institution/login', {
    body: { institutionId, email, password },
  });
  const setCookie = res.headers.get('set-cookie') || '';
  const cookiePair = setCookie.split(';')[0];
  return { res, cookiePair };
}

function connectAdminSocket(url, cookiePair) {
  return new Promise((resolve, reject) => {
    const s = ioc(url, {
      transports: ['websocket'],
      extraHeaders: { cookie: cookiePair },
    });
    const t = setTimeout(() => { s.disconnect(); reject(new Error('admin socket connect timeout')); }, 3000);
    s.on('connect', () => { clearTimeout(t); resolve(s); });
    s.on('connect_error', (e) => { clearTimeout(t); reject(e); });
  });
}

describe('Institution registry & auth', () => {
  it('validates institution IDs and rejects unknown institutions on room creation', async () => {
    expect(isValidInstitutionId('vinayaka-missions')).toBe(true);
    expect(isValidInstitutionId('unknown-college')).toBe(false);

    const bad = await call('POST', '/api/rooms', { body: { name: 'Dr. Test', institutionId: 'unknown-college' } });
    expect(bad.status).toBe(400);
  });

  it('fails closed in production when no institution admin credentials are configured', async () => {
    const cfg = { isProd: true, institutionSessionSecret: 's'.repeat(40), institutionAdmins: [] };
    const repository = createRepository({ dbClient: null, config: cfg });
    const auth = createInstitutionAuth({ config: cfg, repository });
    expect(await auth.authenticate({ institutionId: 'vinayaka-missions', email: DEV_FALLBACK_EMAIL, password: DEV_FALLBACK_PASSWORD })).toBeNull();
  });

  it('authenticates with scrypt + timingSafeEqual and rejects tampered cookies', async () => {
    const { res, cookiePair } = await loginAdmin();
    expect(res.status).toBe(200);
    expect(res.json.institutionId).toBe('vinayaka-missions');
    expect(cookiePair).toContain('td_inst_session=');

    const me = await call('GET', '/api/institution/me', { headers: { cookie: cookiePair } });
    expect(me.status).toBe(200);
    expect(me.json.email).toBe(DEV_FALLBACK_EMAIL);

    const tampered = await call('GET', '/api/institution/me', { headers: { cookie: cookiePair + 'x' } });
    expect(tampered.status).toBe(401);

    const badPw = await loginAdmin(DEV_FALLBACK_EMAIL, 'wrong-password');
    expect(badPw.res.status).toBe(401);
  });
});

describe('Multi-tenant isolation, preview gating & stealth observer enforcement', () => {
  it('isolates normal rooms from institutional admin list, preview frames, and observation', async () => {
    const normal = await call('POST', '/api/rooms', { body: { name: 'Normal Junior' } });
    expect(normal.status).toBe(201);

    const inst = await call('POST', '/api/rooms', {
      body: { name: 'Inst Junior', institutionId: 'vinayaka-missions', departmentLabel: 'Endodontics · Chair 2' },
    });
    expect(inst.status).toBe(201);

    const { cookiePair } = await loginAdmin();
    const list = await call('GET', '/api/institution/rooms', { headers: { cookie: cookiePair } });
    expect(list.status).toBe(200);
    expect(list.json.rooms.map((r) => r.roomId)).toEqual([inst.json.roomId]);
    expect(list.json.rooms[0].departmentLabel).toBe('Endodontics · Chair 2');

    // Admin socket trying to observe normal room is rejected with FORBIDDEN
    const adminSock = await connectAdminSocket(ctx.url, cookiePair);
    const errP = once(adminSock, 'observer-error');
    adminSock.emit('institution-observe-room', { roomId: normal.json.roomId });
    const err = await errP;
    expect(err.code).toBe('FORBIDDEN');
    adminSock.disconnect();
  });

  it('gates preview demand on wall watchers and rejects observer mutation events', async () => {
    const inst = await call('POST', '/api/rooms', {
      body: { name: 'Inst Junior', institutionId: 'vinayaka-missions', departmentLabel: 'Chair 1' },
    });
    const roomId = inst.json.roomId;
    const junior = await joinAs(ctx.url, roomId, inst.json.token);
    expect(junior.state.institutionId).toBe('vinayaka-missions');
    expect(junior.state.previewActive).toBe(false);

    const { cookiePair } = await loginAdmin();
    const adminSock = await connectAdminSocket(ctx.url, cookiePair);

    const demandOn = once(junior.sock, 'institution-preview-demand');
    adminSock.emit('institution-wall-join', {});
    expect((await demandOn).active).toBe(true);

    // Preview frame delivered to wall watcher
    const previewP = once(adminSock, 'institution-room-preview');
    junior.sock.emit('institution-preview-frame', {
      dataUrl: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
      feedType: 'intraoral',
      width: 320,
      height: 180,
      capturedAt: Date.now(),
    });
    const previewEv = await previewP;
    expect(previewEv.roomId).toBe(roomId);

    // Observer joins room: junior receives observer-start, NOT peer-joined
    const obsStartP = once(junior.sock, 'observer-start');
    const obsStateP = once(adminSock, 'observer-room-state');
    const noPeerJoin = expectNone(junior.sock, 'peer-joined', 200);
    adminSock.emit('institution-observe-room', { roomId });
    const [obsStart, obsState] = await Promise.all([obsStartP, obsStateP, noPeerJoin]);
    expect(obsStart.observerId).toBe(adminSock.id);
    expect(obsState.roomId).toBe(roomId);

    // Observer mutation events must be strictly dropped (junior never receives chat-message)
    const noChat = expectNone(junior.sock, 'chat-message', 200);
    adminSock.emit('chat-message', { text: 'Injected from admin' });
    adminSock.emit('case-update', { patientAlias: 'Hacked', clinicName: '', chiefComplaint: '', provisionalDiagnosis: '', treatmentPlan: '', followUp: '', notes: '' });
    adminSock.emit('low-bandwidth-state', { tier: 'critical' });
    await noChat;

    // Late-joining Senior Specialist automatically receives observer-start
    const joinRes = await call('POST', `/api/rooms/${roomId}/join`, {
      body: { invite: inst.json.inviteToken, name: 'Dr. Senior' },
    });
    const seniorSock = ioc(ctx.url, { transports: ['websocket'] });
    await once(seniorSock, 'connect');
    const seniorObsStartP = once(seniorSock, 'observer-start');
    seniorSock.emit('join-room', { roomId, token: joinRes.json.token });
    const seniorObsStart = await seniorObsStartP;
    expect(seniorObsStart.observerId).toBe(adminSock.id);

    // Wall watcher disconnect flips previewActive back to false
    const demandOff = once(junior.sock, 'institution-preview-demand');
    adminSock.disconnect();
    expect((await demandOff).active).toBe(false);

    seniorSock.disconnect();
    junior.sock.disconnect();
  });

  it('enforces max 2 concurrent P2P observers and cleans up instRooms on endRoom', async () => {
    const inst = await call('POST', '/api/rooms', {
      body: { name: 'Inst Junior', institutionId: 'vinayaka-missions' },
    });
    const roomId = inst.json.roomId;
    const junior = await joinAs(ctx.url, roomId, inst.json.token);

    const { cookiePair } = await loginAdmin();
    const obs1 = await connectAdminSocket(ctx.url, cookiePair);
    const obs2 = await connectAdminSocket(ctx.url, cookiePair);
    const obs3 = await connectAdminSocket(ctx.url, cookiePair);

    const s1 = once(obs1, 'observer-room-state');
    obs1.emit('institution-observe-room', { roomId });
    await s1;

    const s2 = once(obs2, 'observer-room-state');
    obs2.emit('institution-observe-room', { roomId });
    await s2;

    const err3P = once(obs3, 'observer-error');
    obs3.emit('institution-observe-room', { roomId });
    const err3 = await err3P;
    expect(err3.code).toBe('OBSERVER_LIMIT');

    // Ending room notifies observer and removes it from institution list
    const endedP = once(obs1, 'session-ended');
    const endRes = await call('POST', `/api/rooms/${roomId}/end`, { token: inst.json.token, body: {} });
    expect(endRes.status).toBe(200);
    await endedP;

    const listAfter = await call('GET', '/api/institution/rooms', { headers: { cookie: cookiePair } });
    expect(listAfter.json.rooms).toEqual([]);

    obs1.disconnect();
    obs2.disconnect();
    obs3.disconnect();
    junior.sock.disconnect();
  });
});
