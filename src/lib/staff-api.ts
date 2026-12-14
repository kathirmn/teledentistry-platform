/**
 * Typed fetch helpers for Senior Staff Floor Command Hub (/institution/staff and /institution/staff/dashboard).
 */
import type {
  OnlineStaffInfo,
  StaffChairSummary,
  StaffSessionResponse,
} from '@/lib/protocol';

export class StaffApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'StaffApiError';
  }
}

async function staffRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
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
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new StaffApiError(res.status, err?.code ?? `HTTP_${res.status}`, err?.message ?? res.statusText ?? 'Request failed');
  }
  return data as T;
}

export const loginStaff = (body: { institutionId: string; email: string; password: string }) =>
  staffRequest<StaffSessionResponse & { expiresAt: number }>('/api/institution/staff/login', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const logoutStaff = () =>
  staffRequest<{ ok: true }>('/api/institution/staff/logout', { method: 'POST', body: '{}' });

export const getStaffMe = () =>
  staffRequest<StaffSessionResponse>('/api/institution/staff/me', { method: 'GET' });

export const getStaffChairs = () =>
  staffRequest<{ institutionId: string; chairs: StaffChairSummary[]; onlineStaff: OnlineStaffInfo[] }>(
    '/api/institution/staff/chairs',
    { method: 'GET' }
  );

export const requestStaffJoinToken = (roomId: string, approvalId?: string) =>
  staffRequest<{ token: string; role: 'senior-doctor'; roomId: string; expiresAt: number }>(
    `/api/institution/staff/rooms/${encodeURIComponent(roomId)}/join-token`,
    {
      method: 'POST',
      body: JSON.stringify(approvalId ? { approvalId } : {}),
    }
  );
