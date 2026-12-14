/**
 * Minimal fetch helpers for the lobby + mobile companion (self-contained; no dependency on api-client.ts).
 */
import {
  ROOM_ID_PATTERN,
  roomTokenStorageKey,
  type CreateRoomResponse,
  type IceServersResponse,
  type JoinRoomResponse,
  type RedeemPairingResponse,
} from './protocol';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const { token, headers, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(path, {
      ...rest,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(headers as Record<string, string> | undefined),
      },
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection and try again.');
  }
  if (!res.ok) {
    let code = 'HTTP_' + res.status;
    let message = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      if (body?.error?.code) code = String(body.error.code);
      if (body?.error?.message) message = String(body.error.message);
    } catch { /* non-JSON error body */ }
    if (res.status === 429) message = 'Too many attempts. Please wait a moment and try again.';
    throw new ApiError(res.status, code, message);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const createRoom = (
  name: string,
  options?: { institutionId?: string; departmentId?: string | null; chairLabel?: string; departmentLabel?: string }
) =>
  request<CreateRoomResponse>('/api/rooms', {
    method: 'POST',
    body: JSON.stringify({
      name,
      ...(options?.institutionId ? { institutionId: options.institutionId } : {}),
      ...(options?.departmentId ? { departmentId: options.departmentId } : {}),
      ...(options?.chairLabel ? { chairLabel: options.chairLabel } : {}),
      ...(options?.departmentLabel ? { departmentLabel: options.departmentLabel } : {}),
    }),
  });

export const joinRoom = (roomId: string, invite: string, name: string) =>
  request<JoinRoomResponse>(`/api/rooms/${encodeURIComponent(roomId)}/join`, {
    method: 'POST',
    body: JSON.stringify({ invite, name }),
  });

export const redeemPairing = (roomId: string, pairingToken: string) =>
  request<RedeemPairingResponse>(`/api/rooms/${encodeURIComponent(roomId)}/pairing/redeem`, {
    method: 'POST',
    body: JSON.stringify({ pairingToken }),
  });

export const fetchIceServers = (token: string) =>
  request<IceServersResponse>('/api/ice-servers', { method: 'GET', token });

// ---- token storage (sessionStorage; never put tokens in URLs after redemption) ----
export function storeRoomToken(roomId: string, token: string): void {
  try { sessionStorage.setItem(roomTokenStorageKey(roomId), token); } catch { /* private mode */ }
}
export function readRoomToken(roomId: string): string | null {
  try { return sessionStorage.getItem(roomTokenStorageKey(roomId)); } catch { return null; }
}
export function clearRoomToken(roomId: string): void {
  try { sessionStorage.removeItem(roomTokenStorageKey(roomId)); } catch { /* ignore */ }
}

// ---- room id / invite parsing ----
export function normalizeRoomId(raw: string): string {
  return raw.trim().toUpperCase();
}
export function isValidRoomId(raw: string): boolean {
  return ROOM_ID_PATTERN.test(normalizeRoomId(raw));
}

/** Accepts a full invite URL (`.../?room=CASE-XXXXXX&invite=...`) or raw text; returns what it can find. */
export function parseInviteInput(input: string): { room?: string; invite?: string } {
  const text = input.trim();
  if (!text) return {};
  try {
    const url = new URL(text, typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
    const room = url.searchParams.get('room');
    const invite = url.searchParams.get('invite');
    if (room || invite) return { room: room ? normalizeRoomId(room) : undefined, invite: invite ?? undefined };
  } catch { /* not a URL */ }
  const rm = /CASE-[A-Za-z0-9]{6}/i.exec(text);
  return rm ? { room: normalizeRoomId(rm[0]) } : {};
}

export async function pingHealth(): Promise<{ ok: boolean; latencyMs: number; status?: string }> {
  const t0 = performance.now();
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    const latencyMs = Math.round(performance.now() - t0);
    let status: string | undefined;
    try { status = (await res.json())?.status; } catch { /* ignore */ }
    return { ok: res.ok, latencyMs, status };
  } catch {
    return { ok: false, latencyMs: Math.round(performance.now() - t0) };
  }
}
