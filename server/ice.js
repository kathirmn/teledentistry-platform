'use strict';
const crypto = require('crypto');

const GOOGLE_STUN = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

/**
 * ICE server provider. Order: Xirsys (TLS verified) -> coturn REST shared secret -> static TURN -> Google STUN.
 * Xirsys: single-flight fetch (concurrent callers share one promise), stale-while-revalidate cache
 * (fresh for cacheMs; after that the stale copy is served instantly while ONE background refresh runs),
 * and a short failure back-off so an outage does not make every join wait on a 5s timeout.
 * Returns { iceServers, ttlSeconds }.
 */
function createIceService({ config, logger, fetchImpl = globalThis.fetch, metrics = null, now = Date.now, cacheMs = 10 * 60 * 1000, failBackoffMs = 15_000 }) {
  let cache = null; // { servers, fetchedAt }
  let inflight = null;
  let lastXirsysOk = null; // null = never tried
  let lastFailAt = -Infinity;
  const okC = metrics && metrics.xirsysFetch.child('success');
  const failC = metrics && metrics.xirsysFetch.child('failure');

  async function fetchXirsys() {
    const x = config.xirsys;
    const auth = Buffer.from(`${x.ident}:${x.secret}`).toString('base64');
    const res = await fetchImpl(new URL(`/_turn/${encodeURIComponent(x.channel)}`, x.gateway).toString() + '?webrtc=1', {
      method: 'PUT',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'urls' }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`Xirsys HTTP ${res.status}`);
    const data = await res.json();
    const servers = data && data.v && data.v.iceServers;
    // Xirsys may return a single object or an array.
    const list = Array.isArray(servers) ? servers : servers ? [servers] : null;
    if (data.s !== 'ok' || !list || !list.length) throw new Error(`Invalid Xirsys response (${data && (data.e || data.s)})`);
    return list;
  }

  function refresh() {
    if (!inflight) {
      inflight = fetchXirsys()
        .then((servers) => {
          cache = { servers, fetchedAt: now() };
          lastXirsysOk = true;
          if (okC) okC.inc();
          const hasTls443 = servers.some((s) => [].concat(s.urls || s.url || []).some((u) => /^turns:.*:443\?transport=tcp/.test(u)));
          logger.info({ count: servers.length, hasTls443 }, 'xirsys ice servers fetched');
          if (!hasTls443) logger.warn('Xirsys response has no turns:...:443?transport=tcp entry; strict firewalls may fail');
          return cache;
        })
        .catch((err) => {
          lastXirsysOk = false;
          lastFailAt = now();
          if (failC) failC.inc();
          logger.warn({ err: err.message }, 'xirsys fetch failed');
          return cache; // stale cache if any
        })
        .finally(() => {
          inflight = null;
        });
    }
    return inflight;
  }

  async function getXirsys() {
    const t = now();
    if (cache && t - cache.fetchedAt < cacheMs) return cache;
    if (cache) {
      // stale-while-revalidate: answer immediately, refresh in the background (single flight)
      if (!inflight && t - lastFailAt >= failBackoffMs) refresh();
      return cache;
    }
    if (!inflight && lastXirsysOk === false && t - lastFailAt < failBackoffMs) return null; // recently failed, no cache: use fallback
    return refresh();
  }

  function coturn(label) {
    const t = config.turn;
    if (!t.urls.length) return null;
    if (t.sharedSecret) {
      const expiry = Math.floor(Date.now() / 1000) + t.ttlSeconds;
      const username = `${expiry}:${String(label || 'anon').slice(0, 64)}`;
      const credential = crypto.createHmac('sha1', t.sharedSecret).update(username).digest('base64');
      return { servers: [{ urls: t.urls, username, credential }], ttlSeconds: t.ttlSeconds };
    }
    if (t.username && t.credential) {
      return { servers: [{ urls: t.urls, username: t.username, credential: t.credential }], ttlSeconds: 3600 };
    }
    return null;
  }

  /** @param {{label?: string}} [opts] label becomes the coturn username suffix (participant id). */
  async function getIceServers({ label } = {}) {
    if (config.xirsys) {
      const c = await getXirsys();
      if (c) {
        const age = Math.floor((now() - c.fetchedAt) / 1000);
        return { iceServers: c.servers, ttlSeconds: Math.max(60, config.xirsys.credentialTtlSeconds - age) };
      }
    }
    const t = coturn(label);
    if (t) return { iceServers: [...t.servers, GOOGLE_STUN[0]], ttlSeconds: t.ttlSeconds };
    return { iceServers: GOOGLE_STUN, ttlSeconds: 3600 };
  }

  return {
    getIceServers,
    /** 'ok' | 'down' | 'disabled' for /api/health */
    health: () => (!config.xirsys ? 'disabled' : lastXirsysOk === false ? 'down' : 'ok'),
  };
}

module.exports = { createIceService, GOOGLE_STUN };
