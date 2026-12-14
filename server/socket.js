'use strict';
const { Server } = require('socket.io');
const { validateEvent } = require('./validation');
const { createBucket } = require('./rate-limit');
const { seniorCap } = require('./room-store');
const { TokenError } = require('./tokens');
const { createQosAggregator } = require('./qos-summary');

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
  'institution-preview-frame': [1, 3],
  'case-update': [2, 5],
  'freeze-studio-state': [4, 10],
  'institution-snapshot-sync': [2, 5],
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
  'case-update': SENIOR_OR_JUNIOR,
  'freeze-studio-state': SENIOR_OR_JUNIOR,
  'institution-snapshot-sync': SENIOR_OR_JUNIOR,
  'institution-preview-frame': ['junior-dentist'],
  'mobile-visibility-change': ['mobile-cam'],
  'mobile-device-status': ['mobile-cam'],
};

const MAX_INST_CHAT = 200;
const MAX_INST_SNAPSHOTS = 15;
const MAX_INST_STROKES = 30;
const MAX_P2P_OBSERVERS = 2;

/**
 * Create the Socket.IO server (not yet attached to an http server; call io.attach(server)).
 * @returns {{io, close(): Promise<void>, revokeMobile(roomId): Promise<void>, listInstitutionRooms(institutionId): Promise<any[]>}}
 */
function createSocketServer({ config, store, tokens, ice, audit, logger, limiters, clientIp, redis, metrics = null, qos = createQosAggregator(), institutionAuth = null, repository = null }) {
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
    pingTimeout: 25000,
    connectTimeout: 10000,
    transports: ['websocket', 'polling'],
    // Only compress large payloads (snapshots, big SDP); small signalling stays uncompressed for latency.
    perMessageDeflate: { threshold: 32 * 1024 },
    httpCompression: false,
    // Brief network blips restore the socket id, data and rooms (needs the in-memory adapter; the Redis
    // pub/sub adapter silently falls back to a normal reconnect). Recovered sockets are re-validated below.
    connectionStateRecovery: { maxDisconnectionDuration: 30_000, skipMiddlewares: false },
  });

  let redisSub = null;
  if (redis) {
    const { createAdapter } = require('@socket.io/redis-adapter');
    redisSub = redis.duplicate();
    redisSub.on('error', (err) => log.error({ err: err.message }, 'redis sub error'));
    // connection is established by the caller (createApp) before listening
    io.adapter(createAdapter(redis, redisSub));
  }

  const localSessions = new Map(); // socket.id -> {roomId, sub, role, tier}
  const peerCache = new Map(); // roomId -> Set<socketId> (positive cache only; misses always go to the store)
  const peerLookups = new Map(); // roomId -> in-flight store lookup (coalesced)
  const recordingRooms = new Set(); // rooms with an active recording started on this instance
  const instRooms = new Map(); // roomId -> Institutional Room Mirror (only when room.institutionId !== null)
  const wallWatchers = new Map(); // institutionId -> Set<socketId>
  const obsWatchers = new Map(); // roomId -> Set<socketId>

  const relayedChildren = new Map();
  const countRelayed = (event) => {
    if (!metrics) return;
    let c = relayedChildren.get(event);
    if (!c) relayedChildren.set(event, (c = metrics.eventsRelayed.child(event)));
    c.inc();
  };
  const droppedChildren = new Map();
  const countDropped = (reason) => {
    if (!metrics) return;
    let c = droppedChildren.get(reason);
    if (!c) droppedChildren.set(reason, (c = metrics.eventsDropped.child(reason)));
    c.inc();
  };
  if (metrics) {
    metrics.registry.addCollector(() => {
      const roomsSet = new Set();
      const roles = { 'junior-dentist': 0, 'senior-doctor': 0, 'mobile-cam': 0 };
      const tiers = { optimal: 0, moderate: 0, critical: 0, unknown: 0 };
      for (const e of localSessions.values()) {
        roomsSet.add(e.roomId);
        roles[e.role] = (roles[e.role] || 0) + 1;
        tiers[e.tier || 'unknown'] += 1;
      }
      metrics.gRooms.set([], roomsSet.size);
      metrics.gParticipants.reset();
      for (const [r, n] of Object.entries(roles)) metrics.gParticipants.set([r], n);
      metrics.gSockets.set([], io.engine ? io.engine.clientsCount : 0);
      metrics.gTier.reset();
      for (const [t, n] of Object.entries(tiers)) metrics.gTier.set([t], n);
      metrics.gRecordings.set([], recordingRooms.size);
    });
  }

  const heartbeat = setInterval(() => {
    const entries = [...localSessions.values()];
    store.touch(entries).catch((err) => log.warn({ err: err.message }, 'heartbeat failed'));
  }, 30_000);
  heartbeat.unref();

  /**
   * Is `socketId` a joined peer of `roomId`? Hit paths are synchronous-cheap (local socket / cache). A miss ALWAYS
   * consults the store (coalesced per room), so a peer that just joined on another instance is never wrongly dropped.
   */
  async function isPeerInRoom(roomId, socketId) {
    const local = io.sockets.sockets.get(socketId);
    if (local && local.data && local.data.roomId === roomId) return true;
    const c = peerCache.get(roomId);
    if (c && c.has(socketId)) return true;
    let p = peerLookups.get(roomId);
    if (!p) {
      p = store
        .listParticipants(roomId)
        .then((list) => {
          const ids = new Set(list.map((x) => x.socketId));
          peerCache.set(roomId, ids);
          return ids;
        })
        .finally(() => peerLookups.delete(roomId));
      peerLookups.set(roomId, p);
    }
    return (await p).has(socketId);
  }

  function getInstSettings(institutionId) {
    const inst = repository ? repository.getCachedInstitution(institutionId) : null;
    const plat = repository ? repository.getCachedPlatformConfig() : null;
    return {
      maxConcurrentObservers: inst?.settings?.maxConcurrentObservers ?? plat?.maxConcurrentObservers ?? MAX_P2P_OBSERVERS,
      cctvPreviewEnabled: inst?.settings?.cctvPreviewEnabled ?? true,
      cctvPreviewIntervalSec: inst?.settings?.cctvPreviewIntervalSec ?? plat?.cctvPreviewIntervalSec ?? 4.5,
      observerAudioAllowed: inst?.settings?.observerAudioAllowed ?? plat?.defaultObserverAudioAllowed ?? true,
      features: inst?.settings?.features ?? plat?.defaultFeatures ?? { mobileCompanion: true, localRecording: true, freezeStudio: true },
    };
  }

  function getOrCreateInstMirror(roomMeta) {
    if (!roomMeta || !roomMeta.institutionId) return null;
    let m = instRooms.get(roomMeta.id);
    if (!m) {
      m = {
        roomId: roomMeta.id,
        institutionId: roomMeta.institutionId,
        departmentLabel: roomMeta.departmentLabel || null,
        createdAt: roomMeta.createdAt || Date.now(),
        networkStage: 'optimal',
        worstNetworkStage: 'optimal',
        shedCount: 0,
        specialistJoined: false,
        pausedFeeds: {},
        activeFeeds: [],
        preview: null,
        caseDetails: null,
        chatHistory: [],
        snapshots: [],
        activeFreeze: null,
        recentStrokes: [],
      };
      instRooms.set(roomMeta.id, m);
    }
    return m;
  }

  function countFindings(snapshots) {
    let total = 0;
    for (const s of snapshots || []) {
      total += (s.annotations && Array.isArray(s.annotations.badges) ? s.annotations.badges.length : 0);
    }
    return total;
  }

  function buildInstSummary(roomMeta, participants, mirror) {
    const junior = participants.find((p) => p.role === 'junior-dentist') || null;
    const senior = participants.find((p) => p.role === 'senior-doctor') || null;
    const mobile = participants.find((p) => p.role === 'mobile-cam') || null;
    const settings = getInstSettings(roomMeta.institutionId);
    const activeFeeds = mirror && mirror.activeFeeds.length ? mirror.activeFeeds : [
      ...(junior ? ['intraoral', 'webcam'] : []),
      ...(senior ? ['senior-cam'] : []),
      ...(mobile ? ['mobile'] : []),
    ];
    return {
      roomId: roomMeta.id,
      institutionId: roomMeta.institutionId,
      departmentLabel: roomMeta.departmentLabel || null,
      createdAt: roomMeta.createdAt || Date.now(),
      juniorName: junior ? junior.name : null,
      seniorPresent: Boolean(senior),
      seniorName: senior ? senior.name : null,
      mobileConnected: Boolean(mobile),
      participantCount: participants.length,
      networkStage: mirror ? mirror.networkStage : 'optimal',
      activeFeeds,
      snapshotCount: mirror ? mirror.snapshots.length : 0,
      findingCount: mirror ? countFindings(mirror.snapshots) : 0,
      preview: settings.cctvPreviewEnabled ? (mirror ? mirror.preview : null) : null,
      previewDisabled: !settings.cctvPreviewEnabled,
    };
  }

  async function emitWallUpdate(roomId, institutionId) {
    if (!institutionId) return;
    const watchers = wallWatchers.get(institutionId);
    if (!watchers || watchers.size === 0) return;
    const [roomMeta, participants] = await Promise.all([store.getRoom(roomId), store.listParticipants(roomId)]);
    if (!roomMeta || roomMeta.endedAt || roomMeta.institutionId !== institutionId) {
      io.to(`inst:wall:${institutionId}`).emit('institution-wall-update', { removedRoomId: roomId });
      return;
    }
    const mirror = getOrCreateInstMirror(roomMeta);
    io.to(`inst:wall:${institutionId}`).emit('institution-wall-update', {
      room: buildInstSummary(roomMeta, participants, mirror),
    });
  }

  async function listInstitutionRooms(institutionId) {
    if (!institutionId || typeof store.listRoomsByInstitution !== 'function') return [];
    const rooms = await store.listRoomsByInstitution(institutionId);
    const out = await Promise.all(
      rooms.map(async (r) => {
        const participants = await store.listParticipants(r.id);
        const mirror = getOrCreateInstMirror(r);
        return buildInstSummary(r, participants, mirror);
      })
    );
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  function notifyPreviewDemand(institutionId) {
    if (!institutionId) return;
    const settings = getInstSettings(institutionId);
    const active = settings.cctvPreviewEnabled && Boolean(wallWatchers.get(institutionId)?.size);
    const intervalMs = Math.round(settings.cctvPreviewIntervalSec * 1000);
    for (const [roomId, m] of instRooms.entries()) {
      if (m.institutionId === institutionId) {
        io.to(roomId).emit('institution-preview-demand', { active, intervalMs });
      }
    }
  }

  function disconnectInstitutionAdmins({ institutionId = null, adminId = null } = {}) {
    for (const sock of io.sockets.sockets.values()) {
      const a = sock.data && sock.data.adminSession;
      if (!a) continue;
      if (institutionId && a.institutionId !== institutionId) continue;
      if (adminId && a.adminId !== adminId) continue;
      sock.emit('observer-error', { code: 'REVOKED', message: 'Your session has been revoked.' });
      sock.disconnect(true);
    }
  }

  function getLiveStats() {
    const perInstitutionChairs = {};
    for (const m of instRooms.values()) {
      perInstitutionChairs[m.institutionId] = (perInstitutionChairs[m.institutionId] || 0) + 1;
    }
    let activeMonitors = 0;
    for (const set of obsWatchers.values()) activeMonitors += set.size;
    for (const set of wallWatchers.values()) activeMonitors += set.size;
    return {
      totalInstitutionalChairs: instRooms.size,
      perInstitutionChairs,
      activeMonitors,
    };
  }

  function forgetRoom(roomId) {
    peerCache.delete(roomId);
    qos.dropRoom(roomId);
    recordingRooms.delete(roomId);
    const m = instRooms.get(roomId);
    if (m) {
      instRooms.delete(roomId);
      io.to(`inst:wall:${m.institutionId}`).emit('institution-wall-update', { removedRoomId: roomId });
    }
    obsWatchers.delete(roomId);
  }

  /** End the consultation: bump epoch (all room tokens die), notify, disconnect, clear state, audit with QoS summary. */
  async function endRoom(roomId, claims, ip) {
    const mirrorSnapshot = instRooms.get(roomId) ? { ...instRooms.get(roomId) } : null;
    const ended = await store.endRoom(roomId);
    const at = Date.now();
    const summary = qos.summarizeRoom(roomId);
    const endedPayload = { endedBy: { id: claims.sub, name: claims.name, role: claims.role }, at };
    io.to(roomId).emit('session-ended', endedPayload);
    io.to(`inst:obs:${roomId}`).emit('session-ended', endedPayload);
    io.in(roomId).disconnectSockets(true);
    forgetRoom(roomId);
    if (repository && mirrorSnapshot && mirrorSnapshot.institutionId) {
      void repository
        .recordInstitutionSessionLog({
          roomId,
          institutionId: mirrorSnapshot.institutionId,
          departmentLabel: mirrorSnapshot.departmentLabel,
          startedAt: ended.createdAt || mirrorSnapshot.createdAt,
          endedAt: at,
          durationSec: Math.max(0, Math.round((at - (ended.createdAt || mirrorSnapshot.createdAt)) / 1000)),
          specialistJoined: Boolean(mirrorSnapshot.specialistJoined),
          snapshotCount: mirrorSnapshot.snapshots ? mirrorSnapshot.snapshots.length : 0,
          worstNetworkStage: mirrorSnapshot.worstNetworkStage || 'optimal',
          shedCount: mirrorSnapshot.shedCount || 0,
        })
        .catch(() => {});
    }
    audit.record({
      event: 'session_ended',
      roomId,
      actorId: claims.sub,
      role: claims.role,
      ip,
      meta: { durationSec: Math.max(0, Math.round((at - ended.createdAt) / 1000)), roomEpoch: ended.epoch, qos: summary.participants },
    });
    log.info({ roomId }, 'session ended');
    return { endedAt: at };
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
    let session = null; // {roomId, sub, name, role, joinedAt, streamEpoch, institutionId}
    let adminSession = null; // {role:'institution-admin', institutionId, email, wall:boolean, observingRoomId:string|null}
    let qosSeen = 0;
    let joining = false;
    let iceTimer = null;
    let expTimer = null;
    const buckets = new Map();
    let violations = [];

    const joinTimeout = setTimeout(() => {
      if (!session && !adminSession) socket.disconnect(true);
    }, 10_000);
    joinTimeout.unref();

    const strike = (why, extra) => {
      const now = Date.now();
      violations = violations.filter((t) => now - t < 60_000);
      violations.push(now);
      countDropped(why);
      slog.debug({ why, ...extra, ip }, 'socket violation');
      if (violations.length > 60) {
        slog.warn('too many violations, disconnecting');
        socket.disconnect(true);
      }
    };

    const joinError = (code, message) => socket.emit('join-error', { code, message });

    function scheduleIce(ttlSeconds) {
      clearTimeout(iceTimer);
      const delayMs = Math.max(30_000, Math.floor(ttlSeconds * 0.75 * 1000));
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

    /**
     * Shared by a fresh join and by a recovered connection. `c` = {roomId, sub, name, role, exp, re, pe}.
     * Always re-checks the room epoch (consultation ended) and mobile pairing epoch against the store.
     */
    async function admit(c, { recovered = false } = {}) {
      const roomId = c.roomId;
      const epochs = await store.getEpochs(roomId); // one round trip for both revocation checks
      if ((c.re ?? 0) !== epochs.roomEpoch) return joinError('ENDED', 'This consultation has ended');
      if (c.role === 'mobile-cam' && (c.pe ?? 0) !== epochs.pairingEpoch) {
        return joinError('REVOKED', 'Mobile pairing was revoked');
      }

      const res = await store.addParticipant(
        roomId,
        { id: c.sub, name: c.name, role: c.role, socketId: socket.id, joinedAt: Date.now() },
        { maxSenior }
      );
      if (!res.ok) return joinError('ROOM_FULL', `Room is full for role ${c.role}`);

      if (res.replaced && res.replaced.socketId !== socket.id) {
        const old = res.replaced;
        io.to(roomId).emit('peer-left', { socketId: old.socketId, participantId: old.id, role: old.role, streamEpoch: old.streamEpoch });
        io.to(old.socketId).emit('room-warning', { type: 'SESSION_REPLACED', message: 'Joined from another tab or device; this session was closed.' });
        io.in(old.socketId).disconnectSockets(true);
      }

      const roomMeta = await store.getRoom(roomId);
      const institutionId = roomMeta && roomMeta.institutionId ? roomMeta.institutionId : null;
      const departmentLabel = roomMeta && roomMeta.departmentLabel ? roomMeta.departmentLabel : null;
      const instSettings = institutionId ? getInstSettings(institutionId) : null;
      if (institutionId) {
        const m = getOrCreateInstMirror(roomMeta);
        if (m && c.role === 'senior-doctor') m.specialistJoined = true;
      }
      const previewActive = Boolean(institutionId && instSettings?.cctvPreviewEnabled && wallWatchers.get(institutionId)?.size);
      const previewIntervalMs = instSettings ? Math.round(instSettings.cctvPreviewIntervalSec * 1000) : 4500;

      const p = res.participant;
      session = { roomId, sub: p.id, name: p.name, role: p.role, joinedAt: p.joinedAt, streamEpoch: p.streamEpoch, institutionId };
      // Server-set only (never client-supplied); restored by connectionStateRecovery and re-validated on recovery.
      socket.data = { roomId, sub: p.id, name: p.name, role: p.role, exp: c.exp, re: c.re ?? 0, ...(c.pe !== undefined ? { pe: c.pe } : {}) };
      localSessions.set(socket.id, { roomId, sub: p.id, role: p.role, tier: null });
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
        ...(institutionId ? { institutionId, departmentLabel, previewActive, previewIntervalMs, institutionFeatures: instSettings.features } : {}),
        ...(config.localIp ? { localIp: config.localIp, httpPort: config.port, ...(config.enableLocalHttps ? { httpsPort: config.httpsPort } : {}) } : {}),
      });
      socket.to(roomId).emit('peer-joined', p);
      if (institutionId) {
        io.to(`inst:obs:${roomId}`).emit('observer-peer-joined', p);
        void emitWallUpdate(roomId, institutionId);
        // Safeguard 1: Late-joining peer sync — tell newly joined peer about active observers
        const activeObs = obsWatchers.get(roomId);
        if (activeObs && activeObs.size > 0 && !hasLiveKit) {
          for (const obsId of activeObs) {
            socket.emit('observer-start', { observerId: obsId });
          }
        }
      }
      scheduleIce(iceRes.ttlSeconds);
      const msLeft = c.exp * 1000 - Date.now();
      expTimer = setTimeout(() => {
        joinError('UNAUTHORIZED', 'Session token expired');
        socket.disconnect(true);
      }, Math.max(1000, Math.min(msLeft, 2 ** 31 - 1)));
      expTimer.unref();
      audit.record({ event: 'user_joined', roomId, actorId: p.id, role: p.role, ip, meta: recovered ? { recovered: true } : undefined });
      slog.info({ roomId, role: p.role, participantId: p.id, streamEpoch: p.streamEpoch, recovered }, 'joined room');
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
        await admit({ roomId: claims.roomId, sub: claims.sub, name: claims.name, role: claims.role, exp: claims.exp, re: claims.re ?? 0, pe: claims.pe });
      } catch (err) {
        slog.error({ err: err && err.stack }, 'join failed');
        joinError('INVALID', 'Join failed');
      } finally {
        joining = false;
      }
    });

    /**
     * connectionStateRecovery restored this socket's id/rooms/data after a brief blip. The previous socket's
     * disconnect already removed the participant, so recovery is treated as a re-join that must pass the same
     * checks as a fresh one: token not expired, room not ended, pairing not revoked. Otherwise: kicked.
     */
    async function recover() {
      const d = socket.data || {};
      joining = true;
      try {
        const roomId = d.roomId;
        if (!roomId || !d.sub || typeof d.exp !== 'number') throw Object.assign(new Error('no session'), { code: 'UNAUTHORIZED' });
        if (d.exp * 1000 <= Date.now()) throw Object.assign(new Error('Session token expired'), { code: 'UNAUTHORIZED' });
        await admit(d, { recovered: true });
        if (!session) socket.disconnect(true); // admit() reported a join-error
      } catch (err) {
        slog.warn({ err: err && err.message }, 'recovery rejected');
        joinError(err && err.code === 'UNAUTHORIZED' ? 'UNAUTHORIZED' : 'INVALID', err && err.message ? err.message : 'Recovery failed');
        socket.disconnect(true);
      } finally {
        joining = false;
      }
    }

    /** Register a validated, rate-limited, role-checked handler. */
    function on(event, handler) {
      socket.on(event, async (raw) => {
        try {
          if (adminSession) return strike('role-forbidden', { event, role: 'institution-admin' });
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
          if ((await handler(v.data, session)) !== false) countRelayed(event);
        } catch (err) {
          slog.error({ event, err: err && err.stack }, 'event handler failed');
        }
      });
    }

    const stamp = (s) => ({ id: s.sub, name: s.name, role: s.role });
    const toRoom = (s) => socket.to(s.roomId);

    on('signal', async (d, s) => {
      if (!(await isPeerInRoom(s.roomId, d.targetPeerId))) return strike('target-not-in-room', { event: 'signal' }), false;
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
      if (!(await isPeerInRoom(s.roomId, d.targetPeerId))) return strike('target-not-in-room', { event: 'track-metadata' }), false;
      io.to(d.targetPeerId).emit('track-metadata', {
        senderPeerId: socket.id,
        senderId: s.sub,
        senderRole: s.role,
        senderStreamEpoch: s.streamEpoch,
        tracks: d.tracks,
      });
    });

    // `d` is a fresh object produced by zod (unknown keys stripped), so identity fields are stamped in place (no clone).
    on('telestration-stroke', (d, s) => {
      d.authorId = s.sub;
      d.authorName = s.name;
      d.authorRole = s.role;
      toRoom(s).emit('telestration-stroke', d);
      if (s.institutionId) {
        const m = instRooms.get(s.roomId);
        if (m && !d.isTransient) {
          m.recentStrokes.push(d);
          if (m.recentStrokes.length > MAX_INST_STROKES) m.recentStrokes.shift();
        }
        io.to(`inst:obs:${s.roomId}`).emit('telestration-stroke', d);
      }
    });
    on('telestration-clear', (d, s) => {
      d.authorId = s.sub;
      d.authorRole = s.role;
      toRoom(s).emit('telestration-clear', d);
      if (s.institutionId) {
        const m = instRooms.get(s.roomId);
        if (m) m.recentStrokes = [];
        io.to(`inst:obs:${s.roomId}`).emit('telestration-clear', d);
      }
    });

    on('request-hardware-snapshot', (d, s) => {
      toRoom(s).emit('request-hardware-snapshot', { requestedBy: { ...stamp(s), socketId: socket.id }, feedType: d.feedType || 'intraoral' });
    });

    on('snapshot-captured', (d, s) => {
      // socket.to => never echoed back to the sender
      const payload = { ...d, capturedBy: stamp(s) };
      toRoom(s).emit('snapshot-captured', payload);
      if (s.institutionId) io.to(`inst:obs:${s.roomId}`).emit('snapshot-captured', payload);
      slog.debug({ roomId: s.roomId, snapshotId: d.id, feedType: d.feedType, w: d.originalWidth, h: d.originalHeight }, 'snapshot relayed (socket fallback)');
    });

    on('freeze-annotation-update', (d, s) => {
      d.authorId = s.sub;
      d.authorName = s.name;
      d.authorRole = s.role;
      toRoom(s).emit('freeze-annotation-update', d);
      if (s.institutionId) {
        const m = instRooms.get(s.roomId);
        if (m && d.snapshotId) {
          const idx = m.snapshots.findIndex((x) => x.id === d.snapshotId);
          if (idx >= 0) {
            m.snapshots[idx] = {
              ...m.snapshots[idx],
              annotations: {
                strokes: d.strokes ?? m.snapshots[idx].annotations?.strokes ?? [],
                badges: d.badges ?? m.snapshots[idx].annotations?.badges ?? [],
              },
            };
          }
        }
        io.to(`inst:obs:${s.roomId}`).emit('freeze-annotation-update', d);
        void emitWallUpdate(s.roomId, s.institutionId);
      }
    });
    on('low-bandwidth-state', (d, s) => {
      const payload = {
        tier: d.tier,
        ...(d.stage ? { stage: d.stage } : {}),
        ...(d.pausedFeeds ? { pausedFeeds: d.pausedFeeds } : {}),
        ...(d.requestedPauses ? { requestedPauses: d.requestedPauses } : {}),
        ...(d.coreFeed ? { coreFeed: d.coreFeed } : {}),
        ...(d.recvLoss ? { recvLoss: d.recvLoss } : {}),
        ...(d.resumeFeed ? { resumeFeed: d.resumeFeed } : {}),
        senderId: s.sub,
        senderRole: s.role,
        senderPeerId: socket.id,
      };
      toRoom(s).emit('low-bandwidth-state', payload);
      if (s.institutionId) {
        const m = instRooms.get(s.roomId);
        if (m) {
          if (d.stage) {
            const rank = { optimal: 0, balanced: 1, 'shed-1': 2, 'shed-2': 3, survival: 4 };
            if ((rank[d.stage] ?? 0) > (rank[m.worstNetworkStage] ?? 0)) m.worstNetworkStage = d.stage;
            if ((rank[d.stage] ?? 0) >= 2 && (rank[m.networkStage] ?? 0) < 2) m.shedCount += 1;
            m.networkStage = d.stage;
          }
          if (d.pausedFeeds) m.pausedFeeds = { ...m.pausedFeeds, ...d.pausedFeeds };
        }
        io.to(`inst:obs:${s.roomId}`).emit('low-bandwidth-state', payload);
        void emitWallUpdate(s.roomId, s.institutionId);
      }
    });
    on('mobile-visibility-change', (d, s) => {
      const payload = { isBackgrounded: d.isBackgrounded, participantId: s.sub };
      toRoom(s).emit('mobile-visibility-change', payload);
      if (s.institutionId) io.to(`inst:obs:${s.roomId}`).emit('mobile-visibility-change', payload);
    });
    on('mobile-device-status', (d, s) => {
      d.participantId = s.sub;
      toRoom(s).emit('mobile-device-status', d);
      if (s.institutionId) io.to(`inst:obs:${s.roomId}`).emit('mobile-device-status', d);
    });

    on('chat-message', (d, s) => {
      const msg = {
        id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        senderId: s.sub,
        senderName: s.name,
        senderRole: s.role,
        text: d.text,
        timestamp: Date.now(),
      };
      io.to(s.roomId).emit('chat-message', msg);
      if (s.institutionId) {
        const m = instRooms.get(s.roomId);
        if (m) {
          m.chatHistory.push(msg);
          if (m.chatHistory.length > MAX_INST_CHAT) m.chatHistory.shift();
        }
        io.to(`inst:obs:${s.roomId}`).emit('chat-message', msg);
      }
    });

    on('recording-state-changed', async (d, s) => {
      const current = await store.getRecording(s.roomId);
      if (!d.isRecording && current && current.startedById && current.startedById !== s.sub) return false; // only the starter may stop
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
      if (d.isRecording) recordingRooms.add(s.roomId);
      else recordingRooms.delete(s.roomId);
      toRoom(s).emit('recording-state-changed', payload);
      if (s.institutionId) io.to(`inst:obs:${s.roomId}`).emit('recording-state-changed', payload);
    });

    on('participant-media-state', (d, s) => {
      const payload = { participantId: s.sub, audioMuted: d.audioMuted, videoEnabled: d.videoEnabled, speaking: d.speaking };
      toRoom(s).emit('participant-media-state', payload);
      if (s.institutionId) io.to(`inst:obs:${s.roomId}`).emit('participant-media-state', payload);
    });

    // ---- Institutional room silent sync (only accepted for rooms with institutionId !== null) ----
    on('institution-preview-frame', (d, s) => {
      if (!s.institutionId) return false;
      const settings = getInstSettings(s.institutionId);
      if (!settings.cctvPreviewEnabled) return false;
      const watchers = wallWatchers.get(s.institutionId);
      if (!watchers || watchers.size === 0) return false;
      const m = instRooms.get(s.roomId);
      if (!m) return false;
      m.preview = { dataUrl: d.dataUrl, feedType: d.feedType, capturedAt: d.capturedAt };
      io.to(`inst:wall:${s.institutionId}`).emit('institution-room-preview', {
        roomId: s.roomId,
        preview: m.preview,
      });
    });

    on('case-update', (d, s) => {
      if (!s.institutionId) return false;
      const m = instRooms.get(s.roomId);
      if (m) m.caseDetails = d;
      io.to(`inst:obs:${s.roomId}`).emit('case-update', d);
    });

    on('freeze-studio-state', (d, s) => {
      if (!s.institutionId) return false;
      const m = instRooms.get(s.roomId);
      if (m) m.activeFreeze = d.open ? d : null;
      io.to(`inst:obs:${s.roomId}`).emit('freeze-studio-state', d);
    });

    on('institution-snapshot-sync', (d, s) => {
      if (!s.institutionId) return false;
      const m = instRooms.get(s.roomId);
      if (!m) return false;
      if (d.action === 'upsert' && d.snapshot) {
        const idx = m.snapshots.findIndex((x) => x.id === d.snapshot.id);
        if (idx >= 0) m.snapshots[idx] = d.snapshot;
        else {
          m.snapshots.push(d.snapshot);
          if (m.snapshots.length > MAX_INST_SNAPSHOTS) m.snapshots.shift();
        }
      } else if (d.action === 'delete' && d.snapshotId) {
        m.snapshots = m.snapshots.filter((x) => x.id !== d.snapshotId);
      }
      io.to(`inst:obs:${s.roomId}`).emit('institution-snapshot-sync', d);
      void emitWallUpdate(s.roomId, s.institutionId);
    });

    // ---- Institutional Admin CCTV Wall + Stealth Observer Signaling ----
    async function authenticateAdminCookie() {
      if (!institutionAuth) return null;
      return await institutionAuth.verifySessionCookie(socket.request.headers.cookie);
    }

    function leaveObservation(roomId) {
      if (!roomId) return;
      const set = obsWatchers.get(roomId);
      if (set) {
        set.delete(socket.id);
        if (set.size === 0) obsWatchers.delete(roomId);
      }
      socket.leave(`inst:obs:${roomId}`);
      io.to(roomId).emit('observer-stop', { observerId: socket.id });
    }

    socket.on('institution-wall-join', async (raw) => {
      if (session) return strike('role-forbidden', { event: 'institution-wall-join' });
      const admin = await authenticateAdminCookie();
      if (!admin) return socket.emit('observer-error', { code: 'UNAUTHORIZED', message: 'Admin session expired' });
      const v = validateEvent('institution-wall-join', raw);
      if (!v.ok) return;
      adminSession = {
        role: 'institution-admin',
        adminId: admin.adminId || null,
        institutionId: admin.institutionId,
        email: admin.email,
        wall: true,
        observingRoomId: adminSession ? adminSession.observingRoomId : null,
      };
      socket.data.adminSession = adminSession;
      clearTimeout(joinTimeout);
      await socket.join(`inst:wall:${admin.institutionId}`);
      let set = wallWatchers.get(admin.institutionId);
      const wasEmpty = !set || set.size === 0;
      if (!set) {
        set = new Set();
        wallWatchers.set(admin.institutionId, set);
      }
      set.add(socket.id);
      if (wasEmpty) notifyPreviewDemand(admin.institutionId);
    });

    socket.on('institution-observe-room', async (raw) => {
      if (session) return strike('role-forbidden', { event: 'institution-observe-room' });
      const admin = await authenticateAdminCookie();
      if (!admin) return socket.emit('observer-error', { code: 'UNAUTHORIZED', message: 'Admin session expired' });
      const v = validateEvent('institution-observe-room', raw);
      if (!v.ok) return socket.emit('observer-error', { code: 'INVALID', message: 'Invalid room id' });
      const targetRoomId = v.data.roomId;
      const roomMeta = await store.getRoom(targetRoomId);
      if (!roomMeta || !roomMeta.institutionId || roomMeta.institutionId !== admin.institutionId || roomMeta.endedAt) {
        return socket.emit('observer-error', { code: 'FORBIDDEN', message: 'You are not authorized to monitor this consultation.' });
      }
      const settings = getInstSettings(admin.institutionId);
      const maxObservers = settings.maxConcurrentObservers;
      let set = obsWatchers.get(targetRoomId);
      if (!hasLiveKit && set && !set.has(socket.id) && set.size >= maxObservers) {
        return socket.emit('observer-error', {
          code: 'OBSERVER_LIMIT',
          message: `Maximum live monitors (${maxObservers}) active for this room.`,
        });
      }
      if (adminSession && adminSession.observingRoomId && adminSession.observingRoomId !== targetRoomId) {
        leaveObservation(adminSession.observingRoomId);
      }
      adminSession = {
        role: 'institution-admin',
        adminId: admin.adminId || null,
        institutionId: admin.institutionId,
        email: admin.email,
        wall: adminSession ? adminSession.wall : false,
        observingRoomId: targetRoomId,
      };
      socket.data.adminSession = adminSession;
      clearTimeout(joinTimeout);
      if (!set) {
        set = new Set();
        obsWatchers.set(targetRoomId, set);
      }
      set.add(socket.id);
      await socket.join(`inst:obs:${targetRoomId}`);

      const mirror = getOrCreateInstMirror(roomMeta);
      const [participants, recording, iceRes] = await Promise.all([
        store.listParticipants(targetRoomId),
        store.getRecording(targetRoomId),
        ice.getIceServers({ label: `obs-${socket.id}` }),
      ]);
      socket.emit('observer-room-state', {
        roomId: targetRoomId,
        institutionId: roomMeta.institutionId,
        departmentLabel: roomMeta.departmentLabel || null,
        createdAt: roomMeta.createdAt || Date.now(),
        participants,
        iceServers: iceRes.iceServers,
        iceTtlSeconds: iceRes.ttlSeconds,
        isLiveKitAvailable: hasLiveKit,
        observerAudioAllowed: settings.observerAudioAllowed,
        recording,
        networkStage: mirror ? mirror.networkStage : 'optimal',
        pausedFeeds: mirror ? mirror.pausedFeeds : {},
        caseDetails: mirror ? mirror.caseDetails : null,
        chatHistory: mirror ? mirror.chatHistory : [],
        snapshots: mirror ? mirror.snapshots : [],
        activeFreeze: mirror ? mirror.activeFreeze : null,
        recentStrokes: mirror ? mirror.recentStrokes : [],
      });
      if (!hasLiveKit) {
        io.to(targetRoomId).emit('observer-start', { observerId: socket.id });
      }
    });

    socket.on('institution-observe-leave', (raw) => {
      if (!adminSession) return;
      const v = validateEvent('institution-observe-leave', raw);
      const target = (v.ok && v.data.roomId) || adminSession.observingRoomId;
      if (target && adminSession.observingRoomId === target) {
        leaveObservation(target);
        adminSession.observingRoomId = null;
      }
    });

    socket.on('observer-signal', async (raw) => {
      const v = validateEvent('observer-signal', raw);
      if (!v.ok) return strike('invalid-payload', { event: 'observer-signal', error: v.error });
      const d = v.data;
      if (adminSession && adminSession.observingRoomId) {
        const roomId = adminSession.observingRoomId;
        if (!(await isPeerInRoom(roomId, d.targetId))) return;
        io.to(d.targetId).emit('observer-signal', {
          senderId: socket.id,
          senderRole: 'institution-admin',
          signal: d.signal,
        });
      } else if (session && session.institutionId) {
        const watchers = obsWatchers.get(session.roomId);
        if (!watchers || !watchers.has(d.targetId)) return;
        io.to(d.targetId).emit('observer-signal', {
          senderId: socket.id,
          senderParticipantId: session.sub,
          senderRole: session.role,
          signal: d.signal,
          streamType: d.streamType,
          trackMeta: d.trackMeta,
        });
      }
    });

    on('qos-telemetry', (d, s) => {
      qos.record(s.roomId, s.sub, s.role, d);
      if (metrics) {
        metrics.rtt.child().observe(d.rttMs);
        metrics.loss.child().observe(d.packetLossPercent);
        metrics.uplink.child().observe(d.uplinkKbps);
      }
      const ls = localSessions.get(socket.id);
      if (ls) ls.tier = d.tier;
      // Telemetry is high-frequency: debug level, and only every 10th sample at info.
      if (slog.isLevelEnabled('debug')) slog.debug({ event: 'qos', roomId: s.roomId, role: s.role, ...d }, 'qos');
      else if (++qosSeen % 10 === 1) slog.info({ event: 'qos', roomId: s.roomId, role: s.role, ...d }, 'qos (sampled 1/10)');
    });

    if (socket.recovered) {
      clearTimeout(joinTimeout);
      recover();
    }

    socket.on('disconnect', async (reason) => {
      clearTimeout(joinTimeout);
      clearTimeout(iceTimer);
      clearTimeout(expTimer);
      localSessions.delete(socket.id);
      if (adminSession) {
        const a = adminSession;
        adminSession = null;
        if (a.wall) {
          const set = wallWatchers.get(a.institutionId);
          if (set) {
            set.delete(socket.id);
            if (set.size === 0) {
              wallWatchers.delete(a.institutionId);
              notifyPreviewDemand(a.institutionId);
            }
          }
        }
        if (a.observingRoomId) {
          const set = obsWatchers.get(a.observingRoomId);
          if (set) {
            set.delete(socket.id);
            if (set.size === 0) obsWatchers.delete(a.observingRoomId);
          }
          io.to(a.observingRoomId).emit('observer-stop', { observerId: socket.id });
        }
        return;
      }
      if (!session) return;
      const s = session;
      session = null;
      try {
        const removed = await store.removeParticipant(s.roomId, s.sub, socket.id);
        peerCache.delete(s.roomId);
        if (!removed) return; // replaced by a newer socket of the same participant (peer-left already sent)
        io.to(s.roomId).emit('peer-left', { socketId: socket.id, participantId: s.sub, role: s.role, streamEpoch: s.streamEpoch });
        if (s.institutionId) {
          io.to(`inst:obs:${s.roomId}`).emit('observer-peer-left', { socketId: socket.id, participantId: s.sub, role: s.role });
          void emitWallUpdate(s.roomId, s.institutionId);
        }
        const rec = await store.getRecording(s.roomId);
        if (rec && rec.startedById === s.sub) {
          await store.setRecording(s.roomId, null);
          recordingRooms.delete(s.roomId);
          io.to(s.roomId).emit('recording-state-changed', { ...rec, isRecording: false, isPaused: false, timestamp: Date.now() });
        }
        const q = qos.summarizeParticipant(s.roomId, s.sub);
        audit.record({ event: 'user_left', roomId: s.roomId, actorId: s.sub, role: s.role, ip, meta: q ? { reason, qos: q } : { reason } });
        slog.info({ roomId: s.roomId, role: s.role, reason }, 'left room');
      } catch (err) {
        slog.error({ err: err && err.stack }, 'disconnect cleanup failed');
      }
    });
  });

  /** Emit SERVER_SHUTDOWN, wait up to drainMs for clients to leave, then close everything. */
  async function close({ drainMs = 0 } = {}) {
    clearInterval(heartbeat);
    io.emit('room-warning', { type: 'SERVER_SHUTDOWN', message: 'Server is restarting; reconnecting shortly.' });
    const deadline = Date.now() + drainMs;
    while (drainMs > 0 && io.engine && io.engine.clientsCount > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise((resolve) => io.close(() => resolve()));
    if (redisSub) await redisSub.quit().catch(() => {});
  }

  return { io, close, revokeMobile, endRoom, forgetRoom, listInstitutionRooms, disconnectInstitutionAdmins, getLiveStats, notifyPreviewDemand };
}

module.exports = { createSocketServer };
