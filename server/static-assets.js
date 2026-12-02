'use strict';
/**
 * Fast path for Next.js hashed build assets (`/_next/static/*`).
 *
 * Why: through a custom server, Next gzips every static chunk on every request (CPU per hit) and never serves brotli.
 * The build output is immutable, so we index it once at startup and serve the `.br` / `.gz` siblings written by
 * `scripts/precompress.js` (postbuild) straight from memory with `immutable` caching and ETag/304 support.
 *
 * Anything we cannot serve better (unknown file, unknown type, compressible file without a usable precompressed
 * variant) returns false so the caller falls through to Next — behaviour is never worse than before.
 */
const fs = require('fs');
const path = require('path');

const PREFIX = '/_next/static/';
const IMMUTABLE = 'public, max-age=31536000, immutable';

const TYPES = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
};
/** Text-like types that benefit from compression (fonts/images are already compressed). */
const COMPRESSIBLE = new Set(['.js', '.mjs', '.css', '.json', '.map', '.txt', '.svg']);

/**
 * Parse Accept-Encoding into the set of encodings with q > 0.
 * @param {string|undefined} header
 * @returns {Set<string>}
 */
function acceptedEncodings(header) {
  const out = new Set();
  if (!header) return out;
  for (const part of String(header).split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    if (q && !(Number(q.slice(2)) > 0)) continue;
    out.add(name);
  }
  if (out.has('*')) out.add('br').add('gzip');
  return out;
}

function walk(dir, base, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, base, out);
    else if (e.isFile()) out.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return out;
}

/**
 * @param {object} opts
 * @param {string} opts.dir  absolute path of `.next/static`
 * @param {object} [opts.logger]
 * @param {number} [opts.memoryBudgetBytes]  total bytes kept in memory (larger/overflow files are streamed)
 * @param {number} [opts.maxInMemoryFileBytes]
 * @returns {{handle(req, res): Promise<boolean>, size: number, stats(): object} | null}  null when dir is missing
 */
function createStaticAssets({ dir, logger, memoryBudgetBytes = 48 * 1024 * 1024, maxInMemoryFileBytes = 2 * 1024 * 1024 } = {}) {
  if (!dir || !fs.existsSync(dir)) return null;
  const files = walk(dir, dir, []);
  const present = new Set(files);

  /** rel -> { type, compressible, variants: { identity, br?, gzip? } } ; variant = {abs, size, etag, buf?} */
  const index = new Map();
  const variant = (rel, enc) => {
    const abs = path.join(dir, rel);
    const st = fs.statSync(abs);
    return { abs, size: st.size, etag: `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}${enc ? `-${enc}` : ''}"`, buf: null };
  };
  for (const rel of files) {
    if (rel.endsWith('.br') || rel.endsWith('.gz')) continue;
    const ext = path.extname(rel).toLowerCase();
    const type = TYPES[ext];
    if (!type) continue;
    const entry = { type, compressible: COMPRESSIBLE.has(ext), variants: { identity: variant(rel, '') } };
    if (present.has(`${rel}.br`)) entry.variants.br = variant(`${rel}.br`, 'br');
    if (present.has(`${rel}.gz`)) entry.variants.gzip = variant(`${rel}.gz`, 'gz');
    index.set(rel, entry);
  }

  let memoryUsed = 0;
  let hits = 0;
  let notModified = 0;
  const precompressed = [...index.values()].filter((e) => e.variants.br || e.variants.gzip).length;
  logger?.info({ files: index.size, precompressed }, 'static asset fast path ready');

  /** Load a variant into memory once (bounded); returns the Buffer or null to stream. */
  async function bufferOf(v) {
    if (v.buf) return v.buf;
    if (v.size > maxInMemoryFileBytes || memoryUsed + v.size > memoryBudgetBytes) return null;
    const buf = await fs.promises.readFile(v.abs);
    if (!v.buf) {
      v.buf = buf;
      memoryUsed += buf.length;
    }
    return v.buf;
  }

  function choose(entry, accept) {
    if (accept.has('br') && entry.variants.br) return ['br', entry.variants.br];
    if (accept.has('gzip') && entry.variants.gzip) return ['gzip', entry.variants.gzip];
    // A compressible file the client wants compressed but we have no precompressed copy for: let Next gzip it.
    if (entry.compressible && (accept.has('gzip') || accept.has('br'))) return null;
    return ['identity', entry.variants.identity];
  }

  async function handle(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    const url = req.url || '';
    if (!url.startsWith(PREFIX)) return false;
    const q = url.indexOf('?');
    let rel;
    try {
      rel = decodeURIComponent(url.slice(PREFIX.length, q === -1 ? undefined : q));
    } catch {
      return false;
    }
    // The index only contains real files under `dir`, so traversal attempts simply miss. Belt and braces anyway.
    if (!rel || rel.includes('\0') || rel.split('/').includes('..')) return false;
    const entry = index.get(rel);
    if (!entry) return false;

    const picked = choose(entry, acceptedEncodings(req.headers['accept-encoding']));
    if (!picked) return false;
    const [enc, v] = picked;

    res.setHeader('Content-Type', entry.type);
    res.setHeader('Cache-Control', IMMUTABLE);
    res.setHeader('ETag', v.etag);
    if (entry.compressible) res.setHeader('Vary', 'Accept-Encoding');
    if (enc !== 'identity') res.setHeader('Content-Encoding', enc);

    const inm = req.headers['if-none-match'];
    if (inm && String(inm).split(',').some((t) => t.trim().replace(/^W\//, '') === v.etag)) {
      notModified++;
      res.statusCode = 304;
      res.end();
      return true;
    }

    res.setHeader('Content-Length', v.size);
    res.statusCode = 200;
    hits++;
    if (req.method === 'HEAD') {
      res.end();
      return true;
    }
    const buf = await bufferOf(v).catch(() => null);
    if (buf) {
      res.end(buf);
      return true;
    }
    await new Promise((resolve) => {
      const stream = fs.createReadStream(v.abs);
      stream.on('error', (err) => {
        logger?.warn({ err: err.message, file: rel }, 'static asset stream failed');
        res.destroy(err);
        resolve();
      });
      res.on('close', resolve);
      stream.pipe(res);
    });
    return true;
  }

  return {
    handle,
    size: index.size,
    stats: () => ({ files: index.size, precompressed, memoryUsed, hits, notModified }),
  };
}

module.exports = { createStaticAssets, acceptedEncodings };
