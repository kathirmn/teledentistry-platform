// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SignJWT } from 'jose';
import { baseEnv, SECRET, makeConfig, silentLogger } from './helpers.mjs';
const require = createRequire(import.meta.url);
const { loadConfig } = require('../../server/config');
const { createTokenService } = require('../../server/tokens');
const { validateEvent, httpSchemas } = require('../../server/validation');
const { createIceService, GOOGLE_STUN } = require('../../server/ice');

describe('config', () => {
  it('fails fast in production without secret', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', APP_URL: 'https://app.example.com' })).toThrow(/ROOM_TOKEN_SECRET/);
  });
  it('fails fast in production without APP_URL', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', ROOM_TOKEN_SECRET: SECRET })).toThrow(/APP_URL/);
  });
  it('rejects short secret and http APP_URL in prod', () => {
    expect(() => loadConfig({ ...baseEnv, ROOM_TOKEN_SECRET: 'short' })).toThrow(/32/);
    expect(() => loadConfig({ NODE_ENV: 'production', ROOM_TOKEN_SECRET: SECRET, APP_URL: 'http://app.example.com' })).toThrow(/https/);
  });
  it('accepts valid production config; origin allowlist is strict', () => {
    const { config } = loadConfig({ NODE_ENV: 'production', ROOM_TOKEN_SECRET: SECRET, APP_URL: 'https://app.example.com/' });
    expect(config.isProd).toBe(true);
    expect(config.appUrl).toBe('https://app.example.com');
    expect(config.isOriginAllowed('https://app.example.com')).toBe(true);
    expect(config.isOriginAllowed('http://localhost:3000')).toBe(false);
    expect(config.isOriginAllowed('https://evil.example.com')).toBe(false);
  });
  it('dev generates ephemeral secret with warning', () => {
    const { config, warnings } = loadConfig({ NODE_ENV: 'development' });
    expect(config.roomTokenSecret.length).toBeGreaterThanOrEqual(32);
    expect(warnings.join(' ')).toMatch(/ephemeral/);
  });
  it('has no hardcoded xirsys credentials', () => {
    expect(loadConfig({ NODE_ENV: 'development' }).config.xirsys).toBeNull();
    const dir = path.resolve(import.meta.dirname, '../../server');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8');
      expect(src, f).not.toMatch(/(ident|secret|XIRSYS_\w+)\s*[:=]\s*['"][A-Za-z0-9-]{8,}['"]/);
    }
    expect(fs.readFileSync(path.resolve(import.meta.dirname, '../../server.js'), 'utf8')).not.toMatch(/xirsys\.net\/_turn\/\w+/i);
  });
});

describe('tokens', () => {
  const t = createTokenService(makeConfig());
  it('signs and verifies room tokens', async () => {
    const { token } = await t.signRoom({ roomId: 'CASE-ABC123', role: 'junior-dentist', name: 'Dr A', sub: 'p-1' });
    const c = await t.verifyRoom(token);
    expect(c).toMatchObject({ kind: 'room', roomId: 'CASE-ABC123', role: 'junior-dentist', sub: 'p-1', name: 'Dr A' });
  });
  it('rejects tampered tokens and wrong secret', async () => {
    const { token } = await t.signRoom({ roomId: 'CASE-ABC123', role: 'junior-dentist', name: 'A', sub: 'p-1' });
    const parts = token.split('.');
    const bad = [parts[0], Buffer.from(JSON.stringify({ kind: 'room', roomId: 'CASE-ABC123', role: 'senior-doctor', name: 'A', sub: 'p-1', jti: 'x' })).toString('base64url'), parts[2]].join('.');
    await expect(t.verifyRoom(bad)).rejects.toThrow();
    const other = createTokenService(makeConfig({ ROOM_TOKEN_SECRET: 'y'.repeat(40) }));
    await expect(other.verifyRoom(token)).rejects.toThrow();
    await expect(t.verifyRoom('garbage')).rejects.toThrow();
    await expect(t.verifyRoom('')).rejects.toThrow();
  });
  it('rejects expired tokens', async () => {
    const key = new TextEncoder().encode(SECRET);
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ kind: 'room', roomId: 'CASE-ABC123', role: 'junior-dentist', name: 'A' })
      .setProtectedHeader({ alg: 'HS256' }).setIssuer('teledentistry').setSubject('p-1').setJti('j').setIssuedAt(now - 100).setExpirationTime(now - 10).sign(key);
    await expect(t.verifyRoom(token)).rejects.toThrow(/expired/i);
  });
  it('rejects alg none', async () => {
    const h = Buffer.from('{"alg":"none"}').toString('base64url');
    const p = Buffer.from(JSON.stringify({ kind: 'room', roomId: 'CASE-ABC123', role: 'junior-dentist', name: 'A', sub: 'p', jti: 'j', iss: 'teledentistry' })).toString('base64url');
    await expect(t.verifyRoom(`${h}.${p}.`)).rejects.toThrow();
  });
  it('prevents kind confusion between invite, room and pairing', async () => {
    const room = (await t.signRoom({ roomId: 'CASE-ABC123', role: 'junior-dentist', name: 'A', sub: 'p-1' })).token;
    const invite = (await t.signInvite({ roomId: 'CASE-ABC123' })).token;
    const pairing = (await t.signPairing({ roomId: 'CASE-ABC123', pe: 0 })).token;
    await expect(t.verifyInvite(room)).rejects.toThrow(/kind/i);
    await expect(t.verifyInvite(pairing)).rejects.toThrow(/kind/i);
    await expect(t.verifyRoom(invite)).rejects.toThrow(/kind/i);
    await expect(t.verifyRoom(pairing)).rejects.toThrow(/kind/i);
    await expect(t.verifyPairing(room)).rejects.toThrow(/kind/i);
    await expect(t.verifyPairing(invite)).rejects.toThrow(/kind/i);
    expect((await t.verifyInvite(invite)).role).toBe('senior-doctor');
    expect((await t.verifyPairing(pairing)).pe).toBe(0);
  });
  it('mobile tokens carry pairing epoch', async () => {
    const { token } = await t.signRoom({ roomId: 'CASE-ABC123', role: 'mobile-cam', name: 'M', sub: 'm-1', pe: 3 });
    expect((await t.verifyRoom(token)).pe).toBe(3);
  });
});

describe('validation', () => {
  const stroke = { id: 's1', tool: 'pen', color: '#fff', width: 3, points: [{ x: 1, y: 2 }], feedType: 'intraoral', timestamp: 1 };
  it('chat: valid, trimmed, empty/oversized rejected', () => {
    expect(validateEvent('chat-message', { text: ' hi ' })).toEqual({ ok: true, data: { text: 'hi' } });
    expect(validateEvent('chat-message', { text: 'a'.repeat(2000) }).ok).toBe(true);
    expect(validateEvent('chat-message', { text: 'a'.repeat(2001) }).ok).toBe(false);
    expect(validateEvent('chat-message', { text: '   ' }).ok).toBe(false);
  });
  it('strokes: valid accepted, oversized rejected, identity fields stripped from nothing extra', () => {
    expect(validateEvent('telestration-stroke', stroke).ok).toBe(true);
    const many = Array.from({ length: 5001 }, () => ({ x: 0, y: 0 }));
    expect(validateEvent('telestration-stroke', { ...stroke, points: many }).ok).toBe(false);
    expect(validateEvent('telestration-stroke', { ...stroke, text: 't'.repeat(501) }).ok).toBe(false);
    expect(validateEvent('telestration-stroke', { ...stroke, tool: 'nuke' }).ok).toBe(false);
    expect(validateEvent('telestration-stroke', { ...stroke, points: [{ x: NaN, y: 0 }] }).ok).toBe(false);
    const r = validateEvent('telestration-stroke', { ...stroke, evil: 1 });
    expect(r.data.evil).toBeUndefined();
  });
  it('snapshot: data url prefix, size limit', () => {
    const snap = { id: 'a', feedType: 'intraoral', dataUrl: 'data:image/png;base64,AAAA', originalWidth: 10, originalHeight: 10, timestamp: 1 };
    expect(validateEvent('snapshot-captured', snap).ok).toBe(true);
    expect(validateEvent('snapshot-captured', { ...snap, dataUrl: 'http://x' }).ok).toBe(false);
    expect(validateEvent('snapshot-captured', { ...snap, dataUrl: 'data:image/png;base64,' + 'A'.repeat(11 * 1024 * 1024) }).ok).toBe(false);
  });
  it('unknown event, join-room normalisation, http schemas', () => {
    expect(validateEvent('nope', {}).ok).toBe(false);
    expect(validateEvent('join-room', { roomId: ' case-abc123 ', token: 't' }).data.roomId).toBe('CASE-ABC123');
    expect(validateEvent('join-room', { roomId: 'bad', token: 't' }).ok).toBe(false);
    expect(httpSchemas.createRoom.safeParse({ name: '<b>Dr</b>' }).data.name).toBe('bDr/b');
    expect(httpSchemas.createRoom.safeParse({ name: 'x'.repeat(61) }).success).toBe(false);
    expect(httpSchemas.createRoom.safeParse({ name: '  ' }).success).toBe(false);
  });
});

describe('ice service', () => {
  const xirsysCfg = () => makeConfig({ XIRSYS_IDENT: 'id', XIRSYS_SECRET: 'sec', XIRSYS_CHANNEL: 'ch' });
  const okBody = {
    s: 'ok',
    v: { iceServers: [{ urls: ['stun:s.xirsys.com', 'turn:t.xirsys.com:80?transport=udp', 'turns:t.xirsys.com:443?transport=tcp'], username: 'u', credential: 'c' }] },
  };
  it('returns xirsys servers (keeps turns:443) and sends basic auth', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => okBody }));
    const ice = createIceService({ config: xirsysCfg(), logger: silentLogger(), fetchImpl });
    const r = await ice.getIceServers();
    expect(r.iceServers[0].urls).toContain('turns:t.xirsys.com:443?transport=tcp');
    expect(r.ttlSeconds).toBeGreaterThan(0);
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Basic ' + Buffer.from('id:sec').toString('base64'));
    await ice.getIceServers(); // cached
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(ice.health()).toBe('ok');
  });
  it('falls back to STUN on xirsys failure', async () => {
    for (const fetchImpl of [vi.fn(async () => ({ ok: false, status: 500 })), vi.fn(async () => { throw new Error('net'); }), vi.fn(async () => ({ ok: true, json: async () => ({ s: 'error', e: 'bad' }) }))]) {
      const ice = createIceService({ config: xirsysCfg(), logger: silentLogger(), fetchImpl });
      const r = await ice.getIceServers();
      expect(r.iceServers).toEqual(GOOGLE_STUN);
      expect(ice.health()).toBe('down');
    }
  });
  it('disabled when not configured', async () => {
    const ice = createIceService({ config: makeConfig(), logger: silentLogger(), fetchImpl: vi.fn() });
    expect(ice.health()).toBe('disabled');
    expect((await ice.getIceServers()).iceServers).toEqual(GOOGLE_STUN);
  });
  it('coturn shared-secret yields time-limited HMAC credentials', async () => {
    const config = makeConfig({ TURN_URLS: 'turn:turn.example.com:3478,turns:turn.example.com:443?transport=tcp', TURN_SHARED_SECRET: 'shh', TURN_CREDENTIAL_TTL_SECONDS: '600' });
    const ice = createIceService({ config, logger: silentLogger(), fetchImpl: vi.fn() });
    const r = await ice.getIceServers({ label: 'p-1' });
    const turn = r.iceServers[0];
    expect(turn.urls).toHaveLength(2);
    const [exp, label] = turn.username.split(':');
    expect(label).toBe('p-1');
    expect(Number(exp)).toBeGreaterThan(Date.now() / 1000);
    expect(turn.credential).toBe(crypto.createHmac('sha1', 'shh').update(turn.username).digest('base64'));
    expect(r.ttlSeconds).toBe(600);
  });
});
