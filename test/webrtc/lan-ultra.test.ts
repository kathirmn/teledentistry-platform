import { describe, it, expect } from 'vitest';
import {
  INITIAL_STAGE_STATE,
  computeNetworkStage,
  type PeerStatsSample,
} from '@/lib/webrtc/stats';
import { getEncodingProfile, stageToLegacyTier } from '@/lib/webrtc/sender-params';
import {
  LAN_GRID_RTC_CONFIG,
  adaptiveGridFps,
  chairStaggerMs,
  decodeFloorFrame,
  encodeFloorFrame,
} from '@/lib/webrtc/floor-grid-codec';
import { probeIce } from '@/lib/precall-checks';

function makeSample(overrides: Partial<PeerStatsSample> = {}): PeerStatsSample {
  return {
    rttMs: 6,
    lossPercent: 0,
    availableUplinkKbps: 10_000,
    sentKbps: 1500,
    sentVideoKbps: 1400,
    hasActiveOutboundVideo: true,
    fps: 24,
    qualityLimitationReason: 'none',
    jitterMs: 1,
    candidateType: 'host',
    selectedCandidatePairId: 'pair-lan',
    timestamp: Date.now(),
    ...overrides,
  };
}

describe('Auto-Hybrid LAN Engine & Stage 0-LAN (lan-ultra)', () => {
  it('enforces zero-TURN iceServers: [] for Tier 1 LAN Floor Grid', () => {
    expect(LAN_GRID_RTC_CONFIG.iceServers).toEqual([]);
  });

  it('round-trips binary ArrayBuffer floor frames cleanly', () => {
    const raw = new Uint8Array([1, 2, 3, 4, 5, 250, 255]);
    const now = 1734170000123;
    const encoded = encodeFloorFrame('intraoral', 480, 270, now, raw);
    const decoded = decodeFloorFrame(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded?.feedType).toBe('intraoral');
    expect(decoded?.width).toBe(480);
    expect(decoded?.height).toBe(270);
    expect(decoded?.capturedAt).toBe(now);
    expect(Array.from(decoded?.bytes ?? [])).toEqual(Array.from(raw));
  });

  it('computes adaptive grid FPS and deterministic stagger offsets', () => {
    expect(adaptiveGridFps(4)).toBe(2.5);
    expect(adaptiveGridFps(10)).toBe(1.5);
    expect(adaptiveGridFps(20)).toBe(1.0);
    const stagger = chairStaggerMs('CASE-ABC123');
    expect(stagger).toBeGreaterThanOrEqual(0);
    expect(stagger).toBeLessThan(1500);
    expect(stagger % 100).toBe(0);
  });

  it('promotes optimal -> lan-ultra on host <15ms RTT and steps down on congestion', () => {
    let state = { ...INITIAL_STAGE_STATE };
    let t = 1000;
    // 5 warmup ticks
    for (let i = 0; i < 5; i++) {
      state = computeNetworkStage(state, makeSample(), t, { lanUltraHdEnabled: true });
      t += 2000;
    }
    expect(state.stage).toBe('optimal');

    // 3 clean host LAN ticks -> promotes to lan-ultra
    for (let i = 0; i < 3; i++) {
      state = computeNetworkStage(state, makeSample(), t, { lanUltraHdEnabled: true });
      t += 2000;
    }
    expect(state.stage).toBe('lan-ultra');
    expect(stageToLegacyTier('lan-ultra')).toBe('optimal');
    expect(getEncodingProfile('intraoral', 'lan-ultra')).toEqual({
      active: true,
      maxBitrate: 3_000_000,
      maxFramerate: 24,
      scaleResolutionDownBy: 1,
    });
    expect(getEncodingProfile('webcam', 'lan-ultra').maxBitrate).toBe(900_000);

    // Congestion returns -> steps down to optimal seamlessly
    state = computeNetworkStage(
      state,
      makeSample({ qualityLimitationReason: 'bandwidth', rttMs: 45 }),
      t,
      { lanUltraHdEnabled: true }
    );
    expect(state.stage).toBe('optimal');
  });

  it('never promotes to lan-ultra when lanUltraHdEnabled is false (normal mode untouched)', () => {
    let state = { ...INITIAL_STAGE_STATE };
    let t = 1000;
    for (let i = 0; i < 10; i++) {
      state = computeNetworkStage(state, makeSample(), t, { lanUltraHdEnabled: false });
      t += 2000;
    }
    expect(state.stage).toBe('optimal');
  });

  it('resolves STUN probeIce immediately on first srflx candidate without waiting full timeout', async () => {
    const origPc = globalThis.RTCPeerConnection;
    let closed = false;
    class MockPc {
      onicecandidate: ((e: { candidate: { type: string } | null }) => void) | null = null;
      createDataChannel() { return {}; }
      async createOffer() { return { type: 'offer', sdp: 'v=0' }; }
      async setLocalDescription() {
        setTimeout(() => {
          this.onicecandidate?.({ candidate: { type: 'srflx' } });
        }, 15);
      }
      close() { closed = true; }
    }
    (globalThis as unknown as { RTCPeerConnection: typeof MockPc }).RTCPeerConnection = MockPc;
    try {
      const t0 = Date.now();
      const res = await probeIce([{ urls: 'stun:stun.l.google.com:19302' }], 6000);
      expect(res.srflx).toBe(1);
      expect(Date.now() - t0).toBeLessThan(500);
      expect(closed).toBe(true);
    } finally {
      (globalThis as unknown as { RTCPeerConnection: typeof origPc }).RTCPeerConnection = origPc;
    }
  });
});
