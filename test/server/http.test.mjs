// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { startApp, http } from './helpers.mjs';

let ctx, call;
beforeEach(async () => { ctx = await startApp(); call = http(ctx.url); });
afterEach(async () => { await ctx.app.close(); });

const create = async (name = 'Dr Junior') => (await call('POST', '/api/rooms', { body: { name } })).json;

describe('HTTP API', () => {
  it('creates a room with host token + invite', async () => {
    const r = await call('POST', '/api/rooms', { body: { name: 'Dr Junior' } });
    expect(r.status).toBe(201);
    expect(r.json.roomId).toMatch(/^CASE-[A-Z0-9]{6}$/);
    const claims = await ctx.app.tokens.verifyRoom(r.json.token);
    expect(claims.role).toBe('junior-dentist');
    expect(r.json.inviteUrl).toContain(`room=${r.json.roomId}`);
    expect(r.json.inviteUrl).toContain(r.json.inviteToken);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
  it('validates create body', async () => {
    expect((await call('POST', '/api/rooms', { body: { name: '' } })).status).toBe(400);
    expect((await call('POST', '/api/rooms', { body: {} })).status).toBe(400);
    const bad = await call('POST', '/api/rooms', { headers: { 'Content-Type': 'application/json' }, body: undefined });
    expect(bad.status).toBe(400);
    const big = await fetch(ctx.url + '/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'x'.repeat(70000) }) });
    expect(big.status).toBe(413);
    const txt = await fetch(ctx.url + '/api/rooms', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'hi' });
    expect(txt.status).toBe(415);
  });
  it('senior joins with invite and gets senior role token', async () => {
    const room = await create();
    const r = await call('POST', `/api/rooms/${room.roomId}/join`, { body: { invite: room.inviteToken, name: 'Dr Senior' } });
    expect(r.status).toBe(200);
    expect(r.json.role).toBe('senior-doctor');
    expect((await ctx.app.tokens.verifyRoom(r.json.token)).role).toBe('senior-doctor');
  });
  it('rejects forged invite, junior token as invite, and invite for other room', async () => {
    const room = await create();
    const other = await create('Other');
    const j = (invite, id = room.roomId) => call('POST', `/api/rooms/${id}/join`, { body: { invite, name: 'X' } });
    expect((await j('forged.token.value')).status).toBe(401);
    expect((await j(room.token)).status).toBe(401);
    expect((await j(other.inviteToken)).status).toBe(401);
    expect((await call('POST', '/api/rooms/NOTAROOM/join', { body: { invite: room.inviteToken, name: 'X' } })).status).toBe(400);
  });
  it('senior cannot mint invites or pairing; junior can', async () => {
    const room = await create();
    const sen = (await call('POST', `/api/rooms/${room.roomId}/join`, { body: { invite: room.inviteToken, name: 'S' } })).json;
    expect((await call('POST', `/api/rooms/${room.roomId}/invite`, { token: sen.token })).status).toBe(403);
    expect((await call('POST', `/api/rooms/${room.roomId}/pairing`, { token: sen.token })).status).toBe(403);
    expect((await call('POST', `/api/rooms/${room.roomId}/pairing`)).status).toBe(401);
    const inv = await call('POST', `/api/rooms/${room.roomId}/invite`, { token: room.token });
    expect(inv.status).toBe(200);
    expect(inv.json.inviteToken).toBeTruthy();
  });
  it('pairing: generate, redeem once, revoke', async () => {
    const room = await create();
    const gen = await call('POST', `/api/rooms/${room.roomId}/pairing`, { token: room.token });
    expect(gen.status).toBe(200);
    expect(gen.json.url).toContain(`/room/${room.roomId}/mobile?pt=`);
    const redeem = () => call('POST', `/api/rooms/${room.roomId}/pairing/redeem`, { body: { pairingToken: gen.json.pairingToken } });
    const r1 = await redeem();
    expect(r1.status).toBe(200);
    expect(r1.json.role).toBe('mobile-cam');
    const second = await redeem();
    expect(second.status).toBe(401);
    expect(second.json.error.message).toMatch(/already used/i);
    // mobile token usable until revoke
    expect((await call('GET', '/api/ice-servers', { token: r1.json.token })).status).toBe(200);
    const gen2 = await call('POST', `/api/rooms/${room.roomId}/pairing`, { token: room.token });
    expect((await call('POST', `/api/rooms/${room.roomId}/pairing/revoke`, { token: room.token })).status).toBe(200);
    const stale = await call('POST', `/api/rooms/${room.roomId}/pairing/redeem`, { body: { pairingToken: gen2.json.pairingToken } });
    expect(stale.status).toBe(401);
    expect(stale.json.error.code).toBe('REVOKED');
    const after = await call('GET', '/api/ice-servers', { token: r1.json.token });
    expect(after.status).toBe(401);
    expect(after.json.error.code).toBe('REVOKED');
  });
  it('pairing redeem rejects wrong-kind / other-room tokens; revoke needs host', async () => {
    const room = await create();
    const other = await create('o');
    const rd = (id, pairingToken) => call('POST', `/api/rooms/${id}/pairing/redeem`, { body: { pairingToken } });
    expect((await rd(room.roomId, room.token)).status).toBe(401);
    expect((await rd(room.roomId, room.inviteToken)).status).toBe(401);
    const gen = await call('POST', `/api/rooms/${other.roomId}/pairing`, { token: other.token });
    expect((await rd(room.roomId, gen.json.pairingToken)).status).toBe(401);
    expect((await call('POST', `/api/rooms/${room.roomId}/pairing/revoke`, { token: other.token })).status).toBe(403);
  });
  it('ice-servers requires a valid bearer', async () => {
    const room = await create();
    expect((await call('GET', '/api/ice-servers')).status).toBe(401);
    expect((await call('GET', '/api/ice-servers', { token: 'nope' })).status).toBe(401);
    expect((await call('GET', '/api/ice-servers', { token: room.inviteToken })).status).toBe(401);
    const ok = await call('GET', '/api/ice-servers', { token: room.token });
    expect(ok.status).toBe(200);
    expect(ok.json.iceServers.length).toBeGreaterThan(0);
    expect(ok.json.ttlSeconds).toBeGreaterThan(0);
  });
  it('audit endpoint validates event and requires auth', async () => {
    const room = await create();
    expect((await call('POST', '/api/audit', { body: { event: 'pdf_exported' } })).status).toBe(401);
    expect((await call('POST', '/api/audit', { token: room.token, body: { event: 'pdf_exported', meta: { n: 1 } } })).status).toBe(204);
    expect((await call('POST', '/api/audit', { token: room.token, body: { event: 'made_up' } })).status).toBe(400);
  });
  it('CORS: disallowed origin 403, allowed origin echoed, preflight 204', async () => {
    const bad = await call('GET', '/api/health', { headers: { Origin: 'https://evil.example.com' } });
    expect(bad.status).toBe(403);
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
    const ok = await call('GET', '/api/health', { headers: { Origin: 'http://localhost:3000' } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');
    const pre = await call('OPTIONS', '/api/rooms', { headers: { Origin: 'http://localhost:3000' } });
    expect(pre.status).toBe(204);
  });
  it('rate limits room creation with 429 + Retry-After', async () => {
    const statuses = [];
    let last;
    for (let i = 0; i < 12; i++) { last = await call('POST', '/api/rooms', { body: { name: 'A' } }); statuses.push(last.status); }
    expect(statuses.slice(0, 10).every((s) => s === 201)).toBe(true);
    expect(statuses).toContain(429);
    expect(last.headers.get('retry-after')).toBeTruthy();
  });
  it('health, unknown /api 404, wrong method 405', async () => {
    const h = await call('GET', '/api/health');
    expect(h.status).toBe(200);
    expect(h.json.status).toBe('ok');
    expect(h.json.checks).toMatchObject({ redis: 'disabled', xirsys: 'disabled' });
    const nf = await call('GET', '/api/does-not-exist');
    expect(nf.status).toBe(404);
    expect(nf.json.error.code).toBe('NOT_FOUND');
    expect((await call('GET', '/api/rooms')).status).toBe(405);
    expect((await call('POST', '/api/livekit-token')).status).toBe(404);
  });
  it('security headers on API and non-API responses', async () => {
    for (const p of ['/api/health', '/anything']) {
      const r = await call('GET', p);
      expect(r.headers.get('x-content-type-options')).toBe('nosniff');
      expect(r.headers.get('x-frame-options')).toBe('DENY');
      expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(r.headers.get('referrer-policy')).toBeTruthy();
      expect(r.headers.get('permissions-policy')).toContain('camera=(self)');
    }
    expect((await call('GET', '/anything')).status).toBe(404);
  });
});
