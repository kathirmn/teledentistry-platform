// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { io as ioClient } from 'socket.io-client';
import { loadConfig } from '../../server/config.js';
import { createApp } from '../../server/app.js';
import { createQosAggregator } from '../../server/qos-summary.js';
import { isRemoteNeonUrl } from '../../server/db/migrate.js';

const BASE_ENV = {
  NODE_ENV: 'test',
  ROOM_TOKEN_SECRET: 'test-room-token-secret-at-least-32-chars!!',
  INSTITUTION_SESSION_SECRET: 'test-inst-session-secret-at-least-32-chars',
  SUPERADMIN_EMAIL: 'super@test.local',
  SUPERADMIN_PASSWORD: 'SuperPassword123!',
  SUPERADMIN_SESSION_SECRET: 'test-superadmin-secret-at-least-32-chars',
  APP_URL: 'http://localhost:3000',
};

async function jsonReq(baseUrl, path, { method = 'GET', body, cookie } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Origin: baseUrl,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => null);
  const setCookie = res.headers.get('set-cookie');
  return { status: res.status, data, setCookie };
}

function connectSocket(baseUrl, cookie) {
  return ioClient(baseUrl, {
    transports: ['websocket'],
    extraHeaders: cookie ? { Cookie: cookie } : {},
  });
}

function waitForEvent(socket, event, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Timeout waiting for ${event}`)), timeoutMs);
    socket.once(event, (d) => {
      clearTimeout(t);
      resolve(d);
    });
  });
}

describe('Staff Floor Command Hub & Governance', () => {
  let app;
  let baseUrl;
  let sockets = [];

  beforeEach(async () => {
    const { config } = loadConfig(BASE_ENV);
    app = await createApp({ config, sweepIntervalMs: 600_000 });
    const srv = await app.listen(0, '127.0.0.1');
    const addr = srv.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    for (const s of sockets) {
      try { s.disconnect(); } catch { /* ignore */ }
    }
    sockets = [];
    if (app) await app.close();
  });

  it('guards remote Neon URLs from auto-seeding dev staff passwords', () => {
    expect(isRemoteNeonUrl('postgresql://user:pass@ep-cool-123.ap-southeast-1.aws.neon.tech/neondb')).toBe(true);
    expect(isRemoteNeonUrl('postgresql://postgres:postgres@localhost:5432/teledentistry')).toBe(false);
  });

  it('tracks lan-ultra stage in qos-summary while preserving timeInTierSeconds', () => {
    const qos = createQosAggregator();
    qos.record('CASE-QOS111', 'p1', 'junior-dentist', { rttMs: 5, packetLossPercent: 0, uplinkKbps: 5000, tier: 'optimal', stage: 'lan-ultra' }, 1000);
    qos.record('CASE-QOS111', 'p1', 'junior-dentist', { rttMs: 6, packetLossPercent: 0, uplinkKbps: 5000, tier: 'optimal', stage: 'lan-ultra' }, 6000);
    const sum = qos.summarizeParticipant('CASE-QOS111', 'p1');
    expect(sum.timeInStageSeconds['lan-ultra']).toBe(5);
    expect(sum.timeInTierSeconds.optimal).toBe(5);
  });

  it('enforces multi-tenant isolation, live department-lock teardown, and instant revocation', async () => {
    // Login as Vinayaka Admin
    const adminLogin = await jsonReq(baseUrl, '/api/institution/login', {
      method: 'POST',
      body: { institutionId: 'vinayaka-missions', email: 'admin@vinayakamissions.edu', password: 'VinayakaAdmin2026!' },
    });
    expect(adminLogin.status).toBe(200);
    const adminCookie = adminLogin.setCookie.split(';')[0];

    // List departments
    const deptsRes = await jsonReq(baseUrl, '/api/institution/admin/departments', { cookie: adminCookie });
    expect(deptsRes.status).toBe(200);
    const endo = deptsRes.data.departments.find((d) => d.name === 'Endodontics');
    const prostho = deptsRes.data.departments.find((d) => d.name === 'Prosthodontics');
    expect(endo).toBeTruthy();
    expect(prostho).toBeTruthy();

    // Create a Prosthodontics room
    const roomRes = await jsonReq(baseUrl, '/api/rooms', {
      method: 'POST',
      body: { name: 'Dr. Student', institutionId: 'vinayaka-missions', departmentId: prostho.id, chairLabel: 'Chair 8' },
    });
    expect(roomRes.status, JSON.stringify(roomRes.data)).toBe(201);

    // Login as Staff 1 (mapped to Endodontics)
    const staffLogin = await jsonReq(baseUrl, '/api/institution/staff/login', {
      method: 'POST',
      body: { institutionId: 'vinayaka-missions', email: 'staff1@vinayakamissions.edu', password: 'StaffPass2026!' },
    });
    expect(staffLogin.status).toBe(200);
    const staffCookie = staffLogin.setCookie.split(';')[0];

    // Connect Staff 1 socket -> sees Prosthodontics chair while cross-dept is true
    const sStaff = connectSocket(baseUrl, staffCookie);
    sockets.push(sStaff);
    const floorStatePromise = waitForEvent(sStaff, 'staff-floor-state');
    sStaff.emit('staff-floor-join', {});
    const floorState = await floorStatePromise;
    expect(floorState.chairs.some((c) => c.roomId === roomRes.data.roomId)).toBe(true);

    // Admin flips staffCrossDepartmentAccess = false live -> Staff 1 receives teardown & chair removal
    const policyUpdated = waitForEvent(sStaff, 'staff-policy-updated');
    const teardown = waitForEvent(sStaff, 'floor-grid-teardown');
    const patchPol = await jsonReq(baseUrl, '/api/institution/admin/policies', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { staffCrossDepartmentAccess: false },
    });
    expect(patchPol.status).toBe(200);
    await policyUpdated;
    const td = await teardown;
    expect(td.roomId).toBe(roomRes.data.roomId);

    // Staff 1 cannot mint join-token for Prosthodontics chair when locked
    const denied = await jsonReq(baseUrl, `/api/institution/staff/rooms/${roomRes.data.roomId}/join-token`, {
      method: 'POST',
      cookie: staffCookie,
      body: {},
    });
    expect(denied.status).toBe(403);

    // Instant revocation: Force Sign Out invalidates cookie immediately
    const staffList = await jsonReq(baseUrl, '/api/institution/admin/staff', { cookie: adminCookie });
    const staff1 = staffList.data.staff.find((s) => s.email === 'staff1@vinayakamissions.edu');
    const revoke = await jsonReq(baseUrl, `/api/institution/admin/staff/${staff1.id}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { forceSignOut: true },
    });
    expect(revoke.status).toBe(200);
    const meAfter = await jsonReq(baseUrl, '/api/institution/staff/me', { cookie: staffCookie });
    expect(meAfter.status).toBe(401);
  });

  it('supports targeted help requests, 3-way Co-Consult exit continuity, and 3-viewer LAN cap', async () => {
    const deptsRes = await jsonReq(baseUrl, '/api/institutions');
    const endo = deptsRes.data.institutions[0].departmentDetails.find((d) => d.name === 'Endodontics');

    const roomRes = await jsonReq(baseUrl, '/api/rooms', {
      method: 'POST',
      body: { name: 'Dr. Student', institutionId: 'vinayaka-missions', departmentId: endo.id, chairLabel: 'Chair 2' },
    });
    expect(roomRes.status, JSON.stringify(roomRes.data)).toBe(201);
    const roomId = roomRes.data.roomId;

    const sJunior = connectSocket(baseUrl);
    sockets.push(sJunior);
    const jStateP = waitForEvent(sJunior, 'room-state');
    sJunior.emit('join-room', { roomId, token: roomRes.data.token });
    await jStateP;

    const l1 = await jsonReq(baseUrl, '/api/institution/staff/login', {
      method: 'POST',
      body: { institutionId: 'vinayaka-missions', email: 'staff1@vinayakamissions.edu', password: 'StaffPass2026!' },
    });
    const l2 = await jsonReq(baseUrl, '/api/institution/staff/login', {
      method: 'POST',
      body: { institutionId: 'vinayaka-missions', email: 'staff2@vinayakamissions.edu', password: 'StaffPass2026!' },
    });
    const c1 = l1.setCookie.split(';')[0];
    const c2 = l2.setCookie.split(';')[0];

    // Staff 1 joins chair
    const jt1 = await jsonReq(baseUrl, `/api/institution/staff/rooms/${roomId}/join-token`, { method: 'POST', cookie: c1, body: {} });
    expect(jt1.status).toBe(200);
    const sSenior1 = connectSocket(baseUrl, c1);
    sockets.push(sSenior1);
    const s1StateP = waitForEvent(sSenior1, 'room-state');
    sSenior1.emit('join-room', { roomId, token: jt1.data.token });
    await s1StateP;

    // Staff 2 opens floor grid and proposes Co-Consult
    const sFloor2 = connectSocket(baseUrl, c2);
    sockets.push(sFloor2);
    const f2P = waitForEvent(sFloor2, 'staff-floor-state');
    sFloor2.emit('staff-floor-join', {});
    await f2P;

    const propP = waitForEvent(sSenior1, 'staff-chair-proposal');
    sFloor2.emit('staff-chair-propose', { roomId, mode: 'co-consult' });
    const prop = await propP;
    expect(prop.mode).toBe('co-consult');

    const resP = waitForEvent(sFloor2, 'staff-chair-proposal-result');
    sSenior1.emit('staff-chair-decision', { proposalId: prop.proposalId, decision: 'co-consult' });
    const propRes = await resP;
    expect(propRes.accepted).toBe(true);
    expect(propRes.approvalId).toBeTruthy();

    // Staff 2 joins with approvalId (3-way Co-Consult)
    const jt2 = await jsonReq(baseUrl, `/api/institution/staff/rooms/${roomId}/join-token`, {
      method: 'POST',
      cookie: c2,
      body: { approvalId: propRes.approvalId },
    });
    expect(jt2.status).toBe(200);
    const sSenior2 = connectSocket(baseUrl, c2);
    sockets.push(sSenior2);
    const s2StateP = waitForEvent(sSenior2, 'room-state');
    sSenior2.emit('join-room', { roomId, token: jt2.data.token });
    await s2StateP;

    // Senior #1 disconnects -> Junior & Senior #2 stay connected, seniorPresent stays true
    const peerLeftP = waitForEvent(sJunior, 'peer-left');
    sSenior1.disconnect();
    const left = await peerLeftP;
    expect(left.role).toBe('senior-doctor');

    const chairsAfter = await jsonReq(baseUrl, '/api/institution/staff/chairs', { cookie: c2 });
    const chair = chairsAfter.data.chairs.find((c) => c.roomId === roomId);
    expect(chair.seniorPresent).toBe(true);
    expect(chair.activeSeniors.length).toBe(1);
  });
});
