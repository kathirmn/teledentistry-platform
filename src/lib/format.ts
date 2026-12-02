/** Shared formatting helpers. All functions are total: they never emit NaN / Infinity / undefined text. */

const isPositiveFinite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/**
 * "1280x720 @ 30fps". Width/height unknown -> "" ; fps unknown / not finite (USB drivers report
 * Infinity or NaN) -> fps part omitted.
 */
export function formatResolution(width?: number | null, height?: number | null, fps?: number | null): string {
  if (!isPositiveFinite(width) || !isPositiveFinite(height)) return '';
  const base = `${Math.round(width)}x${Math.round(height)}`;
  return isPositiveFinite(fps) && fps < 1000 ? `${base} @ ${Math.round(fps)}fps` : base;
}

/** Seconds -> "MM:SS" or "H:MM:SS" when >= 1h. */
export function formatDuration(totalSeconds: number): string {
  const total = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Bytes -> "12.3 MB". */
export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const v = bytes / Math.pow(1024, i);
  return `${i === 0 ? Math.round(v) : v.toFixed(decimals)} ${units[i]}`;
}

/** Kbps -> "850 kbps" / "1.2 Mbps". */
export function formatBitrate(kbps?: number | null): string {
  if (!isPositiveFinite(kbps)) return '';
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${Math.round(kbps)} kbps`;
}
