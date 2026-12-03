/** Connection-level defaults shared by the room page and the mobile companion. */
export const PEER_CONNECTION_DEFAULTS: Pick<RTCConfiguration, 'iceCandidatePoolSize' | 'bundlePolicy' | 'rtcpMuxPolicy'> = {
  /** Pre-gathers candidates so the first offer connects faster. */
  iceCandidatePoolSize: 2,
  bundlePolicy: 'max-bundle',
  rtcpMuxPolicy: 'require',
};

/** Receiver playout target (ms) for intraoral/mobile video: smooths bursty networks at the cost of a little latency. */
export const VIDEO_JITTER_TARGET_MS = 120;

/** Sets jitterBufferTarget (or the legacy playoutDelayHint). Never throws; audio receivers are left alone. */
export function tuneVideoReceiver(receiver: RTCRtpReceiver | null | undefined, targetMs: number = VIDEO_JITTER_TARGET_MS): boolean {
  if (!receiver || receiver.track?.kind !== 'video') return false;
  const r = receiver as unknown as Record<string, unknown>;
  try {
    if ('jitterBufferTarget' in r) {
      r.jitterBufferTarget = targetMs;
      return true;
    }
    if ('playoutDelayHint' in r) {
      r.playoutDelayHint = targetMs / 1000;
      return true;
    }
  } catch {
    /* unsupported value / browser */
  }
  return false;
}

/** Tunes audio receiver jitter buffer under wireless burst loss (60 ms when stressed, null/default when optimal). */
export function tuneAudioReceiver(receiver: RTCRtpReceiver | null | undefined, stressed: boolean): boolean {
  if (!receiver || receiver.track?.kind !== 'audio') return false;
  const r = receiver as unknown as Record<string, unknown>;
  try {
    if ('jitterBufferTarget' in r) {
      r.jitterBufferTarget = stressed ? 60 : null;
      return true;
    }
    if ('playoutDelayHint' in r) {
      r.playoutDelayHint = stressed ? 0.06 : null;
      return true;
    }
  } catch {
    /* unsupported value / browser */
  }
  return false;
}
