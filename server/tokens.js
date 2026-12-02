'use strict';
const crypto = require('crypto');
const { SignJWT, jwtVerify } = require('jose');

const ISSUER = 'teledentistry';

class TokenError extends Error {
  constructor(message, code = 'UNAUTHORIZED') {
    super(message);
    this.name = 'TokenError';
    this.code = code;
  }
}

const newId = (prefix) => `${prefix}-${crypto.randomUUID()}`;

/**
 * HS256 JWT service for room / invite / pairing tokens (see src/lib/protocol.ts).
 *  - room:    {kind,roomId,role,name,sub,jti,exp,re[,pe]}   12h. `re` = room epoch (bumped when the consultation is ended). `pe` (pairing epoch) only on mobile-cam tokens.
 *  - invite:  {kind,roomId,role:'senior-doctor',jti,exp}  24h, multi-use.
 *  - pairing: {kind,roomId,pe,jti,exp}                     5min, single use (jti consumed in room store).
 */
function createTokenService(config) {
  const key = new TextEncoder().encode(config.roomTokenSecret);
  const ttl = config.tokenTtlSeconds;

  async function sign(kind, claims, ttlSeconds, { sub, jti } = {}) {
    const now = Math.floor(Date.now() / 1000);
    const exp = now + ttlSeconds;
    let jwt = new SignJWT({ kind, ...claims })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(ISSUER)
      .setIssuedAt(now)
      .setExpirationTime(exp)
      .setJti(jti || newId('t'));
    if (sub) jwt = jwt.setSubject(sub);
    return { token: await jwt.sign(key), expiresAt: exp * 1000 };
  }

  async function verify(token, expectedKind) {
    if (typeof token !== 'string' || token.length === 0 || token.length > 4096) throw new TokenError('Malformed token');
    let payload;
    try {
      ({ payload } = await jwtVerify(token, key, { issuer: ISSUER, algorithms: ['HS256'] }));
    } catch (err) {
      throw new TokenError(err && err.code === 'ERR_JWT_EXPIRED' ? 'Token expired' : 'Invalid token');
    }
    if (payload.kind !== expectedKind) throw new TokenError('Wrong token kind');
    if (typeof payload.roomId !== 'string' || typeof payload.jti !== 'string') throw new TokenError('Invalid token claims');
    return payload;
  }

  return {
    TokenError,
    newParticipantId: () => newId('p'),
    signRoom: ({ roomId, role, name, sub, pe, re = 0 }) =>
      sign('room', { roomId, role, name, re, ...(pe !== undefined ? { pe } : {}) }, ttl.room, { sub }),
    signInvite: ({ roomId }) => sign('invite', { roomId, role: 'senior-doctor' }, ttl.invite),
    signPairing: ({ roomId, pe }) => sign('pairing', { roomId, pe }, ttl.pairing),
    verifyRoom: async (token) => {
      const p = await verify(token, 'room');
      if (!p.sub || !['junior-dentist', 'senior-doctor', 'mobile-cam'].includes(p.role) || typeof p.name !== 'string') {
        throw new TokenError('Invalid token claims');
      }
      return p;
    },
    verifyInvite: async (token) => {
      const p = await verify(token, 'invite');
      if (p.role !== 'senior-doctor') throw new TokenError('Invalid token claims');
      return p;
    },
    verifyPairing: async (token) => {
      const p = await verify(token, 'pairing');
      if (typeof p.pe !== 'number') throw new TokenError('Invalid token claims');
      return p;
    },
  };
}

module.exports = { createTokenService, TokenError };
