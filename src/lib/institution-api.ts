/**
 * Typed fetch helpers for /institution/admin and /institution/admin/dashboard.
 * All requests send HttpOnly session cookies via credentials: 'same-origin'.
 */
import type {
  FloorPolicies,
  IceServersResponse,
  InstitutionDepartment,
  InstitutionLoginRequest,
  InstitutionRoomsResponse,
  InstitutionSessionResponse,
  InstitutionStaffMember,
  LiveKitTokenResponse,
  PublicInstitution,
} from '@/lib/protocol';

export class InstitutionApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'InstitutionApiError';
  }
}

async function instRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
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
    throw new InstitutionApiError(res.status, err?.code ?? `HTTP_${res.status}`, err?.message ?? res.statusText ?? 'Request failed');
  }
  return data as T;
}

export const getPublicInstitutions = () =>
  instRequest<{ institutions: PublicInstitution[] }>('/api/institutions', { method: 'GET' });

export const loginInstitutionAdmin = (body: InstitutionLoginRequest) =>
  instRequest<InstitutionSessionResponse>('/api/institution/login', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const logoutInstitutionAdmin = () =>
  instRequest<{ ok: true }>('/api/institution/logout', { method: 'POST', body: '{}' });

export const getInstitutionMe = () =>
  instRequest<InstitutionSessionResponse>('/api/institution/me', { method: 'GET' });

export const getInstitutionRooms = () =>
  instRequest<InstitutionRoomsResponse>('/api/institution/rooms', { method: 'GET' });

export const getInstitutionIceServers = () =>
  instRequest<IceServersResponse>('/api/institution/ice-servers', { method: 'GET' });

export const getInstitutionLiveKitToken = (roomId: string) =>
  instRequest<LiveKitTokenResponse>(`/api/institution/rooms/${encodeURIComponent(roomId)}/livekit-token`, {
    method: 'POST',
    body: '{}',
  });

// ---- Institution Admin Governance (Departments, Senior Staff, Floor Policies) ----
export const getAdminDepartments = () =>
  instRequest<{ departments: InstitutionDepartment[] }>('/api/institution/admin/departments', { method: 'GET' });

export const createAdminDepartment = (body: { name: string; code?: string | null; chairCount?: number; checkpoints?: string[] }) =>
  instRequest<{ department: InstitutionDepartment }>('/api/institution/admin/departments', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const updateAdminDepartment = (
  deptId: string,
  patch: Partial<{ name: string; code: string | null; chairCount: number; checkpoints: string[]; status: 'active' | 'archived' }>
) =>
  instRequest<{ department: InstitutionDepartment }>(`/api/institution/admin/departments/${encodeURIComponent(deptId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

export const deleteAdminDepartment = (deptId: string) =>
  instRequest<{ ok: true }>(`/api/institution/admin/departments/${encodeURIComponent(deptId)}`, {
    method: 'DELETE',
  });

export const getAdminStaff = () =>
  instRequest<{ staff: InstitutionStaffMember[] }>('/api/institution/admin/staff', { method: 'GET' });

export const createAdminStaff = (body: {
  fullName: string;
  email: string;
  designation?: string;
  password: string;
  departmentIds: string[];
  primaryDepartmentId?: string | null;
  canViewAllDepartments?: boolean | null;
  maxGridChairs?: number;
}) =>
  instRequest<{ staff: InstitutionStaffMember }>('/api/institution/admin/staff', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const updateAdminStaff = (
  staffId: string,
  patch: Partial<{
    fullName: string;
    designation: string;
    status: 'active' | 'disabled';
    password: string;
    departmentIds: string[];
    primaryDepartmentId: string | null;
    canViewAllDepartments: boolean | null;
    maxGridChairs: number;
    forceSignOut: boolean;
  }>
) =>
  instRequest<{ staff: InstitutionStaffMember }>(`/api/institution/admin/staff/${encodeURIComponent(staffId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

export const deleteAdminStaff = (staffId: string) =>
  instRequest<{ ok: true }>(`/api/institution/admin/staff/${encodeURIComponent(staffId)}`, {
    method: 'DELETE',
  });

export const getAdminPolicies = () =>
  instRequest<{ policies: FloorPolicies }>('/api/institution/admin/policies', { method: 'GET' });

export const updateAdminPolicies = (patch: Partial<FloorPolicies>) =>
  instRequest<{ policies: FloorPolicies }>('/api/institution/admin/policies', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
