'use strict';

const SENSITIVE = /authorization|cookie|token|invite|secret|password|dataurl|text|name/i;

function scrub(value, depth = 0) {
  if (value == null || depth > 6) return value;
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SENSITIVE.test(k) ? '[scrubbed]' : scrub(v, depth + 1);
    return out;
  }
  return value;
}

/**
 * Optional Sentry (@sentry/node is NOT a hard dependency). Returns {captureException} (no-op when disabled).
 * PII/PHI scrubbed: no request bodies, cookies, auth headers or user data; JWTs in URLs are stripped.
 */
function initSentry({ config, logger }) {
  const noop = { enabled: false, captureException() {}, flush: async () => {} };
  if (!config.sentryDsn) return noop;
  try {
    const Sentry = require('@sentry/node');
    Sentry.init({
      dsn: config.sentryDsn,
      environment: config.env,
      sendDefaultPii: false,
      beforeSend(event) {
        if (event.request) {
          delete event.request.data;
          delete event.request.cookies;
          delete event.request.headers;
          if (event.request.url) event.request.url = event.request.url.replace(/([?&])(pt|invite|token)=[^&]+/g, '$1$2=[scrubbed]');
          delete event.request.query_string;
        }
        delete event.user;
        if (event.extra) event.extra = scrub(event.extra);
        if (event.contexts) event.contexts = scrub(event.contexts);
        return event;
      },
    });
    logger.info('sentry initialised');
    return { enabled: true, captureException: (e) => Sentry.captureException(e), flush: (ms = 2000) => Sentry.flush(ms) };
  } catch (err) {
    logger.warn({ err: err.message }, 'SENTRY_DSN set but @sentry/node is not installed; error tracking disabled');
    return noop;
  }
}

module.exports = { initSentry, scrub };
