/**
 * Pure SDP / codec helpers (unit-testable, no DOM access).
 */

/** Lower = preferred. AV1 > H.264 > VP9 > VP8 > everything else (rtx/red/fec keep relative order). */
export function videoCodecPriority(mimeOrName: string): number {
  const m = mimeOrName.toLowerCase();
  if (m.includes('av1')) return 1;
  if (m.includes('h264')) return 2;
  if (m.includes('vp9')) return 3;
  if (m.includes('vp8')) return 4;
  return 10;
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
  opusDtx?: boolean;
  opusMaxAverageBitrate?: number;
  reorderVideoCodecs?: boolean;
}

const DEFAULTS: Required<SdpMungeOptions> = {
  opusFec: true,
  opusDtx: true,
  opusMaxAverageBitrate: 32000,
  reorderVideoCodecs: true,
};

/**
 * - Forces Opus in-band FEC, DTX and a max average bitrate (adds an fmtp line if the SDP has none).
 * - Re-orders the m=video payload types so AV1 / H.264 / VP9 / VP8 come first (stable; rtx etc. trail).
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
    if (opts.opusDtx) wanted.push('usedtx=1');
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

  return lines.join(eol);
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
