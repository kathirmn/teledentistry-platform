'use strict';
const http = require('http');
const crypto = require('crypto');
const { createLogger } = require('./logger');
const { createTokenService } = require('./tokens');
const { createIceService } = require('./ice');
const { createAudit } = require('./audit');
const { createMemoryStore, createRedisStore } = require('./room-store');
const { createHttpLimiters } = require('./rate-limit');
const { createHttpApi } = require('./http-api');
const { createSocketServer } = require('./socket');
const { buildSecurityHeaders } = require('./security-headers');
const { createAppMetrics } = require('./metrics');
const { createQosAggregator } = require('./qos-summary');
const { createSweeper } = require('./sweeper');
const { createStaticAssets } = require('./static-assets');
const { createInstitutionAuth } = require('./institution-auth');
const { createStaffAuth } = require('./staff-auth');
const { createSuperadminAuth } = require('./superadmin-auth');
const { createDbClient } = require('./db/client');
const { runMigrations } = require('./db/migrate');
const { createRepository } = require('./db/repository');

const LIMIT_SPECS = {
  general: { points: 120, duration: 60 },
  create: { points: 10, duration: 60 },
  join: { points: 20, duration: 60 },
  socketjoin: { points: 60, duration: 60 },
  admin: { points: 10, duration: 60 },
  institutionLogin: { points: 10, duration: 60 },
  superadminLogin: { points: 5, duration: 900 },
};

/** Node HTTP server tuning (keep-alive just above typical 60s LB idle timeouts). */
function tuneServer(server) {
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  // Node requires requestTimeout >= headersTimeout (or 0); API bodies get their own 30s read timeout in http-api.
  server.requestTimeout = 66_000;
  server.maxHeadersCount = 100;
  return server;
}

const sha = (v) => crypto.createHash('sha256').update(String(v)).digest();
function bearerMatches(req, expected) {
  const m = /^Bearer (.+)$/i.exec(String(req.headers.authorization || ''));
  return Boolean(m) && crypto.timingSafeEqual(sha(m[1]), sha(expected));
}

/** Tiny TTL cache for async health probes. */
function cached(fn, ttlMs, now = Date.now) {
  let at = 0;
  let val;
  let p = null;
  return () => {
    if (val !== undefined && now() - at < ttlMs) return Promise.resolve(val);
    if (!p) {
      p = Promise.resolve(fn())
        .then((v) => { val = v; at = now(); return v; })
        .finally(() => { p = null; });
    }
    return p;
  };
}

async function connectRedis(config, logger) {
  const { createClient } = require('redis');
  const client = createClient({ url: config.redisUrl, socket: { reconnectStrategy: (n) => Math.min(n * 200, 5000) } });
  client.on('error', (err) => logger.error({ err: err.message }, 'redis error'));
  await Promise.race([
    client.connect(),
    new Promise((_, rej) => setTimeout(() => rej(new Error('redis connect timeout (10s)')), 10_000)),
  ]);
  return client;
}

/**
 * Build the whole backend without binding any port.
 *
 * @param {object} opts
 * @param {object} opts.config        result of loadConfig().config
 * @param {Function|null} [opts.nextHandler]  (req,res)=>void. null/omitted => non-API routes return 404 (tests).
 * @param {object} [opts.logger]      pino logger (default: built from config)
 * @param {object} [opts.store]       room store override (default: memory, or Redis when config.redisUrl)
 * @param {object} [opts.audit]       audit override
 * @param {object} [opts.ice]         ice service override
 * @param {string|null} [opts.staticDir] absolute `.next/static` dir to serve precompressed (production)
 * @returns {Promise<{httpHandler, io, store, config, tokens, listen(port?,host?), attach(server), close()}>}
 */
async function createApp({ config, nextHandler = null, logger, store, audit, ice, redis, drainMs, sweepIntervalMs = 60_000, staticDir = null } = {}) {
  logger = logger || createLogger({ level: config.logLevel, pretty: !config.isProd && config.env !== 'test' });
  const ownsRedis = !redis && !store && Boolean(config.redisUrl);
  if (ownsRedis) redis = await connectRedis(config, logger);
  store = store || (redis ? createRedisStore({ client: redis, logger }) : createMemoryStore());
  const dbClient = createDbClient({ config, logger });
  if (dbClient.isEnabled()) {
    await runMigrations({ dbClient, config, logger });
  }
  const repository = createRepository({ dbClient, config });
  await repository.warmCache();

  audit = audit || createAudit({ config, logger, dbClient });
  await audit.init();
  const tokens = createTokenService(config);
  const metrics = createAppMetrics();
  const qos = createQosAggregator();
  ice = ice || createIceService({ config, logger, metrics });
  const limiters = createHttpLimiters({ redis, logger, specs: LIMIT_SPECS });
  // Precompressed, in-memory serving of immutable `/_next/static/*` build assets (production only; see static-assets.js).
  const staticAssets = staticDir ? createStaticAssets({ dir: staticDir, logger }) : null;
  const securityHeaderEntries = Object.entries(buildSecurityHeaders(config)); // built once, applied per request

  const healthChecks = async () => {
    let redisCheck = 'disabled';
    if (store.kind === 'redis') redisCheck = (await store.ping().catch(() => false)) ? 'ok' : 'down';
    return {
      redis: redisCheck,
      postgres: await audit.health(),
      xirsys: ice.health(),
      livekit: config.livekit ? 'ok' : 'disabled',
    };
  };

  // Readiness reuses cheap, cached probes (5s) so orchestrator polling never hammers Redis/Postgres.
  const readyChecks = cached(healthChecks, 5000);
  let shuttingDown = false;

  const hooks = {};
  const institutionAuth = createInstitutionAuth({ config, repository });
  const staffAuth = createStaffAuth({ config, repository });
  const superadminAuth = createSuperadminAuth({ config, logger });
  const api = createHttpApi({
    config,
    store,
    tokens,
    ice,
    audit,
    logger,
    limiters,
    healthChecks,
    readyChecks,
    isShuttingDown: () => shuttingDown,
    metrics,
    hooks,
    institutionAuth,
    staffAuth,
    superadminAuth,
    repository,
  });
  const sockets = createSocketServer({ config, store, tokens, ice, audit, logger, limiters, clientIp: api.clientIp, redis, metrics, qos, institutionAuth, staffAuth, repository });
  hooks.onPairingRevoked = sockets.revokeMobile;
  hooks.onSessionEnd = sockets.endRoom;
  hooks.listInstitutionRooms = sockets.listInstitutionRooms;
  hooks.disconnectInstitutionAdmins = sockets.disconnectInstitutionAdmins;
  hooks.getLiveStats = sockets.getLiveStats;
  hooks.notifyPreviewDemand = sockets.notifyPreviewDemand;
  hooks.listStaffChairs = sockets.listStaffChairs;
  hooks.disconnectInstitutionStaff = sockets.disconnectInstitutionStaff;
  hooks.onInstitutionPolicyUpdated = sockets.onInstitutionPolicyUpdated;
  hooks.validateStaffJoinToken = sockets.validateStaffJoinToken;
  const sweeper = createSweeper({
    store,
    logger,
    idleMs: config.roomIdleTtlMinutes * 60_000,
    intervalMs: sweepIntervalMs,
    onPurged: sockets.forgetRoom,
  });
  sweeper.start();
  const { io } = sockets;

  /** Prometheus scrape endpoint: not CORS-enabled; bearer-protected; hidden (404) in production without METRICS_TOKEN. */
  async function serveMetrics(req, res) {
    const deny = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(body);
    };
    if (req.method !== 'GET') return deny(405, 'Method not allowed');
    if (!config.metricsToken && config.isProd) return deny(404, 'Not found');
    if (config.metricsToken && !bearerMatches(req, config.metricsToken)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return deny(401, 'Unauthorized');
    }
    const body = await metrics.registry.render();
    res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  }

  async function httpHandler(req, res) {
    for (const [k, v] of securityHeaderEntries) res.setHeader(k, v);
    try {
      if (staticAssets && (await staticAssets.handle(req, res))) return;
      if (req.url === '/metrics' || (req.url || '').startsWith('/metrics?')) return serveMetrics(req, res);
      if (await api.handle(req, res)) return;
      if (nextHandler) return nextHandler(req, res);
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (err) {
      logger.error({ err: err && err.stack }, 'request handler failed');
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  }

  const servers = new Set();
  const attach = (server) => {
    tuneServer(server);
    io.attach(server);
    servers.add(server);
    return server;
  };
  const listen = (port = 0, host = '127.0.0.1') =>
    new Promise((resolve, reject) => {
      const server = http.createServer(httpHandler);
      server.once('error', reject);
      attach(server);
      server.listen(port, host, () => resolve(server));
    });

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    shuttingDown = true; // /api/health/ready -> 503 so the LB stops routing here
    sweeper.stop();
    // Stop accepting new connections; established ones keep running while sockets drain.
    for (const s of servers) if (s.listening) s.close();
    await sockets.close({ drainMs: drainMs ?? (config.env === 'test' ? 0 : 8000) });
    for (const s of servers) {
      if (typeof s.closeAllConnections === 'function') s.closeAllConnections();
      if (s.listening) await new Promise((r) => s.close(() => r()));
    }
    await store.close().catch(() => {});
    await audit.close().catch(() => {});
    await dbClient.close().catch(() => {});
    if (ownsRedis && redis) await redis.quit().catch(() => {});
  }

  return { httpHandler, io, store, config, tokens, api, listen, attach, close, logger, metrics, qos, sweeper, sockets, staticAssets, institutionAuth, superadminAuth, repository, dbClient };
}

module.exports = { createApp, tuneServer };
