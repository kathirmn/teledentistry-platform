/**
 * Capture-side quality: run the intraoral USB camera at the largest resolution it supports.
 *
 * The acquisition ladder asks for `ideal: 1920x1080`. Chrome's constraint fitness prefers the closest aspect ratio,
 * so a 4:3 intraoral sensor (e.g. 1600x1200 or 2592x1944) can be opened in a smaller 16:9 mode. After the camera is
 * open we read its real capabilities and ask for the maximum, keeping at least MIN_FPS so the feed stays usable.
 * Crisp pixels beat frame rate for dental inspection; if the camera refuses, the original mode is restored.
 */

/**
 * Largest area we ask for (~3.7 MP, the area of 2560x1440). Covers every common intraoral sensor at its full native
 * mode (1280x720, 1600x1200, 1920x1080, 2048x1536). 4K is deliberately excluded: software H.264 at 4K saturates the
 * CPU (measured: 7 fps intraoral and the face camera forced down to 360p), which costs more than the extra pixels give.
 */
export const MAX_CAPTURE_AREA = 2560 * 1440;
/** Lowest acceptable capture frame rate at maximum resolution. */
export const MIN_CAPTURE_FPS = 10;

interface RangeLike { max?: number }
export interface CaptureCapsLike { width?: RangeLike; height?: RangeLike }
export interface CaptureSettingsLike { width?: number; height?: number; frameRate?: number }

/**
 * Target resolution for an upgrade, or null when the current mode is already the largest available (within the cap).
 * Pure; exported for tests.
 */
export function maxResolutionTarget(caps: CaptureCapsLike | null | undefined, current: CaptureSettingsLike, areaCap = MAX_CAPTURE_AREA): { width: number; height: number } | null {
  const w = caps?.width?.max;
  const h = caps?.height?.max;
  if (!w || !h || !Number.isFinite(w) || !Number.isFinite(h)) return null;
  let width = Math.round(w);
  let height = Math.round(h);
  if (width * height > areaCap) {
    const k = Math.sqrt(areaCap / (width * height));
    width = Math.floor((width * k) / 2) * 2;
    height = Math.floor((height * k) / 2) * 2;
  }
  const curArea = (current.width ?? 0) * (current.height ?? 0);
  // Only worth a reconfiguration when it gains at least ~10% more pixels.
  return width * height > curArea * 1.1 ? { width, height } : null;
}

/**
 * Tries to switch `track` to its maximum resolution. Resolves with the resulting settings (unchanged when the camera
 * is already at max, the browser lacks getCapabilities, or the upgrade fails and is rolled back). Never throws.
 */
export async function upgradeToMaxResolution(track: MediaStreamTrack): Promise<CaptureSettingsLike> {
  const before = track.getSettings();
  try {
    if (typeof track.getCapabilities !== 'function') return before;
    const target = maxResolutionTarget(track.getCapabilities() as CaptureCapsLike, before);
    if (!target) return before;
    await track.applyConstraints({
      deviceId: before.deviceId ? { exact: before.deviceId } : undefined,
      width: { ideal: target.width },
      height: { ideal: target.height },
      frameRate: { ideal: 30, min: MIN_CAPTURE_FPS },
    });
    const after = track.getSettings();
    if ((after.width ?? 0) * (after.height ?? 0) <= (before.width ?? 0) * (before.height ?? 0)) {
      // No gain: put the original mode back exactly.
      await restore(track, before);
      return track.getSettings();
    }
    return after;
  } catch {
    await restore(track, before);
    return track.getSettings();
  }
}

async function restore(track: MediaStreamTrack, s: MediaTrackSettings): Promise<void> {
  try {
    await track.applyConstraints({
      deviceId: s.deviceId ? { exact: s.deviceId } : undefined,
      width: s.width ? { ideal: s.width } : undefined,
      height: s.height ? { ideal: s.height } : undefined,
      frameRate: s.frameRate ? { ideal: s.frameRate } : undefined,
    });
  } catch {
    /* keep whatever the camera is doing */
  }
}
