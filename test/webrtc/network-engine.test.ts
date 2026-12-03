import { describe, expect, it } from 'vitest';
import {
  INITIAL_TIER_STATE,
  RECOVER_TICKS,
  UPLINK_CRITICAL_KBPS,
  UPLINK_MODERATE_KBPS,
  classifyMetrics,
  computeTier,
  mergeSamples,
  parseStatsReport,
  type PeerStatsSample,
  type TierState,
} from '@/lib/webrtc/stats';
import { ENCODING_PROFILES, FEED_PRIORITY, degradationPreferenceFor, pausedFeedsForTier } from '@/lib/webrtc/sender-params';
import { maxResolutionTarget, MAX_CAPTURE_AREA } from '@/lib/webrtc/capture';
import type { LowBandwidthTier } from '@/lib/webrtc-types';

const kbps = (bps?: number) => (bps ?? 0) / 1000;
/** What the junior's encoders ask for at a tier (intraoral + face), in kbps. */
const juniorDemand = (tier: LowBandwidthTier) => kbps(ENCODING_PROFILES.intraoral[tier].maxBitrate) + kbps(ENCODING_PROFILES.webcam[tier].maxBitrate);

const sample = (p: Partial<PeerStatsSample>): PeerStatsSample => ({
  rttMs: 20,
  lossPercent: 0,
  sendLossPercent: 0,
  availableUplinkKbps: 20_000,
  sentKbps: 3000,
  fps: 30,
  qualityLimitationReason: 'none',
  bandwidthLimited: false,
  jitterMs: 2,
  timestamp: 0,
  ...p,
});

/**
 * Tiny GCC-like uplink model: the estimate climbs (probing) while the encoders want more than it allows and the link
 * has room, and otherwise settles just above what is actually sent. That "settles at demand" behaviour is exactly what
 * made the old engine lock itself into the critical tier.
 */
function simulate(opts: { capacityKbps: number; ticks: number; lossPercent?: (t: number) => number; start?: number }) {
  let est = opts.start ?? 1500;
  let state: TierState = { ...INITIAL_TIER_STATE };
  let history: PeerStatsSample[] = [];
  const tiers: LowBandwidthTier[] = [];
  for (let t = 0; t < opts.ticks; t++) {
    const demand = juniorDemand(state.tier);
    if (demand > est && opts.capacityKbps > est) est = Math.min(opts.capacityKbps, est * 1.25 + 50);
    else est = Math.min(opts.capacityKbps, Math.max(est * 0.97, demand * 1.05));
    const loss = opts.lossPercent?.(t) ?? 0;
    const r = computeTier(
      state,
      sample({ availableUplinkKbps: Math.round(est), bandwidthLimited: demand > est * 1.02, sendLossPercent: loss, lossPercent: loss, sentKbps: Math.min(demand, est) }),
      history
    );
    state = r.state;
    history = r.history;
    tiers.push(state.tier);
  }
  return tiers;
}

describe('no lock-in: weak tiers can always climb back out', () => {
  it('each degraded tier still asks for more than the threshold needed to leave it', () => {
    // If a tier's own caps were below its exit threshold, the estimate could never prove the link recovered.
    expect(juniorDemand('critical')).toBeGreaterThan(UPLINK_CRITICAL_KBPS * 2);
    expect(juniorDemand('moderate')).toBeGreaterThan(UPLINK_MODERATE_KBPS * 2);
  });

  it('a fast link (90 Mbps) never leaves optimal', () => {
    expect(simulate({ capacityKbps: 90_000, ticks: 120 }).every((t) => t === 'optimal')).toBe(true);
  });

  it('starting from a pessimistic estimate, a fast link ends optimal', () => {
    const tiers = simulate({ capacityKbps: 90_000, ticks: 60, start: 300 });
    expect(tiers.at(-1)).toBe('optimal');
  });

  it('a burst of real loss degrades, then fully recovers once the loss stops', () => {
    const tiers = simulate({ capacityKbps: 90_000, ticks: 80, lossPercent: (t) => (t >= 10 && t < 25 ? 20 : 0) });
    expect(tiers.slice(10, 30)).toContain('critical');
    expect(tiers.at(-1)).toBe('optimal');
  });

  it('a genuinely thin uplink settles in a weak tier instead of oscillating forever', () => {
    const tiers = simulate({ capacityKbps: 400, ticks: 150 });
    expect(tiers.at(-1)).toBe('critical');
    const tail = tiers.slice(-60);
    const flips = tail.filter((t, i) => i > 0 && t !== tail[i - 1]).length;
    expect(flips).toBeLessThanOrEqual(4); // back-off keeps probing rare
  });
});

describe('classification', () => {
  it('ignores a low estimate while the encoders are not bandwidth-limited (demand is simply low)', () => {
    expect(classifyMetrics({ rttMs: 20, lossPercent: 0, uplinkKbps: 300, bandwidthLimitedShare: 0 })).toBe('optimal');
    expect(classifyMetrics({ rttMs: 20, lossPercent: 0, uplinkKbps: 300, bandwidthLimitedShare: 1 })).toBe('critical');
    expect(classifyMetrics({ rttMs: 20, lossPercent: 0, uplinkKbps: 1000, bandwidthLimitedShare: 1 })).toBe('moderate');
  });
  it('loss and RTT on our own media still count', () => {
    expect(classifyMetrics({ rttMs: 20, lossPercent: 7, uplinkKbps: null, bandwidthLimitedShare: 0 })).toBe('moderate');
    expect(classifyMetrics({ rttMs: 20, lossPercent: 15, uplinkKbps: null, bandwidthLimitedShare: 0 })).toBe('critical');
    expect(classifyMetrics({ rttMs: 350, lossPercent: 0, uplinkKbps: null })).toBe('moderate');
    expect(classifyMetrics({ rttMs: 150, lossPercent: 0, uplinkKbps: null })).toBe('optimal'); // ordinary TURN RTT is fine
  });
  it("loss on what WE receive (the other side's uplink) does not degrade our sending", () => {
    let state: TierState = { ...INITIAL_TIER_STATE };
    let history: PeerStatsSample[] = [];
    for (let i = 0; i < 10; i++) {
      const r = computeTier(state, sample({ lossPercent: 30, sendLossPercent: 0 }), history);
      state = r.state;
      history = r.history;
    }
    expect(state.tier).toBe('optimal');
  });
  it('a failed upgrade doubles the wait before the next attempt', () => {
    let state: TierState = { ...INITIAL_TIER_STATE, tier: 'critical' };
    let history: PeerStatsSample[] = [];
    const feed = (p: Partial<PeerStatsSample>, n: number) => {
      for (let i = 0; i < n; i++) {
        const r = computeTier(state, sample(p), history);
        state = r.state;
        history = r.history;
      }
    };
    feed({}, RECOVER_TICKS + 3); // healthy -> upgrade
    expect(state.tier).toBe('optimal');
    feed({ sendLossPercent: 20 }, 4); // immediately bad again -> bounce
    expect(state.tier).toBe('critical');
    expect(state.recoverNeeded).toBe(RECOVER_TICKS * 2);
  });
});

describe('stats parsing', () => {
  const report = (entries: Record<string, unknown>[]) => ({ forEach: (cb: (v: unknown) => void) => entries.forEach(cb) });
  it('separates loss on our uplink from loss on what we receive, and flags bandwidth limitation', () => {
    const { sample: s } = parseStatsReport(
      report([
        { id: 'o1', type: 'outbound-rtp', kind: 'video', bytesSent: 1000, qualityLimitationReason: 'bandwidth', timestamp: 1000 },
        { id: 'r1', type: 'remote-inbound-rtp', fractionLost: 0.02, roundTripTime: 0.03, timestamp: 1000 },
      ]),
      null
    );
    expect(s.bandwidthLimited).toBe(true);
    expect(s.sendLossPercent).toBe(2);
    const merged = mergeSamples([s, { ...s, bandwidthLimited: false, sendLossPercent: 5 }])!;
    expect(merged.bandwidthLimited).toBe(true);
    expect(merged.sendLossPercent).toBe(5);
  });
});

describe('feed policy', () => {
  it('audio/intraoral get the largest share, faces the smallest; clinical feeds keep resolution', () => {
    expect(FEED_PRIORITY.intraoral).toBe('high');
    expect(FEED_PRIORITY.mobile).toBe('medium');
    expect(FEED_PRIORITY.webcam).toBe('low');
    expect(degradationPreferenceFor('intraoral')).toBe('maintain-resolution');
    expect(degradationPreferenceFor('mobile')).toBe('maintain-resolution');
    expect(degradationPreferenceFor('senior-cam')).toBe('balanced');
  });
  it('intraoral is never downscaled by the network, at any tier', () => {
    for (const t of ['optimal', 'moderate', 'critical'] as const) expect(ENCODING_PROFILES.intraoral[t].scaleResolutionDownBy).toBe(1);
  });
  it('no tier reports a paused feed', () => {
    for (const t of ['optimal', 'moderate', 'critical'] as const) expect(Object.values(pausedFeedsForTier(t)).some(Boolean)).toBe(false);
  });
});

describe('capture: maximum intraoral resolution', () => {
  it('targets the sensor maximum when it is meaningfully larger than the opened mode', () => {
    expect(maxResolutionTarget({ width: { max: 1600 }, height: { max: 1200 } }, { width: 1280, height: 720 })).toEqual({ width: 1600, height: 1200 });
  });
  it('does nothing when already at (or near) the maximum, or without capabilities', () => {
    expect(maxResolutionTarget({ width: { max: 1920 }, height: { max: 1080 } }, { width: 1920, height: 1080 })).toBeNull();
    expect(maxResolutionTarget(undefined, { width: 640, height: 480 })).toBeNull();
    expect(maxResolutionTarget({ width: {}, height: { max: 1080 } }, { width: 640, height: 480 })).toBeNull();
  });
  it('keeps common intraoral sensors at full native resolution', () => {
    expect(maxResolutionTarget({ width: { max: 2048 }, height: { max: 1536 } }, { width: 1920, height: 1080 })).toEqual({ width: 2048, height: 1536 });
  });
  it('caps huge sensors (incl. 4K) at the area limit, keeping aspect ratio and even dimensions', () => {
    expect(maxResolutionTarget({ width: { max: 3840 }, height: { max: 2160 } }, { width: 1280, height: 720 })).toEqual({ width: 2560, height: 1440 });
    const t = maxResolutionTarget({ width: { max: 8000 }, height: { max: 6000 } }, { width: 1920, height: 1080 })!;
    expect(t.width * t.height).toBeLessThanOrEqual(MAX_CAPTURE_AREA);
    expect(t.width % 2).toBe(0);
    expect(t.height % 2).toBe(0);
    expect(t.width / t.height).toBeCloseTo(4 / 3, 2);
  });
});

