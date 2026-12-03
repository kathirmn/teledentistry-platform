/**
 * Pure SDP / codec helpers (unit-testable, no DOM access).
 */

/**
 * Default video codec order: H.264 first (hardware encode/decode on most clinic PCs), then VP9, AV1 (software
 * encode is CPU-heavy on low-end machines) and VP8. Override with NEXT_PUBLIC_VIDEO_CODEC_PREFERENCE, e.g. "av1,h264,vp9,vp8".
 */
export const DEFAULT_CODEC_ORDER: readonly string[] = ['h264', 'vp9', 'av1', 'vp8'];
const KNOWN_CODECS = new Set(['h264', 'vp9', 'av1', 'vp8']);

/** Parses a comma/space separated codec list. Unknown names are dropped, duplicates removed, missing codecs appended in default order. */
export function parseCodecPreference(raw: string | undefined | null): string[] {
  const out: string[] = [];
  for (const part of (raw ?? '').toLowerCase().split(/[\s,;|]+/)) {
    const name = part === 'avc' || part === 'avc1' ? 'h264' : part === 'vp09' ? 'vp9' : part === 'av01' ? 'av1' : part;
    if (KNOWN_CODECS.has(name) && !out.includes(name)) out.push(name);
  }
  if (out.length === 0) return [...DEFAULT_CODEC_ORDER];
  for (const c of DEFAULT_CODEC_ORDER) if (!out.includes(c)) out.push(c);
  return out;
}

let configuredOrder: string[] | null = null;
function activeOrder(): string[] {
  // NEXT_PUBLIC_* is inlined by Next at build time; the literal access below is required for that
  return (configuredOrder ??= parseCodecPreference(process.env.NEXT_PUBLIC_VIDEO_CODEC_PREFERENCE));
}

/** Lower = preferred. Unlisted codecs (rtx/red/fec/ulpfec...) sort last, keeping their relative order. */
export function videoCodecPriority(mimeOrName: string, order: readonly string[] = activeOrder()): number {
  const m = mimeOrName.toLowerCase();
  const key = m.includes('av1') ? 'av1' : m.includes('h264') ? 'h264' : m.includes('vp9') ? 'vp9' : m.includes('vp8') ? 'vp8' : null;
  if (!key) return 10;
  const i = order.indexOf(key);
  return i < 0 ? 9 : i + 1;
}

/** Stable sort of RTCRtpCodec capabilities by preference. Does not mutate the input. */
export function sortCodecsByPreference<T extends { mimeType: string }>(codecs: readonly T[]): T[] {
  return codecs
    .map((c, i) => ({ c, i, p: videoCodecPriority(c.mimeType) }))
    .sort((a, b) => a.p - b.p || a.i - b.i)
    .map((x) => x.c);
}

export interface SdpMungeOptions {
  opusFec?: boolean;
  /** DTX saves bandwidth in silence but can clip word onsets; off by default for crisp speech. */
  opusDtx?: boolean;
  opusMaxAverageBitrate?: number;
  reorderVideoCodecs?: boolean;
  /**
   * Initial video send rate (kbps) via Chrome's `x-google-start-bitrate` fmtp hint, so a call does not start at the
   * ~300 kbps default and spend several seconds blurry while the congestion controller ramps up. 0 = leave as is.
   * Other browsers ignore the parameter.
   */
  videoStartBitrateKbps?: number;
}

const DEFAULTS: Required<SdpMungeOptions> = {
  opusFec: true,
  opusDtx: false,
  opusMaxAverageBitrate: 64000,
  reorderVideoCodecs: true,
  videoStartBitrateKbps: 1500,
};

const MEDIA_VIDEO_CODECS = new Set(['h264', 'vp8', 'vp9', 'av1']);

/**
 * - Forces Opus in-band FEC, DTX off (crisp speech) and a 64 kbps max average bitrate (adds an fmtp line if missing).
 * - Re-orders the m=video payload types so the preferred codecs (H.264 / VP9 / AV1 / VP8 by default) come first (stable; rtx etc. trail).
 * - Hints a 1.5 Mbps initial video send rate (Chrome `x-google-start-bitrate`) so calls start sharp.
 * Idempotent. Returns the input untouched when it is empty.
 */
export function mungeSdpForCodecsAndAudio(sdp: string, options: SdpMungeOptions = {}): string {
  if (!sdp) return sdp;
  const opts = { ...DEFAULTS, ...options };
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r?\n/);

  let section: 'audio' | 'video' | 'other' | null = null;
  let opusPt: string | null = null;
  let opusRtpmapIdx = -1;
  let opusFmtpIdx = -1;
  const videoPt = new Map<string, string>();
  let videoMLineIdx = -1;

  const flushOpusFmtp = () => {
    if (!opusPt) return;
    const wanted: string[] = [];
    if (opts.opusFec) wanted.push('useinbandfec=1');
    wanted.push(opts.opusDtx ? 'usedtx=1' : 'usedtx=0');
    if (opts.opusMaxAverageBitrate > 0) wanted.push(`maxaveragebitrate=${opts.opusMaxAverageBitrate}`);
    if (opusFmtpIdx >= 0) {
      let fmtp = lines[opusFmtpIdx];
      for (const w of wanted) {
        const key = w.split('=')[0];
        const re = new RegExp(`(^|[; ])${key}=[^;\\s]*`);
        if (re.test(fmtp)) {
          // keep a larger/explicit bitrate chosen by the browser out of the way: always enforce ours
          fmtp = fmtp.replace(re, `$1${w}`);
        } else {
          fmtp += `;${w}`;
        }
      }
      lines[opusFmtpIdx] = fmtp;
    } else if (opusRtpmapIdx >= 0 && wanted.length) {
      lines.splice(opusRtpmapIdx + 1, 0, `a=fmtp:${opusPt} ${wanted.join(';')}`);
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('m=')) {
      if (section === 'audio') flushOpusFmtp();
      if (line.startsWith('m=audio')) {
        section = 'audio';
        opusPt = null;
        opusRtpmapIdx = -1;
        opusFmtpIdx = -1;
      } else if (line.startsWith('m=video')) {
        section = 'video';
        if (videoMLineIdx < 0) videoMLineIdx = i;
      } else {
        section = 'other';
      }
      continue;
    }
    if (section === 'audio') {
      const m = line.match(/^a=rtpmap:(\d+)\s+opus\/48000/i);
      if (m) {
        opusPt = m[1];
        opusRtpmapIdx = i;
      } else if (opusPt && line.startsWith(`a=fmtp:${opusPt} `)) {
        opusFmtpIdx = i;
      }
    } else if (section === 'video' && line.startsWith('a=rtpmap:')) {
      const m = line.match(/^a=rtpmap:(\d+)\s+([^/\s]+)/i);
      if (m) videoPt.set(m[1], m[2].toLowerCase());
    }
  }
  if (section === 'audio') flushOpusFmtp();

  // Only the first m=video line is re-ordered (further ones are rare: we never use more than one per transceiver)
  if (opts.reorderVideoCodecs && videoMLineIdx >= 0 && videoPt.size > 0) {
    // Index may have shifted if an fmtp line was inserted before the video section
    const idx = lines.findIndex((l) => l.startsWith('m=video'));
    if (idx >= 0) lines[idx] = reorderVideoMLine(lines[idx], videoPt);
  }

  return (opts.videoStartBitrateKbps > 0 ? addVideoStartBitrate(lines, opts.videoStartBitrateKbps) : lines).join(eol);
}

/** Adds `x-google-start-bitrate` to every real video codec (H.264/VP8/VP9/AV1) in every m=video section. Idempotent. */
function addVideoStartBitrate(lines: string[], kbps: number): string[] {
  const param = `x-google-start-bitrate=${Math.round(kbps)}`;
  const out: string[] = [];
  let inVideo = false;
  let section: { rtpmap: Map<string, number>; fmtp: Map<string, number> } | null = null;
  const flush = () => {
    if (!section) return;
    // Walk payload types in reverse index order so insertions don't shift pending positions.
    const edits: Array<{ at: number; insert?: string; replace?: string }> = [];
    section.rtpmap.forEach((rtpIdx, pt) => {
      const fIdx = section!.fmtp.get(pt);
      if (fIdx !== undefined) {
        if (!/x-google-start-bitrate=/.test(out[fIdx])) edits.push({ at: fIdx, replace: `${out[fIdx]};${param}` });
      } else {
        edits.push({ at: rtpIdx + 1, insert: `a=fmtp:${pt} ${param}` });
      }
    });
    edits.sort((a, b) => b.at - a.at);
    for (const e of edits) {
      if (e.replace !== undefined) out[e.at] = e.replace;
      else out.splice(e.at, 0, e.insert!);
    }
    section = null;
  };
  for (const line of lines) {
    if (line.startsWith('m=')) {
      flush();
      inVideo = line.startsWith('m=video');
      if (inVideo) section = { rtpmap: new Map(), fmtp: new Map() };
      out.push(line);
      continue;
    }
    if (inVideo && section) {
      const r = line.match(/^a=rtpmap:(\d+)\s+([^/\s]+)/i);
      if (r && MEDIA_VIDEO_CODECS.has(r[2].toLowerCase())) section.rtpmap.set(r[1], out.length);
      const f = line.match(/^a=fmtp:(\d+)\s/);
      if (f) section.fmtp.set(f[1], out.length);
    }
    out.push(line);
  }
  flush();
  return out;
}

function reorderVideoMLine(mLine: string, ptNames: Map<string, string>): string {
  const parts = mLine.split(' ');
  if (parts.length <= 4) return mLine;
  const header = parts.slice(0, 3);
  const pts = parts.slice(3);
  const sorted = pts
    .map((pt, i) => ({ pt, i, p: videoCodecPriority(ptNames.get(pt) ?? '') }))
    .sort((a, b) => a.p - b.p || a.i - b.i)
    .map((x) => x.pt);
  return [...header, ...sorted].join(' ');
}

/** First `a=fingerprint:` value in an SDP (used to detect a peer that rebuilt its RTCPeerConnection). */
export function extractDtlsFingerprint(sdp: string | undefined | null): string | null {
  if (!sdp) return null;
  const m = sdp.match(/^a=fingerprint:(.+)$/m);
  return m ? m[1].trim().toLowerCase() : null;
}
