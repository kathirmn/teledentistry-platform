'use strict';

function hostOf(u) {
  try {
    return new URL(u).host;
  } catch {
    return null;
  }
}

/** Build the header map applied to every response. */
function buildSecurityHeaders(config) {
  const connect = ["'self'", 'wss:', 'ws:' ].filter((s) => (config.isProd ? s !== 'ws:' : true));
  if (config.xirsys) connect.push(`https://${hostOf(config.xirsys.gateway)}`, `https://*.xirsys.com`, 'https://*.xirsys.net');
  if (config.livekit) {
    const h = hostOf(config.livekit.url.replace(/^ws/, 'http'));
    if (h) connect.push(`wss://${h}`, `https://${h}`);
  }
  connect.push('stun:*', 'turn:*', 'turns:*');
  const scriptSrc = config.isProd ? "'self' 'unsafe-inline'" : "'self' 'unsafe-inline' 'unsafe-eval'";
  const csp = [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob: mediastream:",
    "font-src 'self' data:",
    `connect-src ${connect.join(' ')} blob: data:`,
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
  const h = {
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
  if (config.isProd) h['Strict-Transport-Security'] = 'max-age=63072000; includeSubDomains';
  return h;
}

module.exports = { buildSecurityHeaders };
