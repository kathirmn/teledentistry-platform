/**
 * Typed fetch wrappers for every HTTP route in protocol.ts.
 * Authenticated routes attach `Authorization: Bearer <room token>` read from sessionStorage.
 */
import {
  roomTokenStorageKey,
  type ClientAuditEvent,
  type CreateRoomRequest,
  type CreateRoomResponse,
  type IceServersResponse,
  type InviteResponse,
  type JoinRoomRequest,
  type JoinRoomResponse,
  type LiveKitTokenResponse,
  type PairingResponse,
  type RedeemPairingResponse,
} from '@/lib/protocol';

// ---------------------------------------------------------------------------
// Token storage (sessionStorage; every access wrapped, private windows may throw)
// ---------------------------------------------------------------------------
export function getStoredRoomToken(roomId: string): string | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage.getItem(roomTokenStorageKey(roomId));
  } catch {
    return null;
  }
}
export function setStoredRoomToken(roomId: string, token: string): void {
  try {
    window.sessionStorage.setItem(roomTokenStorageKey(roomId), token);
  } catch {
    /* storage unavailable */
  }
}
export function clearStoredRoomToken(roomId: string): void {
  try {
    window.sessionStorage.removeItem(roomTokenStorageKey(roomId));
  } catch {
    /* storage unavailable */
  }
}

// ---------------------------------------------------------------------------
// Core fetch
// ---------------------------------------------------------------------------
export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  /** Attach the stored token of this room as Bearer. */
  authRoomId?: string;
  /** Or pass a token explicitly. */
  token?: string | null;
  signal?: AbortSignal;
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const token = opts.token ?? (opts.authRoomId ? getStoredRoomToken(opts.authRoomId) : null);
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
      signal: opts.signal,
    });
  } catch (err) {
    throw new ApiError(0, 'NETWORK', err instanceof Error ? err.message : 'Network error');
  }

  if (res.status === 204) return undefined as T;
  let data: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, e?.code ?? `HTTP_${res.status}`, e?.message ?? res.statusText ?? 'Request failed');
  }
  return data as T;
}

const room = (roomId: string) => `/api/rooms/${encodeURIComponent(roomId.trim().toUpperCase())}`;

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
/** POST /api/rooms - creates the room and stores the junior token. */
export async function createRoom(body: CreateRoomRequest, signal?: AbortSignal): Promise<CreateRoomResponse> {
  const res = await request<CreateRoomResponse>('/api/rooms', { body, signal });
  setStoredRoomToken(res.roomId, res.token);
  return res;
}

/** POST /api/rooms/:roomId/join - redeems an invite and stores the issued token. */
export async function joinRoom(roomId: string, body: JoinRoomRequest, signal?: AbortSignal): Promise<JoinRoomResponse> {
  const res = await request<JoinRoomResponse>(`${room(roomId)}/join`, { body, signal });
  setStoredRoomToken(res.roomId || roomId, res.token);
  return res;
}

export const createInvite = (roomId: string, signal?: AbortSignal) =>
  request<InviteResponse>(`${room(roomId)}/invite`, { method: 'POST', body: {}, authRoomId: roomId, signal });

export const createPairing = (roomId: string, signal?: AbortSignal) =>
  request<PairingResponse>(`${room(roomId)}/pairing`, { method: 'POST', body: {}, authRoomId: roomId, signal });

/** POST /api/rooms/:roomId/pairing/redeem - single use; stores the mobile-cam token. */
export async function redeemPairing(roomId: string, pairingToken: string, signal?: AbortSignal): Promise<RedeemPairingResponse> {
  const res = await request<RedeemPairingResponse>(`${room(roomId)}/pairing/redeem`, { body: { pairingToken }, signal });
  setStoredRoomToken(res.roomId || roomId, res.token);
  return res;
}

export const revokePairing = (roomId: string, signal?: AbortSignal) =>
  request<{ ok: true }>(`${room(roomId)}/pairing/revoke`, { method: 'POST', body: {}, authRoomId: roomId, signal });

export const endRoom = (roomId: string, signal?: AbortSignal) =>
  request<{ ok: true }>(`${room(roomId)}/end`, { method: 'POST', body: {}, authRoomId: roomId, signal });

export const getIceServers = (roomId: string, signal?: AbortSignal) =>
  request<IceServersResponse>('/api/ice-servers', { authRoomId: roomId, signal });

/** Rejects with ApiError(404) when the SFU is not configured. */
export const getLiveKitToken = (roomId: string, signal?: AbortSignal) =>
  request<LiveKitTokenResponse>('/api/livekit-token', { method: 'POST', body: {}, authRoomId: roomId, signal });

/** Fire-and-forget safe: never throws. No PHI in `meta`. */
export async function postAudit(
  roomId: string,
  event: ClientAuditEvent,
  meta?: Record<string, string | number | boolean>
): Promise<boolean> {
  try {
    await request<void>('/api/audit', { method: 'POST', body: { event, meta }, authRoomId: roomId });
    return true;
  } catch {
    return false;
  }
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  checks: Record<string, 'ok' | 'down' | 'disabled'>;
}
export const getHealth = (signal?: AbortSignal) => request<HealthResponse>('/api/health', { signal });
