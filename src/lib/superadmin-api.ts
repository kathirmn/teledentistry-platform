/**
 * Typed fetch wrappers for /superadmin and /superadmin/dashboard.
 * All requests send HttpOnly session cookies via credentials: 'same-origin'.
 */

export interface InstitutionSettings {
  maxActiveRooms: number;
  maxConcurrentObservers: number;
  cctvPreviewEnabled: boolean;
  cctvPreviewIntervalSec: number;
  observerAudioAllowed: boolean;
  features: {
    mobileCompanion: boolean;
    localRecording: boolean;
    freezeStudio: boolean;
  };
}

export interface SuperadminInstitution {
  id: string;
  name: string;
  shortName: string;
  status: 'active' | 'suspended';
  departments: string[];
  settings: InstitutionSettings;
  createdAt: number;
  updatedAt: number;
  adminCount?: number;
  liveChairs?: number;
}

export interface SuperadminAdminAccount {
  id: string;
  institutionId: string;
  fullName: string;
  email: string;
  roleLabel: string;
  status: 'active' | 'disabled';
  tokenVersion: number;
  lastLoginAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface PlatformConfigData {
  cctvPreviewIntervalSec: number;
  maxConcurrentObservers: number;
  maxActiveRooms: number;
  defaultObserverAudioAllowed: boolean;
  allowNormalMode: boolean;
  maintenanceNotice: string;
  defaultFeatures: {
    mobileCompanion: boolean;
    localRecording: boolean;
    freezeStudio: boolean;
  };
}

export interface SuperadminOverviewResponse {
  kpis: {
    totalInstitutions: number;
    activeInstitutions: number;
    suspendedInstitutions: number;
    liveChairsNow: number;
    activeMonitors: number;
    sessionsLast7d: number;
  };
  perInstitution: Array<{ id: string; name: string; status: 'active' | 'suspended'; liveChairs: number }>;
  recentSessions: Array<{
    id: number;
    roomId: string;
    institutionId: string;
    departmentLabel: string | null;
    endedAt: number;
    durationSec: number;
    specialistJoined: boolean;
    snapshotCount: number;
    worstNetworkStage: string;
  }>;
}

export interface SuperadminAuditEntry {
  id: number;
  actorEmail: string;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: Record<string, unknown>;
  createdAt: number;
}

export class SuperadminApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'SuperadminApiError';
  }
}

async function saRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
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
    throw new SuperadminApiError(res.status, err?.code ?? `HTTP_${res.status}`, err?.message ?? res.statusText ?? 'Request failed');
  }
  return data as T;
}

export const loginSuperadmin = (body: { email: string; password: string }) =>
  saRequest<{ email: string; role: 'superadmin'; expiresAt: number }>('/api/superadmin/login', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const logoutSuperadmin = () => saRequest<{ ok: true }>('/api/superadmin/logout', { method: 'POST', body: '{}' });

export const getSuperadminMe = () => saRequest<{ email: string; role: 'superadmin' }>('/api/superadmin/me');

export const getSuperadminOverview = () => saRequest<SuperadminOverviewResponse>('/api/superadmin/overview');

export const listSuperadminInstitutions = () =>
  saRequest<{ institutions: SuperadminInstitution[] }>('/api/superadmin/institutions');

export const createSuperadminInstitution = (body: {
  id: string;
  name: string;
  shortName?: string;
  departments?: string[];
  settings?: Partial<InstitutionSettings>;
}) =>
  saRequest<{ institution: SuperadminInstitution }>('/api/superadmin/institutions', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const updateSuperadminInstitution = (
  id: string,
  patch: Partial<{
    name: string;
    shortName: string;
    status: 'active' | 'suspended';
    departments: string[];
    settings: Partial<InstitutionSettings>;
  }>
) =>
  saRequest<{ institution: SuperadminInstitution }>(`/api/superadmin/institutions/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

export const deleteSuperadminInstitution = (id: string) =>
  saRequest<{ ok: true }>(`/api/superadmin/institutions/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const listInstitutionAdmins = (institutionId: string) =>
  saRequest<{ admins: SuperadminAdminAccount[] }>(`/api/superadmin/institutions/${encodeURIComponent(institutionId)}/admins`);

export const createInstitutionAdmin = (
  institutionId: string,
  body: { fullName: string; email: string; roleLabel: string; password: string }
) =>
  saRequest<{ admin: SuperadminAdminAccount }>(`/api/superadmin/institutions/${encodeURIComponent(institutionId)}/admins`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const updateInstitutionAdmin = (
  adminId: string,
  patch: Partial<{
    fullName: string;
    roleLabel: string;
    status: 'active' | 'disabled';
    password: string;
    forceSignOut: boolean;
  }>
) =>
  saRequest<{ admin: SuperadminAdminAccount }>(`/api/superadmin/admins/${encodeURIComponent(adminId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

export const deleteInstitutionAdmin = (adminId: string) =>
  saRequest<{ ok: true }>(`/api/superadmin/admins/${encodeURIComponent(adminId)}`, { method: 'DELETE' });

export const getPlatformConfig = () => saRequest<{ config: PlatformConfigData }>('/api/superadmin/config');

export const updatePlatformConfig = (patch: Partial<PlatformConfigData>) =>
  saRequest<{ config: PlatformConfigData }>('/api/superadmin/config', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

export const listSuperadminAuditLogs = (params?: { action?: string; targetType?: string; limit?: number; offset?: number }) => {
  const qs = new URLSearchParams();
  if (params?.action) qs.set('action', params.action);
  if (params?.targetType) qs.set('targetType', params.targetType);
  if (params?.limit) qs.set('limit', String(params.limit));
  if (params?.offset) qs.set('offset', String(params.offset));
  const q = qs.toString();
  return saRequest<{ total: number; logs: SuperadminAuditEntry[] }>(`/api/superadmin/audit-logs${q ? `?${q}` : ''}`);
};

export const getSuperadminInstitutionDepartments = (institutionId: string) =>
  saRequest<{ departments: import('@/lib/protocol').InstitutionDepartment[] }>(
    `/api/superadmin/institutions/${encodeURIComponent(institutionId)}/departments`
  );

export const getSuperadminInstitutionStaff = (institutionId: string) =>
  saRequest<{ staff: import('@/lib/protocol').InstitutionStaffMember[] }>(
    `/api/superadmin/institutions/${encodeURIComponent(institutionId)}/staff`
  );
