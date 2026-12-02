#!/usr/bin/env node
'use strict';
/**
 * postbuild: write `.br` (quality 11) and `.gz` (level 9) siblings for compressible Next build assets so the server
 * (server/static-assets.js) can serve them with zero per-request compression CPU. Idempotent; skips tiny files and
 * variants that would not be smaller than the original.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

const dir = path.resolve(process.argv[2] || path.join(process.cwd(), '.next', 'static'));
const EXT = /\.(m?js|css|json|map|txt|svg)$/i;
const MIN_BYTES = 1024;

function walk(d, out = []) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile() && EXT.test(e.name)) out.push(p);
  }
  return out;
}

async function main() {
  if (!fs.existsSync(dir)) {
    console.log(`[precompress] ${dir} not found, skipping`);
    return;
  }
  const t0 = Date.now();
  let raw = 0;
  let br = 0;
  let gz = 0;
  let n = 0;
  const files = walk(dir);
  // Bounded concurrency keeps memory flat on CI runners.
  const queue = files.slice();
  const worker = async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      const buf = await fs.promises.readFile(f);
      if (buf.length < MIN_BYTES) continue;
      const [b, g] = await Promise.all([
        brotli(buf, {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
            [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
            [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length,
          },
        }),
        gzip(buf, { level: 9 }),
      ]);
      raw += buf.length;
      n++;
      if (b.length < buf.length) {
        await fs.promises.writeFile(`${f}.br`, b);
        br += b.length;
      }
      if (g.length < buf.length) {
        await fs.promises.writeFile(`${f}.gz`, g);
        gz += g.length;
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  const kb = (x) => `${(x / 1024).toFixed(0)} kB`;
  console.log(`[precompress] ${n} files, ${kb(raw)} -> br ${kb(br)} / gzip ${kb(gz)} in ${Date.now() - t0} ms`);
}

main().catch((err) => {
  // Never fail the build over this: the server falls back to Next's on-the-fly gzip.
  console.warn('[precompress] failed:', err && err.message);
});
