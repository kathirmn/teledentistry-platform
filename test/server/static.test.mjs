// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import nodeHttp from 'node:http';
import zlib from 'node:zlib';
import { startApp } from './helpers.mjs';
const require = createRequire(import.meta.url);
const { acceptedEncodings, createStaticAssets } = require('../../server/static-assets');
const { createMemoryStore } = require('../../server/room-store');

/** Raw GET (no automatic decompression) so we can assert on the exact bytes/encoding sent. */
function raw(url, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = nodeHttp.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

const JS = `/* chunk */ ${'console.log("teledentistry static asset");\n'.repeat(400)}`;

describe('acceptedEncodings', () => {
  it('parses q-values and wildcards', () => {
    expect([...acceptedEncodings('gzip, deflate, br')]).toEqual(expect.arrayContaining(['gzip', 'br']));
    expect(acceptedEncodings('br;q=0, gzip;q=0.5').has('br')).toBe(false);
    expect(acceptedEncodings('br;q=0, gzip;q=0.5').has('gzip')).toBe(true);
    expect(acceptedEncodings('*').has('br')).toBe(true);
    expect(acceptedEncodings(undefined).size).toBe(0);
  });
});

describe('static asset fast path', () => {
  let dir;
  let ctx;
  let nextHits;
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-static-'));
    fs.mkdirSync(path.join(dir, 'chunks'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'css'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'chunks', 'app-abc123.js'), JS);
    fs.writeFileSync(path.join(dir, 'css', 'nopre.css'), `body{color:red}${' '.repeat(4000)}`); // never precompressed
    fs.writeFileSync(path.join(dir, 'media', 'font.woff2'), crypto.getRandomValues(new Uint8Array(3000)));
    // Real postbuild script, run against the fixture dir.
    execFileSync(process.execPath, [path.resolve('scripts/precompress.js'), dir], { stdio: 'pipe' });
    fs.rmSync(path.join(dir, 'css', 'nopre.css.br'));
    fs.rmSync(path.join(dir, 'css', 'nopre.css.gz'));
    nextHits = 0;
    ctx = await startApp(
      {},
      {
        staticDir: dir,
        nextHandler: (req, res) => {
          nextHits++;
          res.writeHead(299, { 'Content-Type': 'text/plain' });
          res.end('next');
        },
      }
    );
  });
  afterAll(async () => {
    await ctx.app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('precompress writes smaller .br and .gz siblings', () => {
    const f = path.join(dir, 'chunks', 'app-abc123.js');
    expect(fs.statSync(`${f}.br`).size).toBeLessThan(JS.length);
    expect(fs.statSync(`${f}.gz`).size).toBeLessThan(JS.length);
    expect(fs.existsSync(path.join(dir, 'media', 'font.woff2.br'))).toBe(false); // fonts are left alone
  });

  it('serves brotli when accepted, with immutable caching and correct bytes', async () => {
    const r = await raw(`${ctx.url}/_next/static/chunks/app-abc123.js`, { 'Accept-Encoding': 'gzip, deflate, br' });
    expect(r.status).toBe(200);
    expect(r.headers['content-encoding']).toBe('br');
    expect(r.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(r.headers['content-type']).toMatch(/javascript/);
    expect(r.headers.vary).toBe('Accept-Encoding');
    expect(Number(r.headers['content-length'])).toBe(r.body.length);
    expect(zlib.brotliDecompressSync(r.body).toString()).toBe(JS);
    expect(r.headers['x-content-type-options']).toBe('nosniff'); // security headers still applied
  });

  it('falls back to gzip, then identity', async () => {
    const g = await raw(`${ctx.url}/_next/static/chunks/app-abc123.js`, { 'Accept-Encoding': 'gzip' });
    expect(g.headers['content-encoding']).toBe('gzip');
    expect(zlib.gunzipSync(g.body).toString()).toBe(JS);
    const i = await raw(`${ctx.url}/_next/static/chunks/app-abc123.js`);
    expect(i.headers['content-encoding']).toBeUndefined();
    expect(i.body.toString()).toBe(JS);
  });

  it('answers 304 for a matching ETag and supports HEAD', async () => {
    const first = await raw(`${ctx.url}/_next/static/chunks/app-abc123.js`, { 'Accept-Encoding': 'br' });
    const again = await raw(`${ctx.url}/_next/static/chunks/app-abc123.js`, { 'Accept-Encoding': 'br', 'If-None-Match': first.headers.etag });
    expect(again.status).toBe(304);
    expect(again.body.length).toBe(0);
    const head = await raw(`${ctx.url}/_next/static/chunks/app-abc123.js`, { 'Accept-Encoding': 'br' }, 'HEAD');
    expect(head.status).toBe(200);
    expect(head.headers['content-length']).toBe(first.headers['content-length']);
  });

  it('serves already-compressed fonts as-is without Vary', async () => {
    const r = await raw(`${ctx.url}/_next/static/media/font.woff2`, { 'Accept-Encoding': 'br' });
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('font/woff2');
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(r.body.length).toBe(3000);
  });

  it('defers to Next for misses, traversal, non-GET and un-precompressed text', async () => {
    const before = nextHits;
    expect((await raw(`${ctx.url}/_next/static/chunks/missing.js`)).status).toBe(299);
    expect((await raw(`${ctx.url}/_next/static/..%2f..%2fpackage.json`)).status).toBe(299);
    expect((await raw(`${ctx.url}/_next/static/chunks/app-abc123.js`, {}, 'POST')).status).not.toBe(200);
    expect((await raw(`${ctx.url}/_next/static/css/nopre.css`, { 'Accept-Encoding': 'gzip' })).status).toBe(299);
    // ...but a client that accepts no compression still gets the file directly
    expect((await raw(`${ctx.url}/_next/static/css/nopre.css`)).status).toBe(200);
    expect(nextHits - before).toBe(4);
  });

  it('is disabled (null) when the build dir is missing', () => {
    expect(createStaticAssets({ dir: path.join(dir, 'nope') })).toBeNull();
  });
});

describe('store.getEpochs', () => {
  it('returns both revocation epochs in one call', async () => {
    const store = createMemoryStore();
    expect(await store.getEpochs('CASE-NONE00')).toEqual({ roomEpoch: 0, pairingEpoch: 0 });
    await store.ensureRoom('CASE-EPOCH0');
    await store.bumpPairingEpoch('CASE-EPOCH0');
    await store.endRoom('CASE-EPOCH0');
    expect(await store.getEpochs('CASE-EPOCH0')).toEqual({ roomEpoch: 1, pairingEpoch: 1 });
  });
});
