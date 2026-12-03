import { describe, expect, it } from 'vitest';
import {
  BALANCED_PROBE_COOLDOWN_STEPS_MS,
  DEGRADE_TICKS,
  INITIAL_STAGE_STATE,
  PROBE_COOLDOWN_STEPS_MS,
  WARMUP_TICKS,
  computeNetworkStage,
  mergeSamples,
  type NetworkStageState,
  type PeerStatsSample,
} from '@/lib/webrtc/stats';
import {
  INITIAL_CPU_STATE,
  applyTierToSender,
  composeProfile,
  nextCpuState,
  pausedFeedsForStage,
  priorityForFeed,
  resolveCoreFeed,
} from '@/lib/webrtc/sender-params';

function makeSample(overrides: Partial<PeerStatsSample> = {}): PeerStatsSample {
  return {
    rttMs: 22,
    lossPercent: 0,
    outboundLossPercent: 0,
    inboundLossPercent: 0,
    availableUplinkKbps: 2500,
    sentKbps: 1200,
    sentVideoKbps: 1150,
    hasActiveOutboundVideo: true,
    fps: 15,
    qualityLimitationReason: 'none',
    cpuLimited: false,
    jitterMs: 4,
    selectedCandidatePairId: 'pair-fiber-1',
    candidateType: 'host',
    timestamp: 1000,
    ...overrides,
  };
}

function advanceTicks(
  start: NetworkStageState,
  count: number,
  sampleOrFn: Partial<PeerStatsSample> | ((i: number) => Partial<PeerStatsSample>),
  t0 = 0,
  dt = 2000
): NetworkStageState {
  let st = start;
  for (let i = 0; i < count; i++) {
    const ov = typeof sampleOrFn === 'function' ? sampleOrFn(i) : sampleOrFn;
    st = computeNetworkStage(st, makeSample({ ...ov, timestamp: t0 + i * dt }), t0 + i * dt);
  }
  return st;
}

describe('Clinical 5-stage network engine', () => {
  it('1. Fiber Wi-Fi + receive-only Mobile PC + static wall scene stays Stage 0 (optimal), zero feeds paused', () => {
    const clinicToSenior = makeSample({
      rttMs: 18,
      lossPercent: 0,
      availableUplinkKbps: 550, // Chrome GCC resting low on a static 450 kbps webcam scene
      sentKbps: 480,
      sentVideoKbps: 440,
      hasActiveOutboundVideo: true,
      qualityLimitationReason: 'none',
    });
    const clinicToMobileRecvOnly = makeSample({
      rttMs: 32,
      lossPercent: 0,
      availableUplinkKbps: 220, // recvonly PC should NEVER poison outbound uplink
      sentKbps: 12,
      sentVideoKbps: 0,
      hasActiveOutboundVideo: false,
      qualityLimitationReason: 'none',
    });

    const merged = mergeSamples([clinicToSenior, clinicToMobileRecvOnly])!;
    expect(merged.availableUplinkKbps).toBe(550);

    // Run 10s warmup + 20s steady static Fiber
    let st = advanceTicks(INITIAL_STAGE_STATE, WARMUP_TICKS + 10, () => merged, 0, 2000);
    expect(st.stage).toBe('optimal');
    expect(pausedFeedsForStage(st.stage)).toEqual({
      intraoral: false,
      webcam: false,
      'senior-cam': false,
      mobile: false,
    });
  });

  it('2. 4G Mobile Hotspot (~1.1 Mbps, steady 130ms RTT, 1.5% loss) settles in Stage 1 (balanced) with all cameras live', () => {
    // 10s warmup anchors baselineRttMs = 130ms
    let st = advanceTicks(
      INITIAL_STAGE_STATE,
      WARMUP_TICKS,
      { rttMs: 130, lossPercent: 1.5, availableUplinkKbps: 1100, qualityLimitationReason: 'none' },
      0
    );
    expect(st.stage).toBe('optimal');
    expect(st.baselineRttMs).toBe(130);

    // Bandwidth-limited at 1100 kbps triggers 0 -> 1 after 3 ticks (6s), then settles in Stage 1
    st = advanceTicks(
      st,
      DEGRADE_TICKS,
      { rttMs: 135, lossPercent: 1.5, availableUplinkKbps: 1100, qualityLimitationReason: 'bandwidth' },
      10_000
    );
    expect(st.stage).toBe('balanced');
    expect(pausedFeedsForStage(st.stage)).toEqual({
      intraoral: false,
      webcam: false,
      'senior-cam': false,
      mobile: false,
    });

    // Steady 130ms RTT + 1.5% loss does NOT shed to shed-1
    st = advanceTicks(
      st,
      10,
      { rttMs: 135, lossPercent: 1.5, availableUplinkKbps: 1100, qualityLimitationReason: 'none' },
      16_000
    );
    expect(st.stage).toBe('balanced');
  });

  it('3. Progressive 1-by-1 shedding under escalating congestion: webcam -> senior-cam -> mobile', () => {
    let st = advanceTicks(INITIAL_STAGE_STATE, WARMUP_TICKS, { rttMs: 25 }, 0);

    // Stage 0 -> 1
    st = advanceTicks(st, DEGRADE_TICKS, { lossPercent: 5, qualityLimitationReason: 'bandwidth', availableUplinkKbps: 1200 }, 10_000);
    expect(st.stage).toBe('balanced');

    // Stage 1 -> 2 (shed-1: pauses webcam only)
    st = advanceTicks(st, DEGRADE_TICKS, { lossPercent: 7, qualityLimitationReason: 'bandwidth', availableUplinkKbps: 750 }, 16_000);
    expect(st.stage).toBe('shed-1');
    expect(pausedFeedsForStage(st.stage)).toEqual({ intraoral: false, webcam: true, 'senior-cam': false, mobile: false });

    // Stage 2 -> 3 (shed-2: pauses webcam + senior-cam)
    st = advanceTicks(st, DEGRADE_TICKS, { lossPercent: 7.5, qualityLimitationReason: 'bandwidth', availableUplinkKbps: 580 }, 22_000);
    expect(st.stage).toBe('shed-2');
    expect(pausedFeedsForStage(st.stage)).toEqual({ intraoral: false, webcam: true, 'senior-cam': true, mobile: false });

    // Stage 3 -> 4 (survival: pauses webcam + senior-cam + mobile, keeps intraoral + audio active)
    st = advanceTicks(st, DEGRADE_TICKS, { lossPercent: 9, qualityLimitationReason: 'bandwidth', availableUplinkKbps: 380 }, 28_000);
    expect(st.stage).toBe('survival');
    expect(pausedFeedsForStage(st.stage, { coreFeed: 'intraoral' })).toEqual({
      intraoral: false,
      webcam: true,
      'senior-cam': true,
      mobile: true,
    });
    expect(composeProfile('intraoral', 'survival', 0, { coreFeed: 'intraoral' })).toEqual({
      active: true,
      maxBitrate: 420_000,
      maxFramerate: 6,
      scaleResolutionDownBy: 1,
    });
  });

  it('4. Dynamic Core promotion: when intraoral is unplugged, mobile becomes Protected Core and never pauses', () => {
    const core = resolveCoreFeed({ hasIntraoral: false, hasMobile: true });
    expect(core).toBe('mobile');
    expect(priorityForFeed('mobile', core)).toBe('high');
    expect(pausedFeedsForStage('survival', { coreFeed: core })).toEqual({
      intraoral: false,
      webcam: true,
      'senior-cam': true,
      mobile: false,
    });
    expect(composeProfile('mobile', 'survival', 0, { coreFeed: core })).toMatchObject({
      active: true,
      scaleResolutionDownBy: 1,
    });
  });

  it('5. Anti-deadlock recovery + exponential backoff (12s -> 24s -> 45s) & Stage 1 -> 0 Fiber recovery without 2000 kbps', () => {
    let st: NetworkStageState = {
      ...INITIAL_STAGE_STATE,
      stage: 'survival',
      warmupTicks: WARMUP_TICKS + 1,
      baselineRttMs: 25,
    };

    // Clean Core for 12s recovers survival -> shed-2 even with availableUplinkKbps = 550 (< 1800)
    st = advanceTicks(st, 7, { rttMs: 28, lossPercent: 0.5, availableUplinkKbps: 550, qualityLimitationReason: 'none' }, 0, 2000);
    expect(st.stage).toBe('shed-2');

    // Immediate regression within 8s steps back to survival and bumps backoffIdx to 1 (24s)
    st = advanceTicks(st, DEGRADE_TICKS, { rttMs: 30, lossPercent: 7, availableUplinkKbps: 400, qualityLimitationReason: 'bandwidth' }, 14_000, 2000);
    expect(st.stage).toBe('survival');
    expect(st.backoffIdx).toBe(1);
    expect(PROBE_COOLDOWN_STEPS_MS[st.backoffIdx]).toBe(24_000);

    // At 12s clean it should NOT recover yet because backoff is 24s
    st = advanceTicks(st, 7, { rttMs: 28, lossPercent: 0.2, availableUplinkKbps: 600, qualityLimitationReason: 'none' }, 20_000, 2000);
    expect(st.stage).toBe('survival');
    // After 24s total clean it recovers to shed-2
    st = advanceTicks(st, 6, { rttMs: 28, lossPercent: 0.2, availableUplinkKbps: 600, qualityLimitationReason: 'none' }, 34_000, 2000);
    expect(st.stage).toBe('shed-2');

    // Stage 1 -> 0 Fiber recovery after 15s clean WITHOUT needing avail >= 2000
    let stBal: NetworkStageState = {
      ...INITIAL_STAGE_STATE,
      stage: 'balanced',
      warmupTicks: WARMUP_TICKS + 1,
      baselineRttMs: 20,
    };
    stBal = advanceTicks(stBal, 9, { rttMs: 20, lossPercent: 0, availableUplinkKbps: 700, qualityLimitationReason: 'none' }, 0, 2000);
    expect(stBal.stage).toBe('optimal');
    expect(BALANCED_PROBE_COOLDOWN_STEPS_MS[0]).toBe(15_000);
  });

  it('6. CPU pressure isolation: high CPU steps cpuStep 0->1->2 without setting active=false or bandwidth pause', () => {
    let cpu = INITIAL_CPU_STATE;
    for (let i = 0; i < 6; i++) cpu = nextCpuState(cpu, 'cpu', i * 2000);
    expect(cpu.step).toBe(2);
    expect(composeProfile('webcam', 'optimal', cpu.step).active).toBe(true);
    expect(composeProfile('intraoral', 'optimal', cpu.step)).toMatchObject({
      active: true,
      maxFramerate: 12,
      scaleResolutionDownBy: 1,
    });
    expect(pausedFeedsForStage('optimal')).toEqual({
      intraoral: false,
      webcam: false,
      'senior-cam': false,
      mobile: false,
    });
  });

  it('7. Single-camera clinic guard & ICE handover baseline reset', async () => {
    // Single-camera clinic (no intraoral, no mobile): webcam stays live in shed-1 & shed-2
    expect(pausedFeedsForStage('shed-1', { hasDedicatedExamCam: false }).webcam).toBe(false);
    expect(pausedFeedsForStage('shed-2', { hasDedicatedExamCam: false }).webcam).toBe(false);
    expect(pausedFeedsForStage('survival', { hasDedicatedExamCam: false }).webcam).toBe(true);

    // ICE path handover (18ms Fiber -> 145ms 4G) resets baselineRttMs without false shedding
    let st = advanceTicks(INITIAL_STAGE_STATE, WARMUP_TICKS, { rttMs: 18, selectedCandidatePairId: 'pair-wifi' }, 0);
    st = computeNetworkStage(st, makeSample({ rttMs: 145, selectedCandidatePairId: 'pair-4g', timestamp: 12_000 }), 12_000);
    expect(st.stage).toBe('optimal');
    expect(st.settleTicks).toBeGreaterThan(0);

    // priority + networkPriority applied cleanly with fallback
    const applied: any[] = [];
    const sender = {
      track: { kind: 'video' },
      getParameters: () => ({ encodings: [{}] }),
      setParameters: async (p: any) => {
        applied.push(p);
      },
    } as unknown as RTCRtpSender;
    await applyTierToSender(sender, 'intraoral', 'optimal', { coreFeed: 'intraoral' });
    expect(applied[0].encodings[0].priority).toBe('high');
    expect(applied[0].encodings[0].networkPriority).toBe('high');
  });
});
