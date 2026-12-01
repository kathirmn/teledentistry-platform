'use strict';
const pino = require('pino');

/**
 * Structured JSON logger. Pretty output only outside production (pino-pretty transport).
 * Authorization headers and tokens are redacted defensively.
 */
function createLogger({ level = 'info', pretty = false, name = 'teledentistry' } = {}) {
  const opts = {
    level,
    base: { service: name },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: ['req.headers.authorization', 'headers.authorization', 'token', '*.token', 'pairingToken', '*.pairingToken', 'invite', '*.invite'],
      censor: '[redacted]',
    },
  };
  if (pretty && level !== 'silent') {
    try {
      return pino({ ...opts, transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:HH:MM:ss.l', ignore: 'pid,hostname,service' } } });
    } catch {
      /* fall through to JSON */
    }
  }
  return pino(opts);
}

module.exports = { createLogger };
