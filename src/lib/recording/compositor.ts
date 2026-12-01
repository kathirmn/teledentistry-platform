import type { RecordingMode } from './types';

export interface CompositorOptions {
  width: number;
  height: number;
  fps: number;
  mode: Exclude<RecordingMode, 'raw'>;
  roomId: string;
  watermark: boolean;
  burnIn: boolean;
  getFocusedStream: () => MediaStream | null;
  getIntraoralStream: () => MediaStream | null;
  getSecondaryStream: () => MediaStream | null;
  getOverlayCanvas?: () => HTMLCanvasElement | null;
}

/** Tick source that is not throttled when the tab is hidden (dedicated Worker), falling back to setInterval. */
function createClock(intervalMs: number, onTick: () => void): () => void {
  try {
    if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const src = `let t=null;onmessage=e=>{if(e.data==='start'){t=setInterval(()=>postMessage(0),${Math.round(intervalMs)})}else{clearInterval(t);close()}}`;
      const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      const worker = new Worker(url);
      URL.revokeObjectURL(url);
      worker.onmessage = onTick;
      worker.onerror = () => { /* worker blocked by CSP etc.: handled by fallback below */ };
      worker.postMessage('start');
      return () => { try { worker.postMessage('stop'); worker.terminate(); } catch { /* ignore */ } };
    }
  } catch {
    /* fall through */
  }
  const id = setInterval(onTick, intervalMs);
  return () => clearInterval(id);
}

export class Compositor {
  readonly canvas: HTMLCanvasElement;
  readonly stream: MediaStream;
  private ctx: CanvasRenderingContext2D;
  private videos = new Map<string, HTMLVideoElement>();
  private stopClock: (() => void) | null = null;
  private paused = false;
  private stopped = false;

  constructor(private opts: CompositorOptions) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = opts.width;
    this.canvas.height = opts.height;
    const ctx = this.canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.ctx = ctx;
    this.stream = this.canvas.captureStream(opts.fps);
  }

  start(): void {
    this.drawFrame();
    this.stopClock = createClock(1000 / this.opts.fps, () => this.drawFrame());
  }

  setPaused(p: boolean): void { this.paused = p; }

  stop(): void {
    this.stopped = true;
    this.stopClock?.();
    this.stopClock = null;
    this.stream.getTracks().forEach((t) => t.stop());
    for (const v of this.videos.values()) {
      v.pause();
      v.srcObject = null;
    }
    this.videos.clear();
  }

  private videoFor(stream: MediaStream | null): HTMLVideoElement | null {
    if (!stream) return null;
    const hasLive = stream.getVideoTracks().some((t) => t.readyState === 'live');
    if (!hasLive) return null;
    let v = this.videos.get(stream.id);
    if (!v) {
      v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.autoplay = true;
      v.srcObject = stream;
      void v.play().catch(() => undefined);
      this.videos.set(stream.id, v);
    } else if (v.srcObject !== stream) {
      v.srcObject = stream;
    }
    if (v.paused) void v.play().catch(() => undefined);
    return v.readyState >= 2 && v.videoWidth > 0 ? v : null;
  }

  /** Draw `src` letterboxed (object-fit: contain) into the rect; returns the drawn rect. */
  private drawContain(src: HTMLVideoElement, x: number, y: number, w: number, h: number) {
    const sw = src.videoWidth;
    const sh = src.videoHeight;
    const scale = Math.min(w / sw, h / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    const dx = x + (w - dw) / 2;
    const dy = y + (h - dh) / 2;
    this.ctx.drawImage(src, dx, dy, dw, dh);
    return { x: dx, y: dy, w: dw, h: dh };
  }

  private drawUnavailable(x: number, y: number, w: number, h: number, small = false) {
    const c = this.ctx;
    c.fillStyle = '#000';
    c.fillRect(x, y, w, h);
    c.fillStyle = '#94a3b8';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = `${small ? 16 : Math.round(this.opts.height / 24)}px sans-serif`;
    c.fillText('Feed unavailable', x + w / 2, y + h / 2);
  }

  private drawFrame(): void {
    if (this.stopped || this.paused) return;
    const { width: W, height: H } = this.opts;
    const c = this.ctx;
    c.fillStyle = '#000';
    c.fillRect(0, 0, W, H);

    let mainRect: { x: number; y: number; w: number; h: number } = { x: 0, y: 0, w: W, h: H };
    try {
      if (this.opts.mode === 'pip') {
        const mv = this.videoFor(this.opts.getIntraoralStream());
        if (mv) mainRect = this.drawContain(mv, 0, 0, W, H);
        else this.drawUnavailable(0, 0, W, H);
        const pw = Math.round(W * 0.25);
        const ph = Math.round(pw * 9 / 16);
        const px = W - pw - 16;
        const py = H - ph - 16;
        const sv = this.videoFor(this.opts.getSecondaryStream());
        c.fillStyle = '#000';
        c.fillRect(px - 2, py - 2, pw + 4, ph + 4);
        if (sv) this.drawContain(sv, px, py, pw, ph);
        else this.drawUnavailable(px, py, pw, ph, true);
        c.strokeStyle = '#22d3ee';
        c.lineWidth = 2;
        c.strokeRect(px - 1, py - 1, pw + 2, ph + 2);
      } else {
        const v = this.videoFor(this.opts.getFocusedStream());
        if (v) mainRect = this.drawContain(v, 0, 0, W, H);
        else this.drawUnavailable(0, 0, W, H);
      }

      if (this.opts.burnIn && this.opts.getOverlayCanvas) {
        const oc = this.opts.getOverlayCanvas();
        if (oc && oc.width > 0 && oc.height > 0) c.drawImage(oc, mainRect.x, mainRect.y, mainRect.w, mainRect.h);
      }
    } catch (e) {
      // A transient draw error (e.g. video element reset) must never stop the recording.
      console.warn('[recorder] frame draw failed', e);
    }

    if (this.opts.watermark) this.drawWatermark();
  }

  private drawWatermark(): void {
    const c = this.ctx;
    const text = `${this.opts.roomId} | ${new Date().toISOString()}`;
    const size = Math.max(14, Math.round(this.opts.height / 54));
    c.font = `${size}px ui-monospace, monospace`;
    c.textAlign = 'left';
    c.textBaseline = 'bottom';
    const pad = 8;
    const tw = c.measureText(text).width;
    c.fillStyle = 'rgba(0,0,0,0.45)';
    c.fillRect(10, this.opts.height - size - pad * 2 - 6, tw + pad * 2, size + pad * 2);
    c.fillStyle = 'rgba(255,255,255,0.85)';
    c.fillText(text, 10 + pad, this.opts.height - 6 - pad);
  }
}
