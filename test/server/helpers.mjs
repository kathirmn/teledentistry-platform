import { createRequire } from 'node:module';
import { io as ioc } from 'socket.io-client';
const require = createRequire(import.meta.url);
const { loadConfig } = require('../../server/config');
const { createApp } = require('../../server/app');
const { createLogger } = require('../../server/logger');

export const SECRET = 'x'.repeat(40);
export const baseEnv = { NODE_ENV: 'test', ROOM_TOKEN_SECRET: SECRET, APP_URL: 'http://localhost:3000' };
export const silentLogger = () => createLogger({ level: 'silent', pretty: false });
export const makeConfig = (env = {}) => loadConfig({ ...baseEnv, ...env }).config;

export async function startApp(env = {}, opts = {}) {
  const config = makeConfig(env);
  const app = await createApp({ config, nextHandler: null, ...opts });
  const server = await app.listen(0);
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}`;
  return { app, server, port, url, config };
}

export function http(url) {
  return async (method, path, { body, token, headers = {} } = {}) => {
    const h = { ...headers };
    if (token) h.Authorization = `Bearer ${token}`;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const res = await fetch(url + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-json */ }
    return { status: res.status, headers: res.headers, json, text };
  };
}

export const timeout = (ms, msg) => new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms).unref?.());

/** Resolve with first payload of `event`, reject after ms. */
export function once(sock, event, ms = 3000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { sock.off(event, h); reject(new Error(`timeout waiting for ${event}`)); }, ms);
    const h = (p) => { clearTimeout(t); resolve(p); };
    sock.once(event, h);
  });
}

/** Collect events of a type; use .events array. */
export function collect(sock, event) {
  const events = [];
  sock.on(event, (p) => events.push(p));
  return events;
}

/** Assert quietly that nothing arrives on `event` within ms (negative checks). */
export async function expectNone(sock, event, ms = 250) {
  let got = null;
  const h = (p) => { got = p; };
  sock.on(event, h);
  await new Promise((r) => setTimeout(r, ms));
  sock.off(event, h);
  if (got !== null) throw new Error(`unexpected ${event}: ${JSON.stringify(got).slice(0, 200)}`);
}

export const newRoomId = () => 'CASE-' + Math.random().toString(36).slice(2, 8).toUpperCase().padEnd(6, '0');

const open = new Set();
export async function connect(url) {
  const s = ioc(url, { transports: ['websocket'], reconnection: false, forceNew: true });
  open.add(s);
  await new Promise((resolve, reject) => {
    s.once('connect', resolve);
    s.once('connect_error', reject);
  });
  return s;
}

/** Connect + join; resolves {sock, state} or rejects with join-error payload. */
export async function joinAs(url, roomId, token, extra = {}) {
  const s = await connect(url);
  const state = once(s, 'room-state');
  const err = once(s, 'join-error');
  state.catch(() => {}); err.catch(() => {});
  s.emit('join-room', { roomId, token, ...extra });
  const r = await Promise.race([state.then((v) => ({ ok: v })), err.then((e) => ({ err: e }))]);
  if (r.err) { const e = new Error(r.err.code); e.payload = r.err; e.sock = s; throw e; }
  return { sock: s, state: r.ok };
}

export function closeAll() {
  for (const s of open) s.close();
  open.clear();
}
