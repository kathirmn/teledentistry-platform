// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import http1 from 'node:http';
import { io as ioc } from 'socket.io-client';
import { startApp, http, connect, joinAs, once, collect, closeAll, makeConfig, silentLogger } from './helpers.mjs';

const require = createRequire(import.meta.url);
const { createQosAggregator } = require('../../server/qos-summary');
const { createMemoryStore } = require('../../server/room-store');
const { createSweeper } = require('../../server/sweeper');
const { createIceService } = require('../../server/ice');
const { createMetrics } = require('../../server/metrics');
const { tuneServer } = require('../../server/app');

let ctx;
afterEach(async () => {
  closeAll();
  if (ctx) await ctx.app.close();
  ctx = null;
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ADMIN = 'a'.repeat(40);

async function setup(env = {}, opts = {}) {
  ctx = await startApp(env, opts);
  const call = http(ctx.url);
  const room = (await call('POST', '/api/rooms', { body: { name: 'Dr J' } })).json;
  const sen = (await call('POST', `/api/rooms/${room.roomId}/join`, { body: { invite: room.inviteToken, name: 'Dr S' } })).json;
  return { call, room, sen };
}

function fakeAudit(rows = []) {
  const events = [];
  return {
    events,
    init: async () => {},
    record: (e) => { events.push(e); return Promise.resolve(); },
    health: async () => 'ok',
    close: async () => {},
    hasDb: () => true,
    async *exportRows({ roomId, limit }) {
      let n = 0;
      for (const r of rows) {
        if (roomId && r.room_id !== roomId) continue;
        if (n++ >= limit) return;
        yield r;
      }
    },
  };
}

describe('qos aggregator (pure)', () => {
  it('computes count, avg/p95 rtt, avg loss and time in tier', () => {
    const q = createQosAggregator();
    const tiers = ['optimal', 'optimal', 'moderate', 'critical'];
    [10, 20, 30, 400].forEach((rtt, i) =>
      q.record('CASE-AAAAAA', 'p1', 'junior-dentist', { rttMs: rtt, packetLossPercent: i, uplinkKbps: 1000, tier: tiers[i] }, 1000 + i * 5000)
    );
    const s = q.summarizeParticipant('CASE-AAAAAA', 'p1');
    expect(s.samples).toBe(4);
    expect(s.avgRttMs).toBe(115);
    expect(s.p95RttMs).toBe(400);
    expect(s.avgLossPercent).toBe(1.5);
    expect(s.timeInTierSeconds).toEqual({ optimal: 10, moderate: 5, critical: 0 });
    expect(q.summarizeRoom('CASE-AAAAAA').participants.p1.role).toBe('junior-dentist');
    expect(q.summarizeParticipant('CASE-AAAAAA', 'nobody')).toBeNull();
  });
  it('is bounded (rooms, participants, gaps)', () => {
    const q = createQosAggregator({ maxRooms: 2, maxParticipantsPerRoom: 1 });
    const smp = { rttMs: 1, packetLossPercent: 0, uplinkKbps: 1, tier: 'optimal' };
    q.record('R1', 'a', 'x', smp, 0);
    q.record('R2', 'a', 'x', smp, 0);
    q.record('R3', 'a', 'x', smp, 0);
    expect(q.size()).toBe(2);
    expect(q.summarizeParticipant('R1', 'a')).toBeNull();
    expect(q.record('R3', 'b', 'x', smp, 0)).toBe(false);
    q.record('R3', 'a', 'x', smp, 3_600_000); // 1h gap credited as at most 30s
    expect(q.summarizeParticipant('R3', 'a').timeInTierSeconds.optimal).toBe(30);
  });
});

describe('metrics registry', () => {
  it('renders counters, gauges and histograms with escaped labels', async () => {
    const m = createMetrics({ prefix: 't_' });
    m.counter('c_total', 'help', ['a']).inc(['x"y']);
    m.gauge('g', 'help').set([], 3);
    const h = m.histogram('h', 'help', [1, 10]);
    h.observe([], 0.5);
    h.observe([], 5);
    h.observe([], 50);
    const out = await m.render();
    expect(out).toContain('t_c_total{a="x\\"y"} 1');
    expect(out).toContain('t_g 3');
    expect(out).toContain('t_h_bucket{le="1"} 1');
    expect(out).toContain('t_h_bucket{le="10"} 2');
    expect(out).toContain('t_h_bucket{le="+Inf"} 3');
    expect(out).toContain('t_h_count 3');
  });
});

describe('GET /metrics', () => {
  it('requires the bearer token when METRICS_TOKEN is set; no CORS', async () => {
    ctx = await startApp({ METRICS_TOKEN: 'm'.repeat(24) });
    expect((await fetch(ctx.url + '/metrics')).status).toBe(401);
    expect((await fetch(ctx.url + '/metrics', { headers: { Authorization: 'Bearer wrong' } })).status).toBe(401);
    const ok = await fetch(ctx.url + '/metrics', { headers: { Authorization: 'Bearer ' + 'm'.repeat(24), Origin: 'http://localhost:3000' } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toContain('text/plain');
    expect(ok.headers.get('access-control-allow-origin')).toBeNull();
  });
  it('is 404 in production without METRICS_TOKEN', async () => {
    ctx = await startApp({ NODE_ENV: 'production', APP_URL: 'https://example.com' });
    expect((await fetch(ctx.url + '/metrics')).status).toBe(404);
  });
  it('exposes rooms, participants, relayed/dropped events, http and qos series', async () => {
    const { call, room, sen } = await setup();
    const j = await joinAs(ctx.url, room.roomId, room.token);
    const s = await joinAs(ctx.url, room.roomId, sen.token);
    const chat = once(s.sock, 'chat-message');
    j.sock.emit('chat-message', { text: 'hello' });
    await chat;
    j.sock.emit('qos-telemetry', { rttMs: 80, packetLossPercent: 1, uplinkKbps: 900, tier: 'moderate' });
    j.sock.emit('chat-message', { text: '' }); // invalid -> dropped
    await sleep(150);
    await call('GET', '/api/health');
    const text = await (await fetch(ctx.url + '/metrics')).text();
    expect(text).toContain('td_rooms_active 1');
    expect(text).toContain('td_participants{role="junior-dentist"} 1');
    expect(text).toContain('td_participants{role="senior-doctor"} 1');
    expect(text).toContain('td_sockets_connected 2');
    expect(text).toMatch(/td_socket_events_relayed_total\{event="chat-message"\} 1/);
    expect(text).toMatch(/td_socket_events_dropped_total\{reason="invalid-payload"\} 1/);
    expect(text).toMatch(/td_http_requests_total\{route="\/api\/health",method="GET",status="200"\} 1/);
    expect(text).toContain('td_http_request_duration_ms_bucket{route="/api/health",le="5"}');
    expect(text).toContain('td_qos_rtt_ms_count 1');
    expect(text).toContain('td_qos_tier_participants{tier="moderate"} 1');
    expect(text).toContain('td_recordings_active 0');
  });
});

describe('room end flow', () => {
  it('ends the session: event, disconnect, stale tokens rejected, rejoin ENDED, audit with summary', async () => {
    const audit = fakeAudit();
    const { call, room, sen } = await setup({}, { audit });
    const j = await joinAs(ctx.url, room.roomId, room.token);
    const s = await joinAs(ctx.url, room.roomId, sen.token);
    j.sock.emit('qos-telemetry', { rttMs: 50, packetLossPercent: 0, uplinkKbps: 1500, tier: 'optimal' });
    await sleep(100);

    expect((await call('POST', `/api/rooms/${room.roomId}/end`, { token: sen.token })).status).toBe(403);

    const ended = once(s.sock, 'session-ended');
    const jEnded = once(j.sock, 'session-ended');
    const dc = once(s.sock, 'disconnect');
    const r = await call('POST', `/api/rooms/${room.roomId}/end`, { token: room.token });
    expect(r.status).toBe(200);
    const ev = await ended;
    expect(ev.endedBy).toMatchObject({ role: 'junior-dentist', name: 'Dr J' });
    expect(typeof ev.at).toBe('number');
    await jEnded;
    await dc;

    for (const t of [room.token, sen.token]) {
      const res = await call('GET', '/api/ice-servers', { token: t });
      expect(res.status).toBe(401);
      expect(res.json.error.code).toBe('ENDED');
    }
    expect((await call('POST', `/api/rooms/${room.roomId}/end`, { token: room.token })).json.error.code).toBe('ENDED');
    const again = await joinAs(ctx.url, room.roomId, room.token).catch((e) => e);
    expect(again.message).toBe('ENDED');
    const inv = await call('POST', `/api/rooms/${room.roomId}/join`, { body: { invite: room.inviteToken, name: 'Late' } });
    expect(inv.status).toBe(410);
    expect(inv.json.error.code).toBe('ENDED');

    const ev2 = audit.events.find((e) => e.event === 'session_ended');
    expect(ev2.roomId).toBe(room.roomId);
    expect(ev2.meta.durationSec).toBeGreaterThanOrEqual(0);
    const parts = Object.values(ev2.meta.qos);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ samples: 1, avgRttMs: 50, role: 'junior-dentist' });
  });
  it('user_left audit carries the participant QoS summary', async () => {
    const audit = fakeAudit();
    const { room } = await setup({}, { audit });
    const j = await joinAs(ctx.url, room.roomId, room.token);
    j.sock.emit('qos-telemetry', { rttMs: 70, packetLossPercent: 2, uplinkKbps: 500, tier: 'moderate' });
    await sleep(100);
    j.sock.close();
    await vi.waitFor(() => expect(audit.events.some((e) => e.event === 'user_left')).toBe(true));
    const left = audit.events.find((e) => e.event === 'user_left');
    expect(left.meta.qos).toMatchObject({ samples: 1, avgRttMs: 70, avgLossPercent: 2 });
  });
});

describe('connectionStateRecovery', () => {
  const reconnecting = (url) => {
    const s = ioc(url, { transports: ['websocket'], reconnection: true, reconnectionDelay: 30, reconnectionDelayMax: 60, forceNew: true });
    return s;
  };
  async function joined(room, token) {
    const s = reconnecting(ctx.url);
    await once(s, 'connect');
    const state = once(s, 'room-state');
    s.emit('join-room', { roomId: room.roomId, token });
    await state;
    return s;
  }
  it('restores a valid session (re-validated, re-admitted)', async () => {
    const { room } = await setup();
    const s = await joined(room, room.token);
    const id = s.id;
    const again = once(s, 'room-state');
    s.io.engine.close();
    const st = await again;
    expect(s.recovered).toBe(true);
    expect(s.id).toBe(id);
    expect(st.self.role).toBe('junior-dentist');
    s.close();
  });
  it('does not bypass auth: ended room, expired token', async () => {
    const { room } = await setup();
    const s = await joined(room, room.token);
    await ctx.app.store.endRoom(room.roomId); // epoch bump without kicking the socket
    const err = once(s, 'join-error');
    s.io.engine.close();
    expect((await err).code).toBe('ENDED');
    s.close();

    const fresh = (await http(ctx.url)('POST', '/api/rooms', { body: { name: 'B' } })).json;
    const s2 = await joined(fresh, fresh.token);
    ctx.app.io.sockets.sockets.get(s2.id).data.exp = 1; // pretend the token expired during the blip
    const err2 = once(s2, 'join-error');
    s2.io.engine.close();
    expect((await err2).code).toBe('UNAUTHORIZED');
    s2.close();
  });
});

describe('idle room sweeper', () => {
  it('purges rooms idle > TTL, keeps occupied rooms, keeps ended tombstones', async () => {
    let t = 1_000_000;
    const store = createMemoryStore({ now: () => t });
    const logger = silentLogger();
    await store.ensureRoom('CASE-IDLE00');
    await store.addParticipant('CASE-BUSY00', { id: 'a', name: 'a', role: 'junior-dentist', socketId: 's1', joinedAt: t }, { maxSenior: 1 });
    await store.ensureRoom('CASE-DONE00');
    await store.endRoom('CASE-DONE00');
    const purgedIds = [];
    let tick;
    const sweeper = createSweeper({ store, logger, idleMs: 30 * 60_000, onPurged: (id) => purgedIds.push(id), setIntervalFn: (fn, ms) => { tick = { fn, ms }; return { unref() {} }; }, clearIntervalFn: () => { tick = null; } });
    sweeper.start();
    expect(tick.ms).toBe(60_000);
    t += 29 * 60_000;
    expect(await sweeper.runOnce()).toEqual([]);
    t += 2 * 60_000;
    expect(await sweeper.runOnce()).toEqual(['CASE-IDLE00']);
    expect(purgedIds).toEqual(['CASE-IDLE00']);
    expect(await store.getRoom('CASE-BUSY00')).not.toBeNull();
    expect(await store.getRoomEpoch('CASE-DONE00')).toBe(1); // tombstone survives until token TTL passes
    t += 13 * 3600_000;
    await store.removeParticipant('CASE-BUSY00', 'a', 's1');
    t += 31 * 60_000;
    expect((await sweeper.runOnce()).sort()).toEqual(['CASE-BUSY00', 'CASE-DONE00']);
    sweeper.stop();
    expect(tick).toBeNull();
    await store.close();
  });
  it('app starts the sweeper and close() stops it', async () => {
    ctx = await startApp({ ROOM_IDLE_TTL_MINUTES: '5' }, { sweepIntervalMs: 20 });
    expect(ctx.config.roomIdleTtlMinutes).toBe(5);
    const spy = vi.spyOn(ctx.app.sweeper, 'runOnce');
    await ctx.app.close();
    spy.mockClear();
    await sleep(80);
    expect(spy).not.toHaveBeenCalled();
    ctx = null;
  });
});

describe('admin audit export', () => {
  const rows = [
    { id: 1, ts: new Date('2026-01-01T00:00:00Z'), event: 'session_created', room_id: 'CASE-AAAAAA', actor_id: 'p1', role: 'junior-dentist', ip_hash: 'h', meta: { a: 1 } },
    { id: 2, ts: new Date('2026-01-02T00:00:00Z'), event: '=cmd', room_id: 'CASE-BBBBBB', actor_id: null, role: null, ip_hash: null, meta: {} },
  ];
  const auth = { Authorization: 'Bearer ' + ADMIN };
  it('404 when ADMIN_API_KEY not configured; config rejects short keys', async () => {
    ctx = await startApp();
    expect((await fetch(ctx.url + '/api/admin/audit', { headers: auth })).status).toBe(404);
    expect(() => makeConfig({ ADMIN_API_KEY: 'short' })).toThrow(/ADMIN_API_KEY/);
  });
  it('401 on bad key, 501 without a database', async () => {
    ctx = await startApp({ ADMIN_API_KEY: ADMIN });
    expect((await fetch(ctx.url + '/api/admin/audit')).status).toBe(401);
    expect((await fetch(ctx.url + '/api/admin/audit', { headers: { Authorization: 'Bearer ' + 'b'.repeat(40) } })).status).toBe(401);
    const r = await fetch(ctx.url + '/api/admin/audit', { headers: auth });
    expect(r.status).toBe(501);
    expect((await r.json()).error.message).toMatch(/DATABASE_URL/);
  });
  it('exports json and csv (formula-safe), filters by room, rate-limited', async () => {
    const audit = fakeAudit(rows);
    ctx = await startApp({ ADMIN_API_KEY: ADMIN }, { audit });
    const j = await fetch(ctx.url + '/api/admin/audit?format=json', { headers: auth });
    expect(j.status).toBe(200);
    expect((await j.json()).map((r) => r.id)).toEqual([1, 2]);
    const c = await fetch(ctx.url + '/api/admin/audit?format=csv&roomId=case-bbbbbb', { headers: auth });
    expect(c.headers.get('content-type')).toContain('text/csv');
    const text = await c.text();
    expect(text.split('\n')[0]).toBe('id,ts,event,room_id,actor_id,role,ip_hash,meta');
    expect(text).toContain("'=cmd");
    expect(text).not.toContain('CASE-AAAAAA');
    expect((await fetch(ctx.url + '/api/admin/audit?from=nope', { headers: auth })).status).toBe(400);
    expect((await fetch(ctx.url + '/api/admin/audit?format=xml', { headers: auth })).status).toBe(400);
    let last;
    for (let i = 0; i < 12; i++) last = await fetch(ctx.url + '/api/admin/audit', { headers: { Authorization: 'Bearer ' + 'c'.repeat(40) } });
    expect(last.status).toBe(429);
  });
});

describe('http niceties', () => {
  it('gzips JSON bodies > 1KB when accepted, not small ones; Server-Timing on API routes', async () => {
    const big = { iceServers: Array.from({ length: 60 }, (_, i) => ({ urls: [`turn:host${i}.example.com:3478?transport=udp`], username: 'u'.repeat(30), credential: 'c'.repeat(30) })), ttlSeconds: 60 };
    const ice = { getIceServers: async () => big, health: () => 'disabled' };
    const { room } = await setup({}, { ice });
    const raw = (path, headers) => new Promise((resolve, reject) => {
      http1.get(ctx.url + path, { headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ res, body: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
    const h = { Authorization: 'Bearer ' + room.token, 'Accept-Encoding': 'gzip' };
    const g = await raw('/api/ice-servers', h);
    expect(g.res.headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(require('node:zlib').gunzipSync(g.body)).iceServers).toHaveLength(60);
    expect(g.res.headers['server-timing']).toMatch(/^total;dur=\d/);
    const plain = await raw('/api/ice-servers', { Authorization: h.Authorization });
    expect(plain.res.headers['content-encoding']).toBeUndefined();
    const small = await raw('/api/health/live', { 'Accept-Encoding': 'gzip' });
    expect(small.res.headers['content-encoding']).toBeUndefined();
  });
  it('live is always 200; ready reflects shutdown', async () => {
    ctx = await startApp();
    const call = http(ctx.url);
    expect((await call('GET', '/api/health/live')).json).toEqual({ status: 'ok' });
    expect((await call('GET', '/api/health/ready')).status).toBe(200);
    expect((await call('GET', '/api/health')).status).toBe(200);
  });
  it('tunes keep-alive / header timeouts', async () => {
    ctx = await startApp();
    expect(ctx.server.keepAliveTimeout).toBe(65_000);
    expect(ctx.server.headersTimeout).toBe(66_000);
    expect(ctx.server.maxHeadersCount).toBe(100);
    expect(typeof tuneServer).toBe('function');
  });
  it('graceful shutdown emits SERVER_SHUTDOWN and waits for clients to leave', async () => {
    const { room } = await setup({}, { drainMs: 2000 });
    const j = await joinAs(ctx.url, room.roomId, room.token);
    const warn = once(j.sock, 'room-warning');
    const closing = ctx.app.close();
    expect((await warn).type).toBe('SERVER_SHUTDOWN');
    const t0 = Date.now();
    await sleep(300);
    j.sock.close(); // client leaves -> drain completes early
    await closing;
    expect(Date.now() - t0).toBeLessThan(1900);
    ctx = null;
  });
});

describe('ICE single-flight / stale-while-revalidate', () => {
  const cfg = () => makeConfig({ XIRSYS_IDENT: 'i', XIRSYS_SECRET: 's', XIRSYS_CHANNEL: 'c' });
  const okBody = (n) => ({ ok: true, json: async () => ({ s: 'ok', v: { iceServers: [{ urls: [`turn:x${n}`] }] } }) });
  it('concurrent callers share one fetch; cache then stale-revalidate in background', async () => {
    let n = 0;
    let release;
    const gate = new Promise((r) => (release = r));
    const fetchImpl = vi.fn(async () => { n++; await gate; return okBody(n); });
    let t = 0;
    const metrics = require('../../server/metrics').createAppMetrics();
    const ice = createIceService({ config: cfg(), logger: silentLogger(), fetchImpl, now: () => t, metrics, cacheMs: 1000 });
    const calls = Array.from({ length: 25 }, () => ice.getIceServers({ label: 'x' }));
    release();
    const results = await Promise.all(calls);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(results.every((r) => r.iceServers[0].urls[0] === 'turn:x1')).toBe(true);
    await ice.getIceServers({});
    expect(fetchImpl).toHaveBeenCalledTimes(1); // fresh cache
    t = 5000; // stale: answered immediately from the old copy, one background refresh
    const stale = await Promise.all([ice.getIceServers({}), ice.getIceServers({}), ice.getIceServers({})]);
    expect(stale.every((r) => r.iceServers[0].urls[0] === 'turn:x1')).toBe(true);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    await sleep(20);
    expect((await ice.getIceServers({})).iceServers[0].urls[0]).toBe('turn:x2');
    expect(metrics.xirsysFetch.get('success')).toBe(2);
  });
  it('failure falls back (no cache) and backs off instead of refetching every call', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 503 }));
    let t = 0;
    const metrics = require('../../server/metrics').createAppMetrics();
    const ice = createIceService({ config: cfg(), logger: silentLogger(), fetchImpl, now: () => t, metrics });
    const r = await ice.getIceServers({});
    expect(r.iceServers[0].urls).toMatch(/^stun:/);
    await ice.getIceServers({});
    await ice.getIceServers({});
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(ice.health()).toBe('down');
    expect(metrics.xirsysFetch.get('failure')).toBe(1);
    t = 20_000;
    await ice.getIceServers({});
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('peer lookup across instances', () => {
  it('a signal to a peer present only in the store (other instance) is delivered, not dropped', async () => {
    const { room, sen } = await setup();
    const j = await joinAs(ctx.url, room.roomId, room.token);
    const sock = await connect(ctx.url); // stand-in for a peer whose join happened on another instance
    const remote = collect(sock, 'signal');
    // register the target ONLY in the store (not via this instance's join path), after a negative lookup was made
    j.sock.emit('signal', { targetPeerId: sock.id, signal: { type: 'offer', sdp: 'x' } });
    await sleep(100);
    await ctx.app.store.addParticipant(room.roomId, { id: 'p-remote', name: 'R', role: 'senior-doctor', socketId: sock.id, joinedAt: Date.now() }, { maxSenior: 1 });
    j.sock.emit('signal', { targetPeerId: sock.id, signal: { type: 'offer', sdp: 'y' } });
    await vi.waitFor(() => expect(remote).toHaveLength(1));
    expect(remote[0].signal.sdp).toBe('y');
    void sen;
  });
});
