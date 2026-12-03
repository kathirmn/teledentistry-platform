import { test, expect, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { newPeer, createConsultation, enterRoomAsJunior, joinAsSenior, expectPlayingVideo, assertNoPageErrors } from './helpers';

/**
 * Two media setups, because Chrome's fake-camera flags cannot do both at once:
 * - "two cameras": --use-fake-device-for-media-stream=device-count=3 gives a webcam AND a USB-intraoral stand-in
 *   (flat test pattern, cheap to encode). Proves both feeds are sent, received and prioritised.
 * - "detailed clip": a 1080p30 high-detail moving clip with sensor-like noise (needs ffmpeg) on a single camera.
 *   Proves the encoder really uses a fast link (the old engine sat at a weak-tier cap).
 */
const CLIP = path.join(os.tmpdir(), 'td-e2e-detail-1080p.mjpeg');
function makeClip(): boolean {
  try {
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30,noise=alls=12:allf=t+u', '-t', '4', '-q:v', '4', CLIP], { stdio: 'ignore', timeout: 60_000 });
    return true;
  } catch {
    return false;
  }
}
const BASE_ARGS = ['--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'];

/** Records every RTCPeerConnection the app creates so the test can read real sender params and getStats(). */
const RECORD_PCS = () => {
  const Native = window.RTCPeerConnection;
  const list: RTCPeerConnection[] = [];
  (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs = list;
  window.RTCPeerConnection = function (this: unknown, ...args: ConstructorParameters<typeof RTCPeerConnection>) {
    const pc = new Native(...args);
    list.push(pc);
    return pc;
  } as unknown as typeof RTCPeerConnection;
  window.RTCPeerConnection.prototype = Native.prototype;
};

interface SenderInfo { kind: string; active: boolean[]; priority: string[]; maxBitrate: number[]; degradation?: string; track?: string; dir?: string }
interface Snapshot {
  senders: SenderInfo[];
  outbound: Array<{ kind: string; kbps: number; w?: number; h?: number; fps?: number; limit?: string; codec?: string; impl?: string; frames?: number; mid?: string; source?: string; active?: boolean; rid?: string }>;
  inboundVideo: Array<{ kbps: number; w?: number; h?: number; fps?: number }>;
  inboundAudio: number;
  localSdpOpus?: string;
}

/** Bitrates from two getStats() calls 2 s apart. */
async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(async () => {
    const pcs = ((window as unknown as { __pcs: RTCPeerConnection[] }).__pcs || []).filter((p) => p.connectionState === 'connected');
    const read = async () => {
      const m = new Map<string, any>();
      for (const pc of pcs) (await pc.getStats()).forEach((s: any) => m.set(s.id, s));
      return m;
    };
    const a = await read();
    await new Promise((r) => setTimeout(r, 2000));
    const b = await read();
    const rate = (id: string, field: string) => {
      const x = a.get(id), y = b.get(id);
      if (!x || !y) return 0;
      return Math.round(((y[field] - x[field]) * 8) / ((y.timestamp - x.timestamp) / 1000) / 1000);
    };
    const out: Snapshot = { senders: [], outbound: [], inboundVideo: [], inboundAudio: 0 };
    for (const pc of pcs) {
      for (const s of pc.getSenders()) {
        if (!s.track) continue;
        const p = s.getParameters() as RTCRtpSendParameters & { degradationPreference?: string };
        out.senders.push({
          kind: s.track.kind,
          active: p.encodings.map((e) => e.active !== false),
          priority: p.encodings.map((e) => String((e as { priority?: string }).priority ?? 'default')),
          maxBitrate: p.encodings.map((e) => e.maxBitrate ?? 0),
          degradation: p.degradationPreference,
          track: `${s.track.readyState}${s.track.muted ? '/muted' : ''} ${(s.track.getSettings().width ?? '?')}x${s.track.getSettings().height ?? '?'} ${s.track.label}`,
          dir: (() => { const tc = pc.getTransceivers().find((t) => t.sender === s); return tc ? `mid=${tc.mid} ${tc.direction}/${tc.currentDirection}` : 'no-tc'; })(),
        });
      }
      const opus = pc.localDescription?.sdp.split(/\r?\n/).find((l) => /maxaveragebitrate/.test(l));
      if (opus) out.localSdpOpus = opus;
    }
    b.forEach((s) => {
      const kind = s.kind ?? s.mediaType;
      if (s.type === 'outbound-rtp') {
        const c = s.codecId ? b.get(s.codecId) : null;
        const src = s.mediaSourceId ? b.get(s.mediaSourceId) : null;
        out.outbound.push({ kind, kbps: rate(s.id, 'bytesSent'), w: s.frameWidth, h: s.frameHeight, fps: s.framesPerSecond, limit: s.qualityLimitationReason, codec: c ? `${c.mimeType} ${c.sdpFmtpLine ?? ''}` : undefined, impl: s.encoderImplementation, frames: s.framesEncoded, mid: s.mid, source: src ? `${src.width}x${src.height} frames=${src.frames} fps=${src.framesPerSecond}` : 'none', active: s.active, rid: s.rid } as Snapshot['outbound'][number]);
      }
      if (s.type === 'inbound-rtp' && kind === 'video' && (s.framesDecoded ?? 0) > 0) out.inboundVideo.push({ kbps: rate(s.id, 'bytesReceived'), w: s.frameWidth, h: s.frameHeight, fps: s.framesPerSecond });
      if (s.type === 'inbound-rtp' && kind === 'audio' && (s.packetsReceived ?? 0) > 0) out.inboundAudio++;
    });
    return out;
  });
}

// Regression for the tier lock-in: on a healthy (local) link the engine must stay optimal for a full minute, keep every
// feed flowing, give audio + intraoral top priority, and actually use bandwidth instead of starving at a weak-tier cap.
async function runEngineCheck(browser: Browser, opts: { expectCams: number; minJuniorVideoKbps: number }) {
  const junior = await newPeer(browser);
  const senior = await newPeer(browser);
  await junior.ctx.addInitScript(RECORD_PCS);
  await senior.ctx.addInitScript(RECORD_PCS);

  const { inviteUrl } = await createConsultation(junior.page);
  // Assign the face webcam and the USB intraoral camera, as a returning clinic PC would have it. Chrome's fake camera
  // #1 ("fake_device_1") never delivers frames to WebRTC (it plays in <video> but its media-source stays at 0 frames),
  // so with three fake cameras we use #0 as the face and #2 as the intraoral.
  const cams = await junior.page.evaluate(async () => {
    const s = await navigator.mediaDevices.getUserMedia({ video: true });
    s.getTracks().forEach((t) => t.stop());
    const ids = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').map((d) => d.deviceId);
    if (ids.length >= 3) {
      localStorage.setItem('td:pref:selectedWebcamId', JSON.stringify(ids[0]));
      localStorage.setItem('td:pref:selectedIntraoralId', JSON.stringify(ids[2]));
    }
    return ids.length >= 3 ? 2 : ids.length;
  });
  expect(cams).toBe(opts.expectCams);
  await enterRoomAsJunior(junior.page);
  await joinAsSenior(senior.page, inviteUrl);
  await expectPlayingVideo(senior.page);
  await expectPlayingVideo(junior.page);

  const timeline: string[] = [];
  let last: { j: Snapshot; s: Snapshot } | null = null;
  for (let i = 0; i < 6; i++) {
    await junior.page.waitForTimeout(8000);
    const [j, s] = await Promise.all([snapshot(junior.page), snapshot(senior.page)]);
    last = { j, s };
    const sent = j.outbound.filter((o) => o.kind === 'video').map((o) => `${o.w}x${o.h}@${o.fps ?? 0}fps ${o.kbps}kbps[${o.limit}]`).join(', ');
    const recv = s.inboundVideo.map((v) => `${v.w}x${v.h}@${v.fps ?? 0}fps ${v.kbps}kbps`).join(', ');
    const back = j.inboundVideo.map((v) => `${v.w}x${v.h}@${v.fps ?? 0}fps ${v.kbps}kbps`).join(', ');
    timeline.push(`t+${(i + 1) * 10}s junior sends: ${sent} | senior receives ${s.inboundVideo.length} video + ${s.inboundAudio} audio: ${recv} | junior receives: ${back}`);
    // The encoders must never be switched off, at any point of the minute.
    expect(j.senders.every((x) => x.active.every(Boolean)), 'a junior sender was paused').toBe(true);
    expect(s.senders.every((x) => x.active.every(Boolean)), 'a senior sender was paused').toBe(true);
  }
  console.log(['', ...timeline].join('\n  '));
  console.log('  junior senders:', JSON.stringify(last!.j.senders.map((x) => ({ k: x.kind, t: x.track, d: x.dir, p: x.priority, deg: x.degradation }))));
  const { j, s } = last!;

  // Every video the junior sends (both cameras when there are two) arrives and decodes at the specialist, plus audio.
  const juniorVideo = j.senders.filter((x) => x.kind === 'video');
  expect(juniorVideo.length).toBe(opts.expectCams);
  expect(s.inboundVideo.length).toBeGreaterThanOrEqual(juniorVideo.length);
  expect(s.inboundAudio).toBeGreaterThanOrEqual(1);
  expect(j.inboundVideo.length).toBeGreaterThanOrEqual(1); // the specialist's camera comes back too
  const totalVideoKbps = j.outbound.filter((o) => o.kind === 'video').reduce((a, o) => a + o.kbps, 0);
  expect(totalVideoKbps).toBeGreaterThanOrEqual(opts.minJuniorVideoKbps);

  // Priorities and the crisp-first policy are on the wire.
  const audio = j.senders.filter((x) => x.kind === 'audio');
  expect(audio.length).toBeGreaterThanOrEqual(1);
  expect(audio.every((x) => x.priority.every((p) => p === 'high') && x.maxBitrate.every((b) => b === 48_000))).toBe(true);
  if (opts.expectCams >= 2) {
    // intraoral: high priority + maintain-resolution (1.6M); face: very-low priority (450k)
    expect(juniorVideo.some((x) => x.priority.every((p) => p === 'high') && x.degradation === 'maintain-resolution' && x.maxBitrate.every((b) => b >= 1_500_000))).toBe(true);
    expect(juniorVideo.some((x) => x.priority.every((p) => p === 'very-low') && x.maxBitrate.every((b) => b >= 450_000))).toBe(true);
  } else {
    expect(juniorVideo.every((x) => x.maxBitrate.every((b) => b >= 450_000))).toBe(true);
  }
  expect(j.localSdpOpus).toMatch(/maxaveragebitrate=48000/);
  expect(j.localSdpOpus).toMatch(/usedtx=1/);

  // The stage UI agrees: Optimal, not a degraded stage.
  await junior.page.getByRole('button', { name: /network quality and low-bandwidth controls/i }).click();
  await expect(junior.page.getByText(/^Optimal$/).first()).toBeVisible();

  assertNoPageErrors(junior, senior);
  await Promise.all([junior.ctx.close(), senior.ctx.close()]);
}

/** Each scenario needs its own Chrome fake-media flags, so it launches its own browser (with the suite's baseURL). */
async function launchWith(playwright: { chromium: { launch(o: object): Promise<Browser> } }, args: string[]): Promise<Browser> {
  const b = await playwright.chromium.launch({ args: [...args, ...BASE_ARGS] });
  const baseURL = test.info().project.use.baseURL;
  const orig = b.newContext.bind(b);
  b.newContext = ((o?: object) => orig({ baseURL, ...(o ?? {}) })) as Browser['newContext'];
  return b;
}

test('@slow two cameras: both feeds flow for a minute with audio and intraoral prioritised', async ({ playwright }) => {
  test.setTimeout(180_000);
  const browser = await launchWith(playwright, ['--use-fake-device-for-media-stream=device-count=3']);
  try {
    await runEngineCheck(browser, { expectCams: 2, minJuniorVideoKbps: 100 });
  } finally {
    await browser.close();
  }
});

test('@slow detailed 1080p content: the encoder uses the link instead of sitting at a weak-tier cap', async ({ playwright }) => {
  test.skip(!makeClip(), 'ffmpeg not available');
  test.setTimeout(180_000);
  const browser = await launchWith(playwright, ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${CLIP}`]);
  try {
    // Stage 0 webcam is capped at 450 kbps to prevent hotspot bufferbloat (old engine locked <= 180 kbps).
    await runEngineCheck(browser, { expectCams: 1, minJuniorVideoKbps: 350 });
  } finally {
    await browser.close();
  }
});
