'use strict';
/**
 * Process entry: Next.js request handler + REST API + Socket.IO signalling.
 * All backend logic lives in ./server/*.js (see server/app.js createApp for in-process testing).
 */
const { loadEnvConfig } = require('@next/env');
loadEnvConfig(process.cwd());

const { createServer: createHttpsServer } = require('https');
const { parse } = require('url');
const { loadConfig } = require('./server/config');
const { createLogger } = require('./server/logger');
const { initSentry } = require('./server/sentry');
const { getLocalNetworkIp } = require('./server/net');
const { createApp } = require('./server/app');

async function main() {
  let loaded;
  try {
    loaded = loadConfig(process.env);
  } catch (err) {
    // Logger needs config for level; fall back to stderr JSON and fail fast.
    process.stderr.write(JSON.stringify({ level: 'fatal', msg: err.message }) + '\n');
    process.exit(1);
  }
  const base = loaded.config;
  const localIp = base.isProd ? null : getLocalNetworkIp();
  const config = Object.freeze({ ...base, localIp });
  const logger = createLogger({ level: config.logLevel, pretty: !config.isProd });
  loaded.warnings.forEach((w) => logger.warn(w));
  const sentry = initSentry({ config, logger });

  const next = require('next');
  const nextApp = next({ dev: !config.isProd });
  const nextHandle = nextApp.getRequestHandler();
  await nextApp.prepare();

  const app = await createApp({
    config,
    logger,
    nextHandler: (req, res) => nextHandle(req, res, parse(req.url, true)),
    // Production: serve hashed build assets precompressed from memory (falls back to Next per request when it can't).
    staticDir: config.isProd ? require('path').join(__dirname, '.next', 'static') : null,
  });

  const http = require('http');
  const httpServer = http.createServer(app.httpHandler);
  app.attach(httpServer);

  let httpsServer = null;
  if (config.enableLocalHttps) {
    try {
      const selfsigned = require('selfsigned');
      logger.info({ localIp }, 'generating self-signed dev certificate (ENABLE_LOCAL_HTTPS=true)');
      const altNames = [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }];
      if (localIp && localIp !== 'localhost') altNames.push({ type: 7, ip: localIp });
      const pems = await selfsigned.generate([{ name: 'commonName', value: localIp || 'localhost' }], {
        days: 365,
        keySize: 2048,
        algorithm: 'sha256',
        extensions: [{ name: 'subjectAltName', altNames }],
      });
      httpsServer = createHttpsServer({ key: pems.private, cert: pems.cert }, app.httpHandler);
      app.attach(httpsServer);
    } catch (err) {
      logger.warn({ err: err.message }, 'failed to create local HTTPS server');
    }
  }

  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(config.port, config.host, resolve);
  });
  if (httpsServer) await new Promise((r) => httpsServer.listen(config.httpsPort, config.host, r));

  logger.info({ port: config.port, env: config.env, appUrl: config.appUrl, store: app.store.kind, tls: Boolean(httpsServer) }, 'teledentistry server listening');
  if (!config.isProd) {
    logger.info(`PC:     http://localhost:${config.port}`);
    if (localIp) logger.info(`LAN:    http://${localIp}:${config.port}`);
    if (httpsServer) logger.info(`Mobile: https://${localIp}:${config.httpsPort}`);
  }

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    const force = setTimeout(() => {
      logger.error('shutdown timed out, forcing exit');
      process.exit(1);
    }, 15_000); // 8s socket drain + http/redis/pg close
    force.unref();
    try {
      await app.close();
      if (typeof nextApp.close === 'function') await Promise.resolve(nextApp.close()).catch(() => {});
      await sentry.flush();
      logger.info('shutdown complete');
      process.exit(0);
    } catch (err) {
      logger.error({ err: err.message }, 'error during shutdown');
      process.exit(1);
    }
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason && reason.stack ? reason.stack : String(reason) }, 'unhandledRejection');
    sentry.captureException(reason);
  });
  process.on('uncaughtException', (err) => {
    logger.fatal({ err: err.stack }, 'uncaughtException');
    sentry.captureException(err);
    shutdown('uncaughtException');
  });
}

main().catch((err) => {
  process.stderr.write(JSON.stringify({ level: 'fatal', msg: 'startup failed', err: err && err.stack }) + '\n');
  process.exit(1);
});
