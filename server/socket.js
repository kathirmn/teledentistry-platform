'use strict';
const { Server } = require('socket.io');
const { validateEvent } = require('./validation');
const { createBucket } = require('./rate-limit');
const { seniorCap } = require('./room-store');
const { TokenError } = require('./tokens');

// [ratePerSec, burst] per inbound event; anything else uses DEFAULT_LIMIT.
const DEFAULT_LIMIT = [20, 40];
const EVENT_LIMITS = {
  'telestration-stroke': [50, 100],
  'chat-message': [5, 10],
  signal: [100, 250],
  'track-metadata': [10, 30],
  'snapshot-captured': [1, 3],
  'request-hardware-snapshot': [2, 5],
  'qos-telemetry': [2, 5],
  'participant-media-state': [10, 20],
  'mobile-device-status': [2, 5],
  'recording-state-changed': [2, 6],
};
const SENIOR_OR_JUNIOR = ['junior-dentist', 'senior-doctor'];
// Role restrictions per event. Unlisted events are allowed for every joined role.
const EVENT_ROLES = {
  'telestration-stroke': SENIOR_OR_JUNIOR,
  'telestration-clear': SENIOR_OR_JUNIOR,
  'request-hardware-snapshot': ['senior-doctor'],
  'snapshot-captured': SENIOR_OR_JUNIOR,
  'freeze-annotation-update': SENIOR_OR_JUNIOR,
  'chat-message': SENIOR_OR_JUNIOR,
  'recording-state-changed': SENIOR_OR_JUNIOR,
  'mobile-visibility-change': ['mobile-cam'],
  'mobile-device-status': ['mobile-cam'],
};

/**
 * Create the Socket.IO server (not yet attached to an http server; call io.attach(server)).
 * @returns {{io, close(): Promise<void>, revokeMobile(roomId): Promise<void>}}
 */
function createSocketServer({ config, store, tokens, ice, audit, logger, limiters, clientIp, redis }) {
  const log = logger.child({ component: 'socket' });
  const hasLiveKit = Boolean(config.livekit);
  const maxSenior = seniorCap(hasLiveKit);

  const io = new Server({
    cors: {
      origin: (origin, cb) => cb(null, !origin || config.isOriginAllowed(origin)),
      methods: ['GET', 'POST'],
    },
    // Blocks cross-site WebSocket hijacking (WebSocket upgrades are not subject to CORS).
    allowRequest: (req, cb) => {
      const origin = req.headers.origin;
      if (origin && !config.isOriginAllowed(origin)) return cb('Origin not allowed', false);
      cb(null, true);
    },
    maxHttpBufferSize: 1e7,
    pingInterval: 20000,
    pingTimeout: 20000,
    connectTimeout: 10000,
  });

  let redisSub = null;
  if (redis) {
    const { createAdapter } = require('@socket.io/redis-adapter');
    redisSub = redis.duplicate();
    redisSub.on('error', (err) => log.error({ err: err.message }, 'redis sub error'));
    // connection is established by the caller (createApp) before listening
    io.adapter(createAdapter(redis, redisSub));
  }

  const localSessions = new Map(); // socket.id -> {roomId, sub}
  const peerCache = new Map(); // roomId -> {at, ids:Set}

  const heartbeat = setInterval(() => {
    const entries = [...localSessions.values()];
    store.touch(entries).catch((err) => log.warn({ err: err.message }, 'heartbeat failed'));
  }, 30_000);
  heartbeat.unref();

  async function isPeerInRoom(roomId, socketId) {
    const c = peerCache.get(roomId);
    if (c && c.ids.has(socketId)) return true;
    if (c && Date.now() - c.at < 500) return false;
    const list = await store.listParticipants(roomId);
    peerCache.set(roomId, { at: Date.now(), ids: new Set(list.map((p) => p.socketId)) });
    return peerCache.get(roomId).ids.has(socketId);
  }

  async function revokeMobile(roomId) {
    const sockets = await io.in(roomId).fetchSockets();
    for (const s of sockets) {
      if (s.data && s.data.role === 'mobile-cam') {
        s.emit('pairing-revoked', { roomId });
        s.disconnect(true);
      }
    }
    peerCache.delete(roomId);
  }

  io.on('connection', (socket) => {
    const ip = clientIp(socket.request);
    const slog = log.child({ socketId: socket.id });
    let session = null; // {roomId, sub, name, role, joinedAt, streamEpoch}
    let joining = false;
    let iceTimer = null;
    let expTimer = null;
    const buckets = new Map();
    let violations = [];

    const joinTimeout = setTimeout(() => {
      if (!session) socket.disconnect(true);
    }, 10_000);
    joinTimeout.unref();

    const strike = (why, extra) => {
      const now = Date.now();
      violations = violations.filter((t) => now - t < 60_000);
      violations.push(now);
      slog.warn({ why, ...extra, ip }, 'socket violation');
      if (violations.length > 60) {
        slog.warn('too many violations, disconnecting');
        socket.disconnect(true);
      }
    };

    const joinError = (code, message) => socket.emit('join-error', { code, message });

    function scheduleIce(ttlSeconds) {
      clearTimeout(iceTimer);
      const delayMs = Math.max(30_000, Math.floor(ttlSeconds * 0.8 * 1000));
      iceTimer = setTimeout(async () => {
        if (!session) return;
        try {
          const r = await ice.getIceServers({ label: session.sub });
          socket.emit('ice-servers-refreshed', { iceServers: r.iceServers, iceTtlSeconds: r.ttlSeconds });
          scheduleIce(r.ttlSeconds);
        } catch (err) {
          slog.warn({ err: err.message }, 'ice refresh failed');
          scheduleIce(120);
        }
      }, Math.min(delayMs, 2 ** 31 - 1));
      iceTimer.unref();
    }

    socket.on('join-room', async (raw) => {
      if (session || joining) return;
      joining = true;
      try {
        const rl = await limiters.limit('socketjoin', ip);
        if (!rl.ok) return joinError('RATE_LIMITED', 'Too many join attempts');
        const v = validateEvent('join-room', raw);
        if (!v.ok) return joinError('INVALID', 'Invalid join payload');
        let claims;
        try {
          claims = await tokens.verifyRoom(v.data.token);
        } catch (e) {
          return joinError('UNAUTHORIZED', e instanceof TokenError ? e.message : 'Invalid token');
        }
        if (claims.roomId !== v.data.roomId) return joinError('UNAUTHORIZED', 'Token is for a different room');
        const roomId = claims.roomId;
        if (claims.role === 'mobile-cam' && (claims.pe ?? 0) !== (await store.getPairingEpoch(roomId))) {
          return joinError('REVOKED', 'Mobile pairing was revoked');
        }

        const res = await store.addParticipant(
          roomId,
          { id: claims.sub, name: claims.name, role: claims.role, socketId: socket.id, joinedAt: Date.now() },
          { maxSenior }
        );
        if (!res.ok) return joinError('ROOM_FULL', `Room is full for role ${claims.role}`);

        if (res.replaced && res.replaced.socketId !== socket.id) {
          const old = res.replaced;
          io.to(roomId).emit('peer-left', { socketId: old.socketId, participantId: old.id, role: old.role, streamEpoch: old.streamEpoch });
          io.to(old.socketId).emit('room-warning', { type: 'SESSION_REPLACED', message: 'Joined from another tab or device; this session was closed.' });
          io.in(old.socketId).disconnectSockets(true);
        }

        const p = res.participant;
        session = { roomId, sub: p.id, name: p.name, role: p.role, joinedAt: p.joinedAt, streamEpoch: p.streamEpoch };
        socket.data = { roomId, sub: p.id, role: p.role };
        localSessions.set(socket.id, { roomId, sub: p.id });
        peerCache.delete(roomId);
        await socket.join(roomId);

        const [participants, recording, iceRes] = await Promise.all([
          store.listParticipants(roomId),
          store.getRecording(roomId),
          ice.getIceServers({ label: p.id }),
        ]);
        socket.emit('room-state', {
          self: { id: p.id, name: p.name, role: p.role },
          participants: participants.filter((x) => x.socketId !== socket.id),
          iceServers: iceRes.iceServers,
          iceTtlSeconds: iceRes.ttlSeconds,
          isLiveKitAvailable: hasLiveKit,
          recording,
          ...(config.localIp ? { localIp: config.localIp, httpPort: config.port, ...(config.enableLocalHttps ? { httpsPort: config.httpsPort } : {}) } : {}),
        });
        socket.to(roomId).emit('peer-joined', p);
        scheduleIce(iceRes.ttlSeconds);
        const msLeft = claims.exp * 1000 - Date.now();
        expTimer = setTimeout(() => {
          joinError('UNAUTHORIZED', 'Session token expired');
          socket.disconnect(true);
        }, Math.max(1000, Math.min(msLeft, 2 ** 31 - 1)));
        expTimer.unref();
        audit.record({ event: 'user_joined', roomId, actorId: p.id, role: p.role, ip });
        slog.info({ roomId, role: p.role, participantId: p.id, streamEpoch: p.streamEpoch }, 'joined room');
      } catch (err) {
        slog.error({ err: err && err.stack }, 'join failed');
        joinError('INVALID', 'Join failed');
      } finally {
        joining = false;
      }
    });

    /** Register a validated, rate-limited, role-checked handler. */
    function on(event, handler) {
      socket.on(event, async (raw) => {
        try {
          if (!session) return strike('event-before-join', { event });
          const roles = EVENT_ROLES[event];
          if (roles && !roles.includes(session.role)) return strike('role-forbidden', { event, role: session.role });
          let b = buckets.get(event);
          if (!b) {
            const [rate, burst] = EVENT_LIMITS[event] || DEFAULT_LIMIT;
            b = createBucket(rate, burst);
            buckets.set(event, b);
          }
          if (!b()) return strike('rate-limited', { event });
          const v = validateEvent(event, raw);
          if (!v.ok) return strike('invalid-payload', { event, error: v.error });
          await handler(v.data, session);
        } catch (err) {
          slog.error({ event, err: err && err.stack }, 'event handler failed');
        }
      });
    }

    const stamp = (s) => ({ id: s.sub, name: s.name, role: s.role });
    const toRoom = (s) => socket.to(s.roomId);

    on('signal', async (d, s) => {
      if (!(await isPeerInRoom(s.roomId, d.targetPeerId))) return strike('target-not-in-room', { event: 'signal' });
      io.to(d.targetPeerId).emit('signal', {
        senderPeerId: socket.id,
        senderId: s.sub,
        senderRole: s.role,
        senderStreamEpoch: s.streamEpoch,
        signal: d.signal,
        streamType: d.streamType,
        trackMeta: d.trackMeta,
      });
    });

    on('track-metadata', async (d, s) => {
      if (!(await isPeerInRoom(s.roomId, d.targetPeerId))) return strike('target-not-in-room', { event: 'track-metadata' });
      io.to(d.targetPeerId).emit('track-metadata', {
        senderPeerId: socket.id,
        senderId: s.sub,
        senderRole: s.role,
        senderStreamEpoch: s.streamEpoch,
        tracks: d.tracks,
      });
    });

    on('telestration-stroke', (d, s) => toRoom(s).emit('telestration-stroke', { ...d, authorId: s.sub, authorName: s.name, authorRole: s.role }));
    on('telestration-clear', (d, s) => toRoom(s).emit('telestration-clear', { ...d, authorId: s.sub, authorRole: s.role }));

    on('request-hardware-snapshot', (d, s) => {
      toRoom(s).emit('request-hardware-snapshot', { requestedBy: { ...stamp(s), socketId: socket.id }, feedType: d.feedType || 'intraoral' });
    });

    on('snapshot-captured', (d, s) => {
      // socket.to => never echoed back to the sender
      toRoom(s).emit('snapshot-captured', { ...d, capturedBy: stamp(s) });
      slog.info({ roomId: s.roomId, snapshotId: d.id, feedType: d.feedType, w: d.originalWidth, h: d.originalHeight }, 'snapshot relayed (socket fallback)');
    });

    on('freeze-annotation-update', (d, s) => toRoom(s).emit('freeze-annotation-update', { ...d, authorId: s.sub, authorName: s.name, authorRole: s.role }));
    on('low-bandwidth-state', (d, s) => toRoom(s).emit('low-bandwidth-state', { tier: d.tier, senderId: s.sub, senderRole: s.role }));
    on('mobile-visibility-change', (d, s) => toRoom(s).emit('mobile-visibility-change', { isBackgrounded: d.isBackgrounded, participantId: s.sub }));
    on('mobile-device-status', (d, s) => toRoom(s).emit('mobile-device-status', { ...d, participantId: s.sub }));

    on('chat-message', (d, s) => {
      io.to(s.roomId).emit('chat-message', {
        id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        senderId: s.sub,
        senderName: s.name,
        senderRole: s.role,
        text: d.text,
        timestamp: Date.now(),
      });
    });

    on('recording-state-changed', async (d, s) => {
      const current = await store.getRecording(s.roomId);
      if (!d.isRecording && current && current.startedById && current.startedById !== s.sub) return; // only the starter may stop
      const payload = {
        isRecording: d.isRecording,
        isPaused: d.isRecording ? d.isPaused : false,
        startedBy: s.name,
        startedByRole: s.role,
        mode: d.mode,
        timestamp: d.timestamp || Date.now(),
        startedById: s.sub,
      };
      await store.setRecording(s.roomId, d.isRecording ? payload : null);
      toRoom(s).emit('recording-state-changed', payload);
    });

    on('participant-media-state', (d, s) =>
      toRoom(s).emit('participant-media-state', { participantId: s.sub, audioMuted: d.audioMuted, videoEnabled: d.videoEnabled, speaking: d.speaking })
    );

    on('qos-telemetry', (d, s) => slog.info({ event: 'qos', roomId: s.roomId, role: s.role, ...d }, 'qos'));

    socket.on('disconnect', async (reason) => {
      clearTimeout(joinTimeout);
      clearTimeout(iceTimer);
      clearTimeout(expTimer);
      localSessions.delete(socket.id);
      if (!session) return;
      const s = session;
      session = null;
      try {
        const removed = await store.removeParticipant(s.roomId, s.sub, socket.id);
        peerCache.delete(s.roomId);
        if (!removed) return; // replaced by a newer socket of the same participant (peer-left already sent)
        io.to(s.roomId).emit('peer-left', { socketId: socket.id, participantId: s.sub, role: s.role, streamEpoch: s.streamEpoch });
        const rec = await store.getRecording(s.roomId);
        if (rec && rec.startedById === s.sub) {
          await store.setRecording(s.roomId, null);
          io.to(s.roomId).emit('recording-state-changed', { ...rec, isRecording: false, isPaused: false, timestamp: Date.now() });
        }
        audit.record({ event: 'user_left', roomId: s.roomId, actorId: s.sub, role: s.role, ip, meta: { reason } });
        slog.info({ roomId: s.roomId, role: s.role, reason }, 'left room');
      } catch (err) {
        slog.error({ err: err && err.stack }, 'disconnect cleanup failed');
      }
    });
  });

  async function close() {
    clearInterval(heartbeat);
    io.emit('room-warning', { type: 'SERVER_SHUTDOWN', message: 'Server is restarting; reconnecting shortly.' });
    await new Promise((resolve) => io.close(() => resolve()));
    if (redisSub) await redisSub.quit().catch(() => {});
  }

  return { io, close, revokeMobile };
}

module.exports = { createSocketServer };
