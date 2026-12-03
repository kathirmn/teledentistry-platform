import { describe, expect, it } from 'vitest';
import { parseCodecPreference, sortCodecsByPreference, videoCodecPriority, mungeSdpForCodecsAndAudio } from '@/lib/webrtc/sdp';
import {
  CPU_RECOVERY_MS,
  INITIAL_CPU_STATE,
  audioMaxBitrateForTier,
  codecSupportsScalability,
  composeProfile,
  negotiatedVideoMime,
  nextCpuState,
  type CpuState,
} from '@/lib/webrtc/sender-params';
import { tuneVideoReceiver } from '@/lib/webrtc/rtc-config';

describe('codec preference', () => {
  it('defaults to h264 > vp9 > av1 > vp8', () => {
    expect(parseCodecPreference(undefined)).toEqual(['h264', 'vp9', 'av1', 'vp8']);
    expect(parseCodecPreference('')).toEqual(['h264', 'vp9', 'av1', 'vp8']);
  });
  it('parses an env string, dedupes, drops unknowns and appends the rest', () => {
    expect(parseCodecPreference('av1, H264 ,vp9,vp8')).toEqual(['av1', 'h264', 'vp9', 'vp8']);
    expect(parseCodecPreference('vp8,vp8,bogus')).toEqual(['vp8', 'h264', 'vp9', 'av1']);
    expect(parseCodecPreference('avc1;av01')).toEqual(['h264', 'av1', 'vp9', 'vp8']);
  });
  it('ranks codecs by the given order and keeps rtx/red last', () => {
    const order = parseCodecPreference('av1,h264,vp9,vp8');
    expect(videoCodecPriority('video/AV1', order)).toBeLessThan(videoCodecPriority('video/H264', order));
    expect(videoCodecPriority('video/rtx', order)).toBe(10);
    const caps = ['video/VP8', 'video/rtx', 'video/AV1', 'video/H264', 'video/VP9'].map((mimeType) => ({ mimeType }));
    expect(sortCodecsByPreference(caps).map((c) => c.mimeType)).toEqual(['video/H264', 'video/VP9', 'video/AV1', 'video/VP8', 'video/rtx']);
  });
  it('reorders the m=video line, sets opus 64 kbps with FEC, DTX off, and a video start bitrate', () => {
    const sdp = [
      'v=0',
      'm=audio 9 UDP/TLS/RTP/SAVPF 111',
      'a=rtpmap:111 opus/48000/2',
      'm=video 9 UDP/TLS/RTP/SAVPF 96 97 98 99',
      'a=rtpmap:96 VP8/90000',
      'a=rtpmap:97 AV1/90000',
      'a=rtpmap:98 H264/90000',
      'a=rtpmap:99 VP9/90000',
      '',
    ].join('\r\n');
    const out = mungeSdpForCodecsAndAudio(sdp);
    expect(out).toContain('m=video 9 UDP/TLS/RTP/SAVPF 98 99 97 96');
    expect(out).toContain('maxaveragebitrate=64000');
    expect(out).toContain('useinbandfec=1');
    expect(out).toContain('usedtx=0');
    for (const pt of ['96', '97', '98', '99']) expect(out).toContain(`a=fmtp:${pt} x-google-start-bitrate=1500`);
    expect(mungeSdpForCodecsAndAudio(out)).toBe(out); // idempotent
  });
});

describe('cpu-adaptive profile composition', () => {
  it('leaves the bandwidth profile untouched at step 0', () => {
    expect(composeProfile('webcam', 'optimal', 0)).toEqual({ active: true, maxBitrate: 1_500_000, maxFramerate: 30, scaleResolutionDownBy: 1 });
  });
  it('step 1 reduces faces (15 fps, 2x scale) and only the frame rate of the phone camera', () => {
    expect(composeProfile('webcam', 'optimal', 1)).toMatchObject({ maxFramerate: 15, scaleResolutionDownBy: 2, maxBitrate: 1_500_000 });
    expect(composeProfile('mobile', 'optimal', 1)).toMatchObject({ maxFramerate: 15, scaleResolutionDownBy: 1 });
    expect(composeProfile('intraoral', 'optimal', 1)).toEqual(composeProfile('intraoral', 'optimal', 0));
  });
  it('step 2 additionally lowers intraoral framerate but never its resolution', () => {
    const p = composeProfile('intraoral', 'optimal', 2);
    expect(p.maxFramerate).toBe(15);
    expect(p.scaleResolutionDownBy).toBe(1);
  });
  it('takes the minimum of tier and cpu step (never raises a limit)', () => {
    expect(composeProfile('intraoral', 'critical', 2).maxFramerate).toBe(8);
    expect(composeProfile('webcam', 'moderate', 1)).toMatchObject({ maxFramerate: 15, scaleResolutionDownBy: 2 });
    expect(composeProfile('senior-cam', 'critical', 1).scaleResolutionDownBy).toBe(4); // never raises 4 -> 2
  });
  it('never pauses a feed, at any tier or cpu step', () => {
    for (const feed of ['intraoral', 'webcam', 'senior-cam', 'mobile'] as const)
      for (const tier of ['optimal', 'moderate', 'critical'] as const)
        for (const step of [0, 1, 2] as const) expect(composeProfile(feed, tier, step).active).toBe(true);
  });
});

describe('cpu state machine', () => {
  const feed = (s: CpuState, reasons: Array<'cpu' | 'none' | 'other'>, t0 = 0, dt = 2000) =>
    reasons.reduce((st, r, i) => nextCpuState(st, r, t0 + i * dt), s);

  it('needs 3 consecutive cpu samples to step down', () => {
    expect(feed(INITIAL_CPU_STATE, ['cpu', 'cpu']).step).toBe(0);
    expect(feed(INITIAL_CPU_STATE, ['cpu', 'cpu', 'cpu']).step).toBe(1);
  });
  it('a non-cpu sample resets the streak', () => {
    expect(feed(INITIAL_CPU_STATE, ['cpu', 'cpu', 'other', 'cpu', 'cpu']).step).toBe(0);
  });
  it('goes down to step 2 and stops there', () => {
    expect(feed(INITIAL_CPU_STATE, Array(9).fill('cpu')).step).toBe(2);
  });
  it('recovers one step after 10 s of none, then another after 10 more', () => {
    let st = feed(INITIAL_CPU_STATE, Array(6).fill('cpu'));
    expect(st.step).toBe(2);
    const t = 100_000;
    st = nextCpuState(st, 'none', t);
    expect(st.step).toBe(2);
    st = nextCpuState(st, 'none', t + CPU_RECOVERY_MS - 1);
    expect(st.step).toBe(2);
    st = nextCpuState(st, 'none', t + CPU_RECOVERY_MS);
    expect(st.step).toBe(1);
    st = nextCpuState(st, 'none', t + CPU_RECOVERY_MS + 5000);
    expect(st.step).toBe(1);
    st = nextCpuState(st, 'none', t + 2 * CPU_RECOVERY_MS);
    expect(st.step).toBe(0);
  });
  it('an interrupting bandwidth/other sample restarts the recovery timer', () => {
    let st = feed(INITIAL_CPU_STATE, Array(3).fill('cpu'));
    st = nextCpuState(st, 'none', 50_000);
    st = nextCpuState(st, 'other', 56_000);
    st = nextCpuState(st, 'none', 60_000);
    expect(nextCpuState(st, 'none', 65_000).step).toBe(1);
    expect(nextCpuState(st, 'none', 70_000).step).toBe(0);
  });
});

describe('scalability + audio helpers', () => {
  const caps = [
    { mimeType: 'video/VP8', scalabilityModes: ['L1T1', 'L1T2', 'L1T3'] },
    { mimeType: 'video/H264', scalabilityModes: ['L1T1'] },
    { mimeType: 'video/rtx' },
  ];
  it('detects L1T3 support per codec, case-insensitively', () => {
    expect(codecSupportsScalability(caps, 'video/vp8')).toBe(true);
    expect(codecSupportsScalability(caps, 'video/H264')).toBe(false);
    expect(codecSupportsScalability(undefined, 'video/VP8')).toBe(false);
    expect(codecSupportsScalability(caps, undefined)).toBe(false);
  });
  it('skips rtx/red when picking the negotiated codec', () => {
    expect(negotiatedVideoMime([{ mimeType: 'video/rtx' }, { mimeType: 'video/VP9' }])).toBe('video/VP9');
    expect(negotiatedVideoMime([])).toBeUndefined();
  });
  it('audio bitrate: 64 kbps normally, 32 kbps in the critical tier', () => {
    expect(audioMaxBitrateForTier('optimal')).toBe(64_000);
    expect(audioMaxBitrateForTier('moderate')).toBe(64_000);
    expect(audioMaxBitrateForTier('critical')).toBe(32_000);
  });
});

describe('receiver tuning', () => {
  it('sets jitterBufferTarget on video receivers only', () => {
    const video = { track: { kind: 'video' }, jitterBufferTarget: null } as unknown as RTCRtpReceiver;
    const audio = { track: { kind: 'audio' }, jitterBufferTarget: null } as unknown as RTCRtpReceiver;
    expect(tuneVideoReceiver(video)).toBe(true);
    expect((video as unknown as { jitterBufferTarget: number }).jitterBufferTarget).toBe(120);
    expect(tuneVideoReceiver(audio)).toBe(false);
    expect((audio as unknown as { jitterBufferTarget: number | null }).jitterBufferTarget).toBeNull();
  });
  it('falls back to playoutDelayHint (seconds) and tolerates unsupported receivers', () => {
    const legacy = { track: { kind: 'video' }, playoutDelayHint: null } as unknown as RTCRtpReceiver;
    expect(tuneVideoReceiver(legacy)).toBe(true);
    expect((legacy as unknown as { playoutDelayHint: number }).playoutDelayHint).toBeCloseTo(0.12);
    expect(tuneVideoReceiver({ track: { kind: 'video' } } as unknown as RTCRtpReceiver)).toBe(false);
    expect(tuneVideoReceiver(null)).toBe(false);
  });
});
