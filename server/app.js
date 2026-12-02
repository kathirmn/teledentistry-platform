'use strict';
const http = require('http');
const { createLogger } = require('./logger');
const { createTokenService } = require('./tokens');
const { createIceService } = require('./ice');
const { createAudit } = require('./audit');
const { createMemoryStore, createRedisStore } = require('./room-store');
const { createHttpLimiters } = require('./rate-limit');
const { createHttpApi } = require('./http-api');
const { createSocketServer } = require('./socket');
const { buildSecurityHeaders } = require('./security-headers');

const LIMIT_SPECS = {
  general: { points: 120, duration: 60 },
  create: { points: 10, duration: 60 },
  join: { points: 20, duration: 60 },
  socketjoin: { points: 60, duration: 60 },
};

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
 * @returns {Promise<{httpHandler, io, store, config, tokens, listen(port?,host?), attach(server), close()}>}
 */
async function createApp({ config, nextHandler = null, logger, store, audit, ice, redis } = {}) {
  logger = logger || createLogger({ level: config.logLevel, pretty: !config.isProd && config.env !== 'test' });
  const ownsRedis = !redis && !store && Boolean(config.redisUrl);
  if (ownsRedis) redis = await connectRedis(config, logger);
  store = store || (redis ? createRedisStore({ client: redis, logger }) : createMemoryStore());
  audit = audit || createAudit({ config, logger });
  await audit.init();
  const tokens = createTokenService(config);
  ice = ice || createIceService({ config, logger });
  const limiters = createHttpLimiters({ redis, logger, specs: LIMIT_SPECS });
  const securityHeaders = buildSecurityHeaders(config);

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

  const hooks = {};
  const api = createHttpApi({ config, store, tokens, ice, audit, logger, limiters, healthChecks, hooks });
  const sockets = createSocketServer({ config, store, tokens, ice, audit, logger, limiters, clientIp: api.clientIp, redis });
  hooks.onPairingRevoked = sockets.revokeMobile;
  const { io } = sockets;

  async function httpHandler(req, res) {
    for (const [k, v] of Object.entries(securityHeaders)) res.setHeader(k, v);
    try {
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
    await sockets.close(); // closes the attached http servers too
    for (const s of servers) if (s.listening) await new Promise((r) => s.close(() => r()));
    await store.close().catch(() => {});
    await audit.close().catch(() => {});
    if (ownsRedis && redis) await redis.quit().catch(() => {});
  }

  return { httpHandler, io, store, config, tokens, api, listen, attach, close, logger };
}

module.exports = { createApp };
