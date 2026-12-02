/**
 * Reliable snapshot delivery over RTCDataChannel (report 5.1 #6).
 *
 * Wire protocol (JSON text frames):
 *   -> {t:'snap-start', id, total, bytes, alg, digest}
 *   -> {t:'snap-chunk', id, seq, data}            (seq = 0..total-1)
 *   -> {t:'snap-end',   id, total}
 *   <- {t:'snap-ack',   id, ok, reason?}          (one ACK per transfer, after checksum verification)
 */

export const SNAPSHOT_CHUNK_SIZE = 16 * 1024;
export const SNAPSHOT_DC_OPEN_WAIT_MS = 1500;
export const SNAPSHOT_MAX_DC_BYTES = 40 * 1024 * 1024;
const BUFFER_HIGH = 1024 * 1024;
const BUFFER_LOW = 256 * 1024;

export type ChecksumAlg = 'sha256' | 'crc32';

export type SnapshotWireMessage =
  | { t: 'snap-start'; id: string; total: number; bytes: number; alg: ChecksumAlg; digest: string }
  | { t: 'snap-chunk'; id: string; seq: number; data: string }
  | { t: 'snap-end'; id: string; total: number }
  | { t: 'snap-ack'; id: string; ok: boolean; reason?: string };

export function isSnapshotWireMessage(m: unknown): m is SnapshotWireMessage {
  return !!m && typeof m === 'object' && typeof (m as { t?: unknown }).t === 'string' && (m as { t: string }).t.startsWith('snap-');
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function chunkString(text: string, size = SNAPSHOT_CHUNK_SIZE): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out.length ? out : [''];
}

let crcTable: Uint32Array | null = null;
export function crc32(bytes: Uint8Array): string {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

/** SHA-256 hex via crypto.subtle; falls back to CRC32 on insecure origins (http LAN) where subtle is unavailable. */
export async function computeChecksum(text: string, preferred: ChecksumAlg = 'sha256'): Promise<{ alg: ChecksumAlg; digest: string }> {
  const bytes = new TextEncoder().encode(text);
  const subtle = typeof crypto !== 'undefined' ? crypto.subtle : undefined;
  if (preferred === 'sha256' && subtle) {
    const buf = await subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
    return { alg: 'sha256', digest: hex };
  }
  return { alg: 'crc32', digest: crc32(bytes) };
}

/** Returns true if verified (or if the declared alg cannot be computed locally and is therefore skipped). */
export async function verifyChecksum(text: string, alg: ChecksumAlg, digest: string): Promise<boolean> {
  if (alg === 'sha256' && (typeof crypto === 'undefined' || !crypto.subtle)) {
    console.warn('[Snapshot] crypto.subtle unavailable; sha256 verification skipped');
    return true;
  }
  const got = await computeChecksum(text, alg);
  return got.digest === digest;
}

// ---------------------------------------------------------------------------
// Sender side
// ---------------------------------------------------------------------------

export class SnapshotAckTracker {
  private waiters = new Map<string, (r: { ok: boolean; reason?: string }) => void>();

  wait(key: string, timeoutMs: number): Promise<{ ok: boolean; reason?: string }> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(key);
        resolve({ ok: false, reason: 'ack-timeout' });
      }, timeoutMs);
      this.waiters.set(key, (r) => {
        clearTimeout(timer);
        this.waiters.delete(key);
        resolve(r);
      });
    });
  }

  resolve(key: string, result: { ok: boolean; reason?: string }): void {
    this.waiters.get(key)?.(result);
  }

  cancelAll(reason = 'cancelled'): void {
    Array.from(this.waiters.values()).forEach((w) => w({ ok: false, reason }));
  }
}

/** Resolves true once the channel is open, false if it is not open within `timeoutMs`. */
export function waitForChannelOpen(getChannel: () => RTCDataChannel | undefined, timeoutMs = SNAPSHOT_DC_OPEN_WAIT_MS): Promise<RTCDataChannel | null> {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      const dc = getChannel();
      if (dc && dc.readyState === 'open') return resolve(dc);
      if (Date.now() - started >= timeoutMs) return resolve(null);
      setTimeout(tick, 50);
    };
    tick();
  });
}

function waitForDrain(dc: RTCDataChannel): Promise<void> {
  if (dc.bufferedAmount <= BUFFER_HIGH) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      dc.removeEventListener('bufferedamountlow', onLow);
      dc.removeEventListener('close', onClose);
      clearTimeout(timer);
    };
    const onLow = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new Error('channel-closed'));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('drain-timeout'));
    }, 20000);
    dc.bufferedAmountLowThreshold = BUFFER_LOW;
    dc.addEventListener('bufferedamountlow', onLow);
    dc.addEventListener('close', onClose);
  });
}

/**
 * Streams the serialized payload over an open channel and awaits the receiver's ACK.
 * @param ack promise factory - must be armed BEFORE sending (so a fast ACK is never missed)
 */
export async function sendSnapshotOverChannel(
  dc: RTCDataChannel,
  id: string,
  serialized: string,
  armAck: () => Promise<{ ok: boolean; reason?: string }>
): Promise<{ ok: boolean; reason?: string }> {
  if (dc.readyState !== 'open') return { ok: false, reason: 'channel-not-open' };
  try {
    dc.bufferedAmountLowThreshold = BUFFER_LOW;
  } catch {
    /* ignore */
  }
  const chunks = chunkString(serialized);
  const { alg, digest } = await computeChecksum(serialized);
  const ackPromise = armAck();
  try {
    dc.send(JSON.stringify({ t: 'snap-start', id, total: chunks.length, bytes: utf8ByteLength(serialized), alg, digest } satisfies SnapshotWireMessage));
    for (let seq = 0; seq < chunks.length; seq++) {
      await waitForDrain(dc);
      dc.send(JSON.stringify({ t: 'snap-chunk', id, seq, data: chunks[seq] } satisfies SnapshotWireMessage));
    }
    dc.send(JSON.stringify({ t: 'snap-end', id, total: chunks.length } satisfies SnapshotWireMessage));
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'send-failed' };
  }
  return ackPromise;
}

/** ACK wait budget grows with payload size (assumes >= ~100 KB/s on the worst link) */
export function ackTimeoutFor(bytes: number): number {
  return Math.min(120_000, 8000 + Math.ceil(bytes / 100_000) * 1000);
}

// ---------------------------------------------------------------------------
// Receiver side
// ---------------------------------------------------------------------------

interface Incoming {
  total: number;
  bytes: number;
  alg: ChecksumAlg;
  digest: string;
  chunks: Array<string | undefined>;
  received: number;
  ended: boolean;
  lastActivity: number;
}

export class SnapshotReceiver {
  private transfers = new Map<string, Incoming>();
  private done = new Set<string>();
  private sweeper: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly maxBytes = SNAPSHOT_MAX_DC_BYTES) {}

  /**
   * Feed a parsed wire message. `reply` sends an ACK frame back on the originating channel.
   * `onComplete` gets the verified serialized JSON (caller parses it and de-duplicates by payload.id).
   */
  async handle(
    msg: SnapshotWireMessage,
    reply: (m: SnapshotWireMessage) => void,
    onComplete: (serialized: string, id: string) => void
  ): Promise<void> {
    if (msg.t === 'snap-ack') return;
    const now = Date.now();
    if (!this.sweeper) this.sweeper = setInterval(() => this.sweep(), 10_000);

    if (msg.t === 'snap-start') {
      if (this.done.has(msg.id)) {
        reply({ t: 'snap-ack', id: msg.id, ok: true });
        return;
      }
      if (msg.bytes > this.maxBytes || msg.total <= 0 || msg.total > 100_000) {
        reply({ t: 'snap-ack', id: msg.id, ok: false, reason: 'too-large' });
        return;
      }
      this.transfers.set(msg.id, {
        total: msg.total,
        bytes: msg.bytes,
        alg: msg.alg,
        digest: msg.digest,
        chunks: new Array(msg.total),
        received: 0,
        ended: false,
        lastActivity: now,
      });
      return;
    }

    if (this.done.has(msg.id)) {
      if (msg.t === 'snap-end') reply({ t: 'snap-ack', id: msg.id, ok: true });
      return;
    }
    const tr = this.transfers.get(msg.id);
    if (!tr) {
      if (msg.t === 'snap-end') reply({ t: 'snap-ack', id: msg.id, ok: false, reason: 'unknown-transfer' });
      return;
    }
    tr.lastActivity = now;

    if (msg.t === 'snap-chunk') {
      if (msg.seq >= 0 && msg.seq < tr.total && tr.chunks[msg.seq] === undefined) {
        tr.chunks[msg.seq] = msg.data;
        tr.received += 1;
      }
      return;
    }

    if (msg.t === 'snap-end') {
      tr.ended = true;
      this.transfers.delete(msg.id);
      if (tr.received !== tr.total) {
        reply({ t: 'snap-ack', id: msg.id, ok: false, reason: `missing-chunks:${tr.total - tr.received}` });
        return;
      }
      const serialized = tr.chunks.join('');
      let ok = false;
      try {
        ok = await verifyChecksum(serialized, tr.alg, tr.digest);
      } catch {
        ok = false;
      }
      if (!ok) {
        reply({ t: 'snap-ack', id: msg.id, ok: false, reason: 'checksum-mismatch' });
        return;
      }
      this.done.add(msg.id);
      if (this.done.size > 200) this.done.delete(this.done.values().next().value as string);
      reply({ t: 'snap-ack', id: msg.id, ok: true });
      onComplete(serialized, msg.id);
    }
  }

  private sweep(): void {
    const cutoff = Date.now() - 60_000;
    this.transfers.forEach((tr, id) => {
      if (tr.lastActivity < cutoff) this.transfers.delete(id);
    });
    if (this.transfers.size === 0 && this.sweeper) {
      clearInterval(this.sweeper);
      this.sweeper = null;
    }
  }

  dispose(): void {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
    this.transfers.clear();
  }
}

// ---------------------------------------------------------------------------
// Frame capture (shared by junior local capture and hardware-snapshot requests)
// ---------------------------------------------------------------------------

export interface CapturedFrame {
  dataUrl: string;
  width: number;
  height: number;
}

/** JPEG quality for snapshots: visually lossless for clinical detail at a fraction of the 0.98 payload size. */
export const SNAPSHOT_JPEG_QUALITY = 0.92;

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(fr.error ?? new Error('read failed'));
    fr.readAsDataURL(blob);
  });
}

/**
 * Encodes a bitmap/video frame to a JPEG data URL at native resolution. Uses OffscreenCanvas.convertToBlob when available
 * (the JPEG encode runs off the main thread), otherwise falls back to a regular canvas.
 */
async function encodeJpeg(source: ImageBitmap | HTMLVideoElement, width: number, height: number, quality: number): Promise<string | null> {
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const oc = new OffscreenCanvas(width, height);
      const octx = oc.getContext('2d');
      if (octx) {
        octx.drawImage(source, 0, 0, width, height);
        const blob = await oc.convertToBlob({ type: 'image/jpeg', quality });
        return await blobToDataUrl(blob);
      }
    } catch (e) {
      console.warn('[Snapshot] OffscreenCanvas encode failed, using canvas:', e);
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', quality);
}

export async function captureTrackFrame(track: MediaStreamTrack, quality = SNAPSHOT_JPEG_QUALITY): Promise<CapturedFrame | null> {
  const settings = track.getSettings();
  const fallbackW = settings.width || 1920;
  const fallbackH = settings.height || 1080;

  const ImageCaptureCtor = (typeof window !== 'undefined' ? (window as unknown as { ImageCapture?: new (t: MediaStreamTrack) => { grabFrame(): Promise<ImageBitmap> } }).ImageCapture : undefined);
  if (ImageCaptureCtor) {
    try {
      const bitmap = await new ImageCaptureCtor(track).grabFrame();
      const width = bitmap.width || fallbackW;
      const height = bitmap.height || fallbackH;
      try {
        const dataUrl = await encodeJpeg(bitmap, width, height, quality);
        if (dataUrl) return { dataUrl, width, height };
      } finally {
        bitmap.close?.();
      }
    } catch (e) {
      console.warn('[Snapshot] ImageCapture failed, falling back to <video>:', e);
    }
  }

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([track]);
  try {
    await video.play();
    if (!video.videoWidth) await new Promise((r) => setTimeout(r, 120));
    const width = video.videoWidth || fallbackW;
    const height = video.videoHeight || fallbackH;
    const dataUrl = await encodeJpeg(video, width, height, quality);
    return dataUrl ? { dataUrl, width, height } : null;
  } finally {
    video.pause();
    video.srcObject = null;
  }
}
