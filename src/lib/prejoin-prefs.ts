/**
 * Persists explicit prejoin mic/camera opt-outs across lobby -> room transitions.
 */
export interface PrejoinMediaPrefs {
  micEnabled: boolean;
  camEnabled: boolean;
  preferredMicId?: string;
  preferredCamId?: string;
}

const LATEST_KEY = 'td:prejoin:latest';
const roomKey = (roomId: string) => `td:prejoin:${roomId.trim().toUpperCase()}`;

export function savePrejoinPrefs(roomId: string | null, prefs: PrejoinMediaPrefs): void {
  try {
    const json = JSON.stringify(prefs);
    sessionStorage.setItem(LATEST_KEY, json);
    if (roomId) {
      sessionStorage.setItem(roomKey(roomId), json);
    }
  } catch {
    /* ignore private mode */
  }
}

export function readPrejoinPrefs(roomId: string): PrejoinMediaPrefs | null {
  try {
    const raw = sessionStorage.getItem(roomKey(roomId)) ?? sessionStorage.getItem(LATEST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PrejoinMediaPrefs>;
    if (typeof parsed.micEnabled !== 'boolean' || typeof parsed.camEnabled !== 'boolean') return null;
    return {
      micEnabled: parsed.micEnabled,
      camEnabled: parsed.camEnabled,
      ...(typeof parsed.preferredMicId === 'string' && parsed.preferredMicId ? { preferredMicId: parsed.preferredMicId } : {}),
      ...(typeof parsed.preferredCamId === 'string' && parsed.preferredCamId ? { preferredCamId: parsed.preferredCamId } : {}),
    };
  } catch {
    return null;
  }
}
