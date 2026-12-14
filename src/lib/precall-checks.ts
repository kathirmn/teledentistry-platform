/**
 * Pre-call diagnostics primitives (browser only). Every function is independent so
 * a missing microphone never blocks the camera preview.
 */
import { io } from 'socket.io-client';
import { classifyMediaError, type MediaErrorInfo } from './media-errors';
import { pingHealth } from './lobby-api';

export type CheckStatus = 'idle' | 'running' | 'pass' | 'warn' | 'fail';

export interface CheckResult {
  status: CheckStatus;
  detail?: string;
  /** Fix hint shown when status is warn/fail. */
  hint?: string;
  error?: MediaErrorInfo;
}

export async function startCameraPreview(deviceId?: string): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    video: deviceId ? { deviceId: { exact: deviceId }, width: { ideal: 640 }, height: { ideal: 360 } } : { width: { ideal: 640 }, height: { ideal: 360 } },
    audio: false,
  });
}

export async function startMicStream(deviceId?: string): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    video: false,
    audio: deviceId ? { deviceId: { exact: deviceId } } : true,
  });
}

/** Starts a VU meter; returns stop(). onLevel receives 0..100. */
export function startVuMeter(stream: MediaStream, onLevel: (pct: number) => void): () => void {
  const Ctx: typeof AudioContext | undefined = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return () => {};
  const ctx = new Ctx();
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  let raf = 0;
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sum += v * v; }
    const rms = Math.sqrt(sum / data.length);
    onLevel(Math.min(100, Math.round(rms * 300)));
    raf = requestAnimationFrame(tick);
  };
  void ctx.resume().catch(() => {});
  tick();
  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
    try { source.disconnect(); } catch { /* ignore */ }
    ctx.close().catch(() => {});
  };
}

export function supportsSinkId(): boolean {
  return typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
}

export async function listOutputDevices(): Promise<MediaDeviceInfo[]> {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'audiooutput');
  } catch { return []; }
}

/**
 * Plays a short two-note chime. When sinkId is set and supported, routes via an <audio> element
 * fed by a MediaStreamDestination so the selected speaker is honoured.
 */
export async function playTestChime(sinkId?: string): Promise<void> {
  const Ctx: typeof AudioContext | undefined = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) throw new Error('Web Audio is not supported in this browser.');
  const ctx = new Ctx();
  await ctx.resume().catch(() => {});
  const gain = ctx.createGain();
  gain.gain.value = 0.0001;
  let audioEl: HTMLAudioElement | null = null;
  if (sinkId && supportsSinkId()) {
    const dest = ctx.createMediaStreamDestination();
    gain.connect(dest);
    audioEl = new Audio();
    audioEl.srcObject = dest.stream;
    await (audioEl as HTMLAudioElement & { setSinkId: (id: string) => Promise<void> }).setSinkId(sinkId);
    await audioEl.play();
  } else {
    gain.connect(ctx.destination);
  }
  const now = ctx.currentTime;
  [[659.25, 0], [880, 0.28]].forEach(([freq, offset]) => {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    osc.connect(gain);
    gain.gain.setValueAtTime(0.0001, now + offset);
    gain.gain.exponentialRampToValueAtTime(0.25, now + offset + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.5);
    osc.start(now + offset);
    osc.stop(now + offset + 0.55);
  });
  await new Promise((r) => setTimeout(r, 1000));
  audioEl?.pause();
  await ctx.close().catch(() => {});
}

export async function checkSignaling(timeoutMs = 4000): Promise<CheckResult> {
  // Prefer a real socket handshake; fall back to HTTP health latency.
  const t0 = performance.now();
  const socketResult = await new Promise<CheckResult | null>((resolve) => {
    const s = io({ transports: ['websocket', 'polling'], reconnection: false, timeout: timeoutMs });
    const done = (r: CheckResult | null) => { s.removeAllListeners(); s.disconnect(); resolve(r); };
    const timer = setTimeout(() => done(null), timeoutMs);
    s.on('connect', () => {
      clearTimeout(timer);
      const ms = Math.round(performance.now() - t0);
      done({ status: ms > 1500 ? 'warn' : 'pass', detail: `Connected in ${ms} ms`, hint: ms > 1500 ? 'Slow connection to the signaling server; video may start slowly.' : undefined });
    });
    s.on('connect_error', () => { clearTimeout(timer); done(null); });
  });
  if (socketResult) return socketResult;
  const h = await pingHealth();
  if (h.ok) {
    return { status: 'warn', detail: `HTTP ok (${h.latencyMs} ms) but WebSocket failed`, hint: 'A firewall or proxy may be blocking WebSockets. Ask IT to allow wss:// to this site.' };
  }
  return { status: 'fail', detail: 'Server unreachable', hint: 'Check internet access. If it persists the service may be down.' };
}

export interface IceProbeResult { host: number; srflx: number; relay: number; durationMs: number; error?: string }

/** Gathers ICE candidates and counts types. Resolves when gathering completes or timeout hits. */
export async function probeIce(iceServers: RTCIceServer[], timeoutMs = 6000): Promise<IceProbeResult> {
  const t0 = performance.now();
  const counts = { host: 0, srflx: 0, relay: 0 };
  const wantsRelay = iceServers.some((s) => {
    const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
    return urls.some((u) => /^turns?:/i.test(u));
  });
  let pc: RTCPeerConnection | null = null;
  try {
    pc = new RTCPeerConnection({ iceServers });
    pc.createDataChannel('probe');
    await new Promise<void>((resolve, reject) => {
      const p = pc as RTCPeerConnection;
      const timer = setTimeout(resolve, timeoutMs);
      p.onicecandidate = (e) => {
        if (!e.candidate) { clearTimeout(timer); resolve(); return; }
        const t = e.candidate.type;
        if (t === 'host' || t === 'srflx' || t === 'relay') counts[t]++;
        if (!wantsRelay && t === 'srflx') {
          clearTimeout(timer);
          resolve();
        }
      };
      p.createOffer().then((o) => p.setLocalDescription(o)).catch((err) => { clearTimeout(timer); reject(err); });
    });
    return { ...counts, durationMs: Math.round(performance.now() - t0) };
  } catch (err) {
    return { ...counts, durationMs: Math.round(performance.now() - t0), error: err instanceof Error ? err.message : 'ICE probe failed' };
  } finally {
    try { pc?.close(); } catch { /* ignore */ }
  }
}

export const PUBLIC_STUN: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

export function judgeSrflx(r: IceProbeResult): CheckResult {
  if (r.error) return { status: 'fail', detail: r.error, hint: 'Your browser blocked WebRTC. Check browser privacy extensions.' };
  if (r.srflx > 0) return { status: 'pass', detail: `Public address found (${r.durationMs} ms)` };
  if (r.host > 0) return { status: 'warn', detail: 'Only local addresses found', hint: 'STUN (UDP) may be blocked by the clinic firewall; calls will depend on the TURN relay.' };
  return { status: 'fail', detail: 'No network candidates', hint: 'No usable network interface. Check Wi-Fi/Ethernet.' };
}

export function judgeRelay(r: IceProbeResult): CheckResult {
  if (r.error) return { status: 'fail', detail: r.error, hint: 'Could not start the relay check.' };
  if (r.relay > 0) return { status: 'pass', detail: `Relay (TURN) reachable, ${r.relay} candidate${r.relay > 1 ? 's' : ''}` };
  return { status: 'fail', detail: 'No relay candidate', hint: 'Ask clinic IT to allow outbound UDP 3478 and TCP/TLS 443/5349 to the TURN service.' };
}

export function describeMediaError(err: unknown, device: 'camera' | 'microphone'): CheckResult {
  const info = classifyMediaError(err, device);
  return { status: info.kind === 'not-found' && device === 'microphone' ? 'warn' : 'fail', detail: info.title, hint: info.hint, error: info };
}
