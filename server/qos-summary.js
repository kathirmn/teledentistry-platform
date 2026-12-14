'use strict';

const TIERS = ['optimal', 'moderate', 'critical'];
const STAGES = ['lan-ultra', 'optimal', 'balanced', 'shed-1', 'shed-2', 'survival'];
const STAGE_RANK = { 'lan-ultra': -1, optimal: 0, balanced: 1, 'shed-1': 2, 'shed-2': 3, survival: 4 };
const RING = 512; // rtt samples kept per participant for the p95 estimate
const MAX_GAP_MS = 30_000; // never credit more than this to a tier between two samples

function legacyStageFromTier(tier) {
  if (tier === 'moderate') return 'balanced';
  if (tier === 'critical') return 'survival';
  return 'optimal';
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

const r1 = (n) => Math.round(n * 10) / 10;

/**
 * Bounded in-memory QoS aggregation per room/participant (metadata only, no media).
 * record(roomId, participantId, role, sample, tsMs); summarize*() return plain JSON-safe objects.
 */
function createQosAggregator({ maxRooms = 500, maxParticipantsPerRoom = 16, now = Date.now } = {}) {
  const rooms = new Map(); // roomId -> Map<participantId, acc>

  function record(roomId, pid, role, sample, ts = now()) {
    let room = rooms.get(roomId);
    if (!room) {
      if (rooms.size >= maxRooms) rooms.delete(rooms.keys().next().value); // evict oldest-created
      room = new Map();
      rooms.set(roomId, room);
    }
    let a = room.get(pid);
    if (!a) {
      if (room.size >= maxParticipantsPerRoom) return false;
      a = {
        role,
        count: 0,
        rttSum: 0,
        lossSum: 0,
        upSum: 0,
        ring: [],
        ringPos: 0,
        tierMs: { optimal: 0, moderate: 0, critical: 0 },
        stageMs: { 'lan-ultra': 0, optimal: 0, balanced: 0, 'shed-1': 0, 'shed-2': 0, survival: 0 },
        shedCount: 0,
        recoveryCount: 0,
        lastTs: null,
        lastTier: null,
        lastStage: null,
      };
      room.set(pid, a);
    }
    a.role = role;
    a.count += 1;
    a.rttSum += sample.rttMs;
    a.lossSum += sample.packetLossPercent;
    a.upSum += sample.uplinkKbps;
    if (a.ring.length < RING) a.ring.push(sample.rttMs);
    else {
      a.ring[a.ringPos] = sample.rttMs;
      a.ringPos = (a.ringPos + 1) % RING;
    }
    const stage = sample.stage && STAGE_RANK[sample.stage] !== undefined ? sample.stage : legacyStageFromTier(sample.tier);
    if (a.lastTs !== null && a.lastTier) a.tierMs[a.lastTier] += Math.min(Math.max(0, ts - a.lastTs), MAX_GAP_MS);
    if (a.lastTs !== null && a.lastStage) a.stageMs[a.lastStage] += Math.min(Math.max(0, ts - a.lastTs), MAX_GAP_MS);
    if (a.lastStage && STAGE_RANK[stage] > STAGE_RANK[a.lastStage] && STAGE_RANK[stage] >= 2) a.shedCount += 1;
    else if (a.lastStage && STAGE_RANK[stage] < STAGE_RANK[a.lastStage]) a.recoveryCount += 1;
    a.lastTs = ts;
    a.lastTier = sample.tier;
    a.lastStage = stage;
    return true;
  }

  function fmt(a) {
    const sorted = [...a.ring].sort((x, y) => x - y);
    const tiers = {};
    for (const t of TIERS) tiers[t] = Math.round(a.tierMs[t] / 1000);
    const stages = {};
    for (const s of STAGES) stages[s] = Math.round(a.stageMs[s] / 1000);
    return {
      role: a.role,
      samples: a.count,
      avgRttMs: a.count ? r1(a.rttSum / a.count) : null,
      p95RttMs: percentile(sorted, 0.95),
      avgLossPercent: a.count ? Math.round((a.lossSum / a.count) * 100) / 100 : null,
      avgUplinkKbps: a.count ? Math.round(a.upSum / a.count) : null,
      timeInTierSeconds: tiers,
      timeInStageSeconds: stages,
      shedCount: a.shedCount,
      recoveryCount: a.recoveryCount,
    };
  }

  return {
    record,
    summarizeParticipant(roomId, pid) {
      const a = rooms.get(roomId) && rooms.get(roomId).get(pid);
      return a ? fmt(a) : null;
    },
    summarizeRoom(roomId) {
      const room = rooms.get(roomId);
      if (!room) return { participants: {} };
      const participants = {};
      for (const [pid, a] of room) participants[pid] = fmt(a);
      return { participants };
    },
    dropRoom(roomId) {
      rooms.delete(roomId);
    },
    size: () => rooms.size,
  };
}

module.exports = { createQosAggregator };
