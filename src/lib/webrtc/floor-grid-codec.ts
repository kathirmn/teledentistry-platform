/**
 * Binary framing + adaptive pacing helpers for the Tier 1 Auto-Hybrid Floor Grid.
 * Safeguard #1: Zero-TURN LAN config (`iceServers: []`) + binary ArrayBuffer framing (cuts Wi-Fi airtime ~33% vs Base64).
 */
import type { VideoFeedType } from '@/lib/webrtc-types';

export const LAN_GRID_RTC_CONFIG: RTCConfiguration = {
  iceServers: [],
};

export const FLOOR_GRID_MAX_LAN_VIEWERS = 3;
export const FLOOR_GRID_LAN_TIMEOUT_MS = 3500;
export const FLOOR_GRID_DC_BUFFERED_LIMIT = 64 * 1024;

const MAGIC_0 = 0x54; // 'T'
const MAGIC_1 = 0x46; // 'F'
const VERSION = 1;
const HEADER_BYTES = 16;

const FEED_TO_BYTE: Record<VideoFeedType, number> = {
  intraoral: 1,
  webcam: 2,
  mobile: 3,
  'senior-cam': 4,
};

const BYTE_TO_FEED: Record<number, VideoFeedType> = {
  1: 'intraoral',
  2: 'webcam',
  3: 'mobile',
  4: 'senior-cam',
};

export interface DecodedFloorFrame {
  feedType: VideoFeedType;
  width: number;
  height: number;
  capturedAt: number;
  bytes: Uint8Array;
}

/**
 * Encodes a binary image payload (WebP/JPEG) with a 16-byte big-endian header:
 * [0..1] magic ('TF'), [2] version (1), [3] feedCode, [4..5] width, [6..7] height, [8..15] float64 capturedAt.
 */
export function encodeFloorFrame(
  feedType: VideoFeedType,
  width: number,
  height: number,
  capturedAt: number,
  imageBytes: Uint8Array
): ArrayBuffer {
  const buf = new ArrayBuffer(HEADER_BYTES + imageBytes.byteLength);
  const view = new DataView(buf);
  view.setUint8(0, MAGIC_0);
  view.setUint8(1, MAGIC_1);
  view.setUint8(2, VERSION);
  view.setUint8(3, FEED_TO_BYTE[feedType] ?? 1);
  view.setUint16(4, Math.max(1, Math.min(65535, Math.round(width))), false);
  view.setUint16(6, Math.max(1, Math.min(65535, Math.round(height))), false);
  view.setFloat64(8, capturedAt, false);
  new Uint8Array(buf, HEADER_BYTES).set(imageBytes);
  return buf;
}

export function decodeFloorFrame(buf: ArrayBuffer): DecodedFloorFrame | null {
  if (!(buf instanceof ArrayBuffer) || buf.byteLength <= HEADER_BYTES) return null;
  const view = new DataView(buf);
  if (view.getUint8(0) !== MAGIC_0 || view.getUint8(1) !== MAGIC_1 || view.getUint8(2) !== VERSION) {
    return null;
  }
  const feedType = BYTE_TO_FEED[view.getUint8(3)] ?? 'intraoral';
  const width = view.getUint16(4, false);
  const height = view.getUint16(6, false);
  const capturedAt = view.getFloat64(8, false);
  const bytes = new Uint8Array(buf, HEADER_BYTES);
  return { feedType, width, height, capturedAt, bytes };
}

/** Adaptive FPS based on how many tiles are currently visible on the Senior Staff's grid. */
export function adaptiveGridFps(visibleCount: number): number {
  if (visibleCount <= 6) return 2.5;
  if (visibleCount <= 12) return 1.5;
  return 1.0;
}

/** Deterministic staggered capture delay (0–1400 ms) so 20 chairs never burst Wi-Fi airtime together. */
export function chairStaggerMs(roomId: string): number {
  let h = 0;
  for (let i = 0; i < roomId.length; i++) {
    h = (h * 31 + roomId.charCodeAt(i)) | 0;
  }
  return (Math.abs(h) % 15) * 100;
}
