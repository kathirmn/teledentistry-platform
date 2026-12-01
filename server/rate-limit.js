'use strict';
const { RateLimiterMemory, RateLimiterRedis } = require('rate-limiter-flexible');

/**
 * Creates named HTTP limiters (per-IP). Redis-backed when a redis client is given (memory insurance on failure).
 * limit(name, key) resolves {ok:true} or {ok:false, retryAfterSec}.
 */
function createHttpLimiters({ redis, logger, specs }) {
  const limiters = {};
  for (const [name, { points, duration }] of Object.entries(specs)) {
    const mem = new RateLimiterMemory({ points, duration, keyPrefix: `rl:${name}` });
    limiters[name] = redis
      ? new RateLimiterRedis({ storeClient: redis, useRedisPackage: true, points, duration, keyPrefix: `td:rl:${name}`, insuranceLimiter: mem })
      : mem;
  }
  return {
    async limit(name, key) {
      try {
        await limiters[name].consume(key);
        return { ok: true };
      } catch (rej) {
        if (rej && typeof rej.msBeforeNext === 'number') return { ok: false, retryAfterSec: Math.max(1, Math.ceil(rej.msBeforeNext / 1000)) };
        logger.warn({ err: rej && rej.message, limiter: name }, 'rate limiter error (failing open)');
        return { ok: true };
      }
    },
  };
}

/** Simple synchronous per-socket token bucket. */
function createBucket(ratePerSec, burst = ratePerSec) {
  let tokens = burst;
  let last = Date.now();
  return () => {
    const now = Date.now();
    tokens = Math.min(burst, tokens + ((now - last) / 1000) * ratePerSec);
    last = now;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

module.exports = { createHttpLimiters, createBucket };
