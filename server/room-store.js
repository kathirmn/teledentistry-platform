'use strict';
const crypto = require('crypto');

/**
 * Room store interface (all methods async):
 *   ensureRoom(roomId, init?)                  -> room {id, createdAt, pairingEpoch, recording}
 *   getRoom(roomId)                            -> room | null
 *   addParticipant(roomId, p, {maxSenior})     -> {ok:true, participant, replaced|null} | {ok:false, reason:'ROOM_FULL'}
 *        p = {id(sub), name, role, socketId, joinedAt}; participant gets monotonic streamEpoch (per room+sub).
 *        Same sub re-joining replaces the previous entry (returned as `replaced` so caller can kick its socket).
 *   removeParticipant(roomId, sub, socketId)   -> removed participant | null (no-op if socketId is not the current one)
 *   listParticipants(roomId)                   -> participant[]
 *   touch(entries[{roomId,sub}])               -> heartbeat (Redis impl expires un-touched entries)
 *   setRecording / getRecording
 *   getPairingEpoch / bumpPairingEpoch
 *   getRoomEpoch / endRoom(roomId) -> {epoch,createdAt,endedAt}   (consultation ended: epoch bump invalidates room tokens)
 *   sweepIdle({idleMs, endedRetentionMs}) -> purged roomIds
 *   consumeJti(roomId, jti, ttlSeconds)        -> true the first time, false afterwards (single-use tokens)
 *   ping() / close()
 */

const DAY = 24 * 3600;
const HEARTBEAT_STALE_MS = 90_000;

function seniorCap(livekit) {
  return livekit ? 4 : 1;
}

function seniorCapForRoom(livekit, roomMeta) {
  if (livekit) return 4;
  return roomMeta && roomMeta.institutionId ? 2 : 1;
}

function checkCaps(list, p, maxSenior) {
  // `list` already excludes the participant with the same sub (they are being replaced)
  const count = (r) => list.filter((x) => x.role === r).length;
  if (p.role === 'junior-dentist' && count('junior-dentist') >= 1) return false;
  if (p.role === 'mobile-cam' && count('mobile-cam') >= 1) return false;
  if (p.role === 'senior-doctor' && count('senior-doctor') >= maxSenior) return false;
  return true;
}

// ---------------------------------------------------------------------------
function createMemoryStore({ now = Date.now } = {}) {
  const rooms = new Map(); // id -> {room, participants: Map<sub,p>, epochs: Map<sub,n>, jtis: Map<jti,expMs>}
  const get = (id) => rooms.get(id);

  const sweep = setInterval(() => {
    const t = now();
    for (const [id, r] of rooms) {
      for (const [j, exp] of r.jtis) if (exp < t) r.jtis.delete(j);
      if (r.participants.size === 0 && t - r.room.lastActivity > DAY * 1000) rooms.delete(id);
    }
  }, 5 * 60 * 1000);
  sweep.unref();

  return {
    kind: 'memory',
    async ensureRoom(roomId, init = {}) {
      let r = get(roomId);
      if (!r) {
        r = {
          room: {
            id: roomId,
            createdAt: now(),
            pairingEpoch: 0,
            recording: null,
            lastActivity: now(),
            institutionId: null,
            departmentId: null,
            departmentName: null,
            chairLabel: null,
            departmentLabel: null,
            ...init,
          },
          participants: new Map(),
          epochs: new Map(),
          jtis: new Map(),
        };
        rooms.set(roomId, r);
      } else if (init && (init.institutionId !== undefined || init.departmentLabel !== undefined || init.departmentId !== undefined || init.chairLabel !== undefined)) {
        if (init.institutionId !== undefined && !r.room.institutionId) r.room.institutionId = init.institutionId;
        if (init.departmentId !== undefined && !r.room.departmentId) r.room.departmentId = init.departmentId;
        if (init.departmentName !== undefined && !r.room.departmentName) r.room.departmentName = init.departmentName;
        if (init.chairLabel !== undefined && !r.room.chairLabel) r.room.chairLabel = init.chairLabel;
        if (init.departmentLabel !== undefined && !r.room.departmentLabel) r.room.departmentLabel = init.departmentLabel;
      }
      return { ...r.room };
    },
    async listRoomsByInstitution(institutionId) {
      if (!institutionId) return [];
      const out = [];
      for (const r of rooms.values()) {
        if (r.room.institutionId === institutionId && !r.room.endedAt) {
          out.push({ ...r.room });
        }
      }
      return out;
    },
    async getRoom(roomId) {
      const r = get(roomId);
      return r ? { ...r.room } : null;
    },
    async addParticipant(roomId, p, { maxSenior }) {
      await this.ensureRoom(roomId);
      const r = get(roomId);
      const old = r.participants.get(p.id) || null;
      const others = [...r.participants.values()].filter((x) => x.id !== p.id);
      if (!checkCaps(others, p, maxSenior)) return { ok: false, reason: 'ROOM_FULL' };
      const streamEpoch = (r.epochs.get(p.id) || 0) + 1;
      r.epochs.set(p.id, streamEpoch);
      const participant = { ...p, streamEpoch };
      r.participants.set(p.id, participant);
      r.room.lastActivity = now();
      return { ok: true, participant, replaced: old };
    },
    async removeParticipant(roomId, sub, socketId) {
      const r = get(roomId);
      const cur = r && r.participants.get(sub);
      if (!cur || cur.socketId !== socketId) return null;
      r.participants.delete(sub);
      r.room.lastActivity = now();
      if (r.participants.size === 0) r.room.recording = null;
      return cur;
    },
    async listParticipants(roomId) {
      const r = get(roomId);
      return r ? [...r.participants.values()] : [];
    },
    async touch() {},
    async setRecording(roomId, rec) {
      const r = get(roomId);
      if (r) r.room.recording = rec;
    },
    async getRecording(roomId) {
      const r = get(roomId);
      return r ? r.room.recording : null;
    },
    async getPairingEpoch(roomId) {
      const r = get(roomId);
      return r ? r.room.pairingEpoch : 0;
    },
    async bumpPairingEpoch(roomId) {
      await this.ensureRoom(roomId);
      const r = get(roomId);
      r.room.pairingEpoch += 1;
      return r.room.pairingEpoch;
    },
    async consumeJti(roomId, jti, ttlSeconds) {
      await this.ensureRoom(roomId);
      const r = get(roomId);
      const t = now();
      const exp = r.jtis.get(jti);
      if (exp && exp > t) return false;
      r.jtis.set(jti, t + ttlSeconds * 1000);
      return true;
    },
    async getRoomEpoch(roomId) {
      const r = get(roomId);
      return r ? r.room.roomEpoch || 0 : 0;
    },
    /** Both revocation epochs in one call (join hot path). */
    async getEpochs(roomId) {
      const r = get(roomId);
      return r ? { roomEpoch: r.room.roomEpoch || 0, pairingEpoch: r.room.pairingEpoch || 0 } : { roomEpoch: 0, pairingEpoch: 0 };
    },
    async endRoom(roomId) {
      await this.ensureRoom(roomId);
      const r = get(roomId);
      r.room.roomEpoch = (r.room.roomEpoch || 0) + 1;
      r.room.endedAt = now();
      r.room.recording = null;
      r.participants.clear();
      return { epoch: r.room.roomEpoch, createdAt: r.room.createdAt, endedAt: r.room.endedAt };
    },
    /** Purge rooms with no participants idle > idleMs; ended rooms are kept for endedRetentionMs (stale-token tombstone). */
    async sweepIdle({ idleMs, endedRetentionMs = 13 * 3600 * 1000 }) {
      const t = now();
      const purged = [];
      for (const [id, r] of rooms) {
        if (r.participants.size) continue;
        const limit = r.room.endedAt ? endedRetentionMs : idleMs;
        const since = r.room.endedAt || r.room.lastActivity;
        if (t - since > limit) {
          rooms.delete(id);
          purged.push(id);
        }
      }
      return purged;
    },
    async ping() {
      return true;
    },
    async close() {
      clearInterval(sweep);
    },
    _rooms: rooms,
  };
}

// ---------------------------------------------------------------------------
/** Redis-backed store (node-redis v4+/v5/v6 client). Multi-instance safe; per-room lock guards cap checks. */
function createRedisStore({ client, now = Date.now, logger }) {
  const k = (id, s = '') => `td:room:${id}${s ? ':' + s : ''}`;

  async function withLock(roomId, fn) {
    const lockKey = `td:lock:${roomId}`;
    const token = crypto.randomUUID();
    const deadline = Date.now() + 3000;
    for (;;) {
      const ok = await client.set(lockKey, token, { NX: true, PX: 5000 });
      if (ok) break;
      if (Date.now() > deadline) throw new Error('room lock timeout');
      await new Promise((r) => setTimeout(r, 15 + Math.random() * 25));
    }
    try {
      return await fn();
    } finally {
      try {
        await client.eval("if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end", {
          keys: [lockKey],
          arguments: [token],
        });
      } catch (err) {
        logger && logger.warn({ err: err.message }, 'room lock release failed');
      }
    }
  }

  const parse = (s) => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };

  async function listFresh(roomId) {
    const [raw, seen] = await Promise.all([client.hGetAll(k(roomId, 'p')), client.hGetAll(k(roomId, 'seen'))]);
    const t = now();
    const out = [];
    for (const [sub, json] of Object.entries(raw)) {
      const p = parse(json);
      if (!p) continue;
      const s = Number(seen[sub] || p.joinedAt);
      if (t - s > HEARTBEAT_STALE_MS) continue; // stale: owning node died
      out.push(p);
    }
    return out;
  }

  const expire = (roomId) =>
    Promise.all(['', 'p', 'seen', 'epochs'].map((s) => client.expire(k(roomId, s), DAY)));
  const ACT = 'td:rooms:activity'; // zset roomId -> last activity ms (drives the idle sweeper)
  const instSetKey = (instId) => `td:inst:${instId}:rooms`;
  const bump = (roomId) => client.zAdd(ACT, { score: now(), value: roomId });

  return {
    kind: 'redis',
    async ensureRoom(roomId, init = {}) {
      const createdAt = String(init.createdAt || now());
      await client.hSetNX(k(roomId), 'createdAt', createdAt);
      await client.hSetNX(k(roomId), 'pairingEpoch', '0');
      if (init.institutionId) {
        await client.hSetNX(k(roomId), 'institutionId', String(init.institutionId));
        await client.sAdd(instSetKey(init.institutionId), roomId);
        await client.expire(instSetKey(init.institutionId), DAY);
      }
      if (init.departmentId) {
        await client.hSetNX(k(roomId), 'departmentId', String(init.departmentId));
      }
      if (init.departmentName) {
        await client.hSetNX(k(roomId), 'departmentName', String(init.departmentName));
      }
      if (init.chairLabel) {
        await client.hSetNX(k(roomId), 'chairLabel', String(init.chairLabel));
      }
      if (init.departmentLabel) {
        await client.hSetNX(k(roomId), 'departmentLabel', String(init.departmentLabel));
      }
      await client.expire(k(roomId), DAY);
      await client.zAdd(ACT, { score: now(), value: roomId }, { NX: true });
      return this.getRoom(roomId);
    },
    async getRoom(roomId) {
      const h = await client.hGetAll(k(roomId));
      if (!h || !h.createdAt) return null;
      return {
        id: roomId,
        createdAt: Number(h.createdAt),
        pairingEpoch: Number(h.pairingEpoch || 0),
        recording: h.recording ? parse(h.recording) : null,
        institutionId: h.institutionId || null,
        departmentId: h.departmentId || null,
        departmentName: h.departmentName || null,
        chairLabel: h.chairLabel || null,
        departmentLabel: h.departmentLabel || null,
        ...(h.endedAt ? { endedAt: Number(h.endedAt) } : {}),
      };
    },
    async listRoomsByInstitution(institutionId) {
      if (!institutionId) return [];
      const ids = await client.sMembers(instSetKey(institutionId));
      if (!ids || ids.length === 0) return [];
      const rooms = await Promise.all(ids.map((id) => this.getRoom(id)));
      return rooms.filter((r) => r && r.institutionId === institutionId && !r.endedAt);
    },
    async addParticipant(roomId, p, { maxSenior }) {
      await this.ensureRoom(roomId);
      return withLock(roomId, async () => {
        const list = await listFresh(roomId);
        const old = list.find((x) => x.id === p.id) || null;
        if (!checkCaps(list.filter((x) => x.id !== p.id), p, maxSenior)) return { ok: false, reason: 'ROOM_FULL' };
        const streamEpoch = await client.hIncrBy(k(roomId, 'epochs'), p.id, 1);
        const participant = { ...p, streamEpoch };
        await client.hSet(k(roomId, 'p'), p.id, JSON.stringify(participant));
        await client.hSet(k(roomId, 'seen'), p.id, String(now()));
        await Promise.all([expire(roomId), bump(roomId)]);
        return { ok: true, participant, replaced: old };
      });
    },
    async removeParticipant(roomId, sub, socketId) {
      return withLock(roomId, async () => {
        const cur = parse(await client.hGet(k(roomId, 'p'), sub));
        if (!cur || cur.socketId !== socketId) return null;
        await client.hDel(k(roomId, 'p'), sub);
        await client.hDel(k(roomId, 'seen'), sub);
        if ((await client.hLen(k(roomId, 'p'))) === 0) await client.hDel(k(roomId), 'recording');
        await bump(roomId);
        return cur;
      });
    },
    listParticipants: listFresh,
    async touch(entries) {
      if (!entries.length) return;
      const t = String(now());
      await Promise.all(entries.map((e) => client.hSet(k(e.roomId, 'seen'), e.sub, t)));
    },
    async setRecording(roomId, rec) {
      if (rec) await client.hSet(k(roomId), 'recording', JSON.stringify(rec));
      else await client.hDel(k(roomId), 'recording');
    },
    async getRecording(roomId) {
      const s = await client.hGet(k(roomId), 'recording');
      return s ? parse(s) : null;
    },
    async getPairingEpoch(roomId) {
      return Number((await client.hGet(k(roomId), 'pairingEpoch')) || 0);
    },
    async bumpPairingEpoch(roomId) {
      await this.ensureRoom(roomId);
      return client.hIncrBy(k(roomId), 'pairingEpoch', 1);
    },
    async consumeJti(roomId, jti, ttlSeconds) {
      const ok = await client.set(`td:jti:${roomId}:${jti}`, '1', { NX: true, EX: Math.max(1, ttlSeconds) });
      return ok === 'OK';
    },
    async getRoomEpoch(roomId) {
      return Number((await client.hGet(k(roomId), 'roomEpoch')) || 0);
    },
    /** Both revocation epochs in a single HMGET round trip (join hot path). */
    async getEpochs(roomId) {
      const [re, pe] = await client.hmGet(k(roomId), ['roomEpoch', 'pairingEpoch']);
      return { roomEpoch: Number(re || 0), pairingEpoch: Number(pe || 0) };
    },
    async endRoom(roomId) {
      await this.ensureRoom(roomId);
      const epoch = await client.hIncrBy(k(roomId), 'roomEpoch', 1);
      const endedAt = now();
      const instId = await client.hGet(k(roomId), 'institutionId');
      await client.hSet(k(roomId), 'endedAt', String(endedAt));
      await client.hDel(k(roomId), 'recording');
      if (instId) await client.sRem(instSetKey(instId), roomId);
      await Promise.all([client.del(k(roomId, 'p')), client.del(k(roomId, 'seen'))]);
      await client.zAdd(ACT, { score: endedAt, value: roomId });
      const createdAt = Number(await client.hGet(k(roomId), 'createdAt'));
      return { epoch, createdAt, endedAt };
    },
    async sweepIdle({ idleMs, endedRetentionMs = 13 * 3600 * 1000 }) {
      const t = now();
      const ids = await client.zRangeByScore(ACT, 0, t - Math.min(idleMs, endedRetentionMs), { LIMIT: { offset: 0, count: 200 } });
      const purged = [];
      for (const id of ids) {
        const [list, h] = await Promise.all([listFresh(id), client.hGetAll(k(id))]);
        if (list.length) {
          await bump(id);
          continue;
        }
        const endedAt = Number(h && h.endedAt) || 0;
        const limit = endedAt ? endedRetentionMs : idleMs;
        if (t - (endedAt || Number(await client.zScore(ACT, id)) || 0) <= limit) continue;
        if (h && h.institutionId) await client.sRem(instSetKey(h.institutionId), id);
        await Promise.all([k(id), k(id, 'p'), k(id, 'seen'), k(id, 'epochs')].map((key) => client.del(key)));
        await client.zRem(ACT, id);
        purged.push(id);
      }
      return purged;
    },
    async ping() {
      return (await client.ping()) === 'PONG';
    },
    async close() {},
  };
}

module.exports = { createMemoryStore, createRedisStore, seniorCap, seniorCapForRoom, HEARTBEAT_STALE_MS };
