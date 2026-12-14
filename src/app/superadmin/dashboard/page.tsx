'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Activity,
  Building2,
  Check,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  createInstitutionAdmin,
  createSuperadminInstitution,
  deleteInstitutionAdmin,
  deleteSuperadminInstitution,
  getPlatformConfig,
  getSuperadminInstitutionDepartments,
  getSuperadminInstitutionStaff,
  getSuperadminMe,
  getSuperadminOverview,
  listInstitutionAdmins,
  listSuperadminAuditLogs,
  listSuperadminInstitutions,
  logoutSuperadmin,
  SuperadminApiError,
  updateInstitutionAdmin,
  updatePlatformConfig,
  updateSuperadminInstitution,
  type PlatformConfigData,
  type SuperadminAdminAccount,
  type SuperadminAuditEntry,
  type SuperadminInstitution,
  type SuperadminOverviewResponse,
} from '@/lib/superadmin-api';
import { MotionModal } from '@/components/ui/MotionModal';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { ThemeSwitcher } from '@/components/ui/ThemeProvider';
import { useToast } from '@/components/ui/Toast';

type NavTab = 'overview' | 'institutions' | 'config' | 'audit';
type DetailSubTab = 'profile' | 'admins' | 'configs' | 'floor';

const INPUT_CLS =
  'w-full h-10 bg-canvas border border-line rounded-xl px-3 text-xs text-fg placeholder:text-fg-subtle focus:outline-none focus:border-accent transition';

function generateStrongPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
  let out = '';
  for (let i = 0; i < 14; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export default function SuperadminDashboardPage() {
  const router = useRouter();
  const toast = useToast();

  const [authReady, setAuthReady] = useState(false);
  const [actorEmail, setActorEmail] = useState('');
  const [tab, setTab] = useState<NavTab>('overview');

  const [overview, setOverview] = useState<SuperadminOverviewResponse | null>(null);
  const [institutions, setInstitutions] = useState<SuperadminInstitution[]>([]);
  const [platformCfg, setPlatformCfg] = useState<PlatformConfigData | null>(null);
  const [draftCfg, setDraftCfg] = useState<PlatformConfigData | null>(null);
  const [auditLogs, setAuditLogs] = useState<SuperadminAuditEntry[]>([]);
  const [auditFilter, setAuditFilter] = useState('');

  const [search, setSearch] = useState('');
  const [addInstOpen, setAddInstOpen] = useState(false);
  const [newInstName, setNewInstName] = useState('');
  const [newInstSlug, setNewInstSlug] = useState('');
  const [newInstDepts, setNewInstDepts] = useState('Endodontics, Prosthodontics, Periodontics, Orthodontics, Oral Surgery');
  const [creatingInst, setCreatingInst] = useState(false);

  // Institution Detail Sheet
  const [selectedInst, setSelectedInst] = useState<SuperadminInstitution | null>(null);
  const [detailTab, setDetailTab] = useState<DetailSubTab>('profile');
  const [instDepts, setInstDepts] = useState<import('@/lib/protocol').InstitutionDepartment[]>([]);
  const [instStaff, setInstStaff] = useState<import('@/lib/protocol').InstitutionStaffMember[]>([]);
  const [instAdmins, setInstAdmins] = useState<SuperadminAdminAccount[]>([]);
  const [deptInput, setDeptInput] = useState('');
  const [deleteConfirmSlug, setDeleteConfirmSlug] = useState('');

  // Add / Reset Admin state
  const [newAdminName, setNewAdminName] = useState('');
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminRole, setNewAdminRole] = useState('Admin');
  const [newAdminPass, setNewAdminPass] = useState('');
  const [resetTarget, setResetTarget] = useState<SuperadminAdminAccount | null>(null);
  const [resetPass, setResetPass] = useState('');

  const refreshAll = useCallback(async () => {
    try {
      const [ov, instRes, cfgRes, logRes] = await Promise.all([
        getSuperadminOverview(),
        listSuperadminInstitutions(),
        getPlatformConfig(),
        listSuperadminAuditLogs({ limit: 50 }),
      ]);
      setOverview(ov);
      setInstitutions(instRes.institutions);
      setPlatformCfg(cfgRes.config);
      setDraftCfg((prev) => prev ?? cfgRes.config);
      setAuditLogs(logRes.logs);
    } catch (err) {
      if (err instanceof SuperadminApiError && err.status === 401) {
        router.replace('/superadmin');
      }
    }
  }, [router]);

  useEffect(() => {
    let cancelled = false;
    getSuperadminMe()
      .then((me) => {
        if (cancelled) return;
        setActorEmail(me.email);
        setAuthReady(true);
        void refreshAll();
      })
      .catch(() => {
        if (!cancelled) router.replace('/superadmin');
      });
    return () => {
      cancelled = true;
    };
  }, [router, refreshAll]);

  const openInstitution = async (inst: SuperadminInstitution) => {
    setSelectedInst(inst);
    setDetailTab('profile');
    setDeleteConfirmSlug('');
    try {
      const [res, deptsRes, staffRes] = await Promise.all([
        listInstitutionAdmins(inst.id),
        getSuperadminInstitutionDepartments(inst.id).catch(() => ({ departments: [] })),
        getSuperadminInstitutionStaff(inst.id).catch(() => ({ staff: [] })),
      ]);
      setInstAdmins(res.admins);
      setInstDepts(deptsRes.departments || []);
      setInstStaff(staffRes.staff || []);
    } catch {
      setInstAdmins([]);
      setInstDepts([]);
      setInstStaff([]);
    }
  };

  const handleSignOut = async () => {
    await logoutSuperadmin().catch(() => undefined);
    router.replace('/superadmin');
  };

  const handleCreateInstitution = async (e: React.FormEvent) => {
    e.preventDefault();
    const slug = (newInstSlug.trim() || slugify(newInstName)).toLowerCase();
    if (!newInstName.trim() || !slug) return;
    setCreatingInst(true);
    try {
      const departments = newInstDepts
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await createSuperadminInstitution({
        id: slug,
        name: newInstName.trim(),
        shortName: newInstName.trim(),
        departments,
      });
      toast.success('Institution created', `${res.institution.name} (${res.institution.id}) is active.`);
      setAddInstOpen(false);
      setNewInstName('');
      setNewInstSlug('');
      await refreshAll();
    } catch (err) {
      toast.error('Create failed', err instanceof Error ? err.message : 'Unable to create institution.');
    } finally {
      setCreatingInst(false);
    }
  };

  const handlePatchInstitution = async (id: string, patch: Parameters<typeof updateSuperadminInstitution>[1], msg: string) => {
    try {
      const res = await updateSuperadminInstitution(id, patch);
      setSelectedInst((prev) => (prev && prev.id === id ? { ...prev, ...res.institution } : prev));
      toast.success('Updated', msg);
      await refreshAll();
    } catch (err) {
      toast.error('Update failed', err instanceof Error ? err.message : 'Could not update institution.');
    }
  };

  const handleDeleteInstitution = async () => {
    if (!selectedInst || deleteConfirmSlug !== selectedInst.id) return;
    try {
      await deleteSuperadminInstitution(selectedInst.id);
      toast.warning('Institution deleted', `${selectedInst.name} was permanently removed.`);
      setSelectedInst(null);
      await refreshAll();
    } catch (err) {
      toast.error('Delete blocked', err instanceof Error ? err.message : 'Could not delete institution.');
    }
  };

  const handleCreateAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedInst) return;
    try {
      const res = await createInstitutionAdmin(selectedInst.id, {
        fullName: newAdminName.trim(),
        email: newAdminEmail.trim(),
        roleLabel: newAdminRole.trim() || 'Admin',
        password: newAdminPass,
      });
      setInstAdmins((prev) => [...prev, res.admin]);
      setNewAdminName('');
      setNewAdminEmail('');
      setNewAdminPass('');
      toast.success('Admin added', `${res.admin.email} can now sign in to ${selectedInst.name}.`);
      await refreshAll();
    } catch (err) {
      toast.error('Could not add admin', err instanceof Error ? err.message : 'Check fields and try again.');
    }
  };

  const handleAdminAction = async (
    admin: SuperadminAdminAccount,
    patch: Parameters<typeof updateInstitutionAdmin>[1],
    label: string
  ) => {
    try {
      const res = await updateInstitutionAdmin(admin.id, patch);
      setInstAdmins((prev) => prev.map((a) => (a.id === admin.id ? res.admin : a)));
      toast.success('Admin updated', `${admin.email}: ${label}`);
      await refreshAll();
    } catch (err) {
      toast.error('Action failed', err instanceof Error ? err.message : 'Could not update admin.');
    }
  };

  const handleDeleteAdmin = async (admin: SuperadminAdminAccount) => {
    try {
      await deleteInstitutionAdmin(admin.id);
      setInstAdmins((prev) => prev.filter((a) => a.id !== admin.id));
      toast.warning('Admin removed', `${admin.email} was deleted.`);
      await refreshAll();
    } catch (err) {
      toast.error('Delete failed', err instanceof Error ? err.message : 'Could not delete admin.');
    }
  };

  const handleSavePlatformConfig = async () => {
    if (!draftCfg) return;
    try {
      const res = await updatePlatformConfig(draftCfg);
      setPlatformCfg(res.config);
      setDraftCfg(res.config);
      toast.success('Platform config saved', 'New defaults apply immediately.');
      await refreshAll();
    } catch (err) {
      toast.error('Save failed', err instanceof Error ? err.message : 'Could not save platform config.');
    }
  };

  const filteredInstitutions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return institutions;
    return institutions.filter((i) => i.name.toLowerCase().includes(q) || i.id.toLowerCase().includes(q));
  }, [institutions, search]);

  const filteredLogs = useMemo(() => {
    const q = auditFilter.trim().toLowerCase();
    if (!q) return auditLogs;
    return auditLogs.filter(
      (l) =>
        l.action.toLowerCase().includes(q) ||
        l.targetType.toLowerCase().includes(q) ||
        (l.targetId ?? '').toLowerCase().includes(q) ||
        l.actorEmail.toLowerCase().includes(q)
    );
  }, [auditLogs, auditFilter]);

  if (!authReady) {
    return (
      <div className="flex-1 flex flex-col bg-canvas">
        <div className="h-14 border-b border-line/70 px-6 flex items-center justify-between">
          <div className="h-5 w-48 bg-elevated rounded animate-pulse" />
          <div className="h-7 w-28 bg-elevated rounded-full animate-pulse" />
        </div>
        <div className="p-6 grid grid-cols-1 sm:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-24 rounded-2xl bg-elevated animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col bg-canvas overflow-hidden">
      {/* Slim 56px Superadmin Header */}
      <header className="h-14 shrink-0 border-b border-line/70 px-4 sm:px-6 flex items-center justify-between gap-3 bg-canvas">
        <div className="flex items-center gap-3 min-w-0">
          <BrandLogo size="sm" compact />
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-accent-soft text-accent-soft-fg border border-accent/30 whitespace-nowrap shrink-0">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden />
            <span>Superadmin Console</span>
          </span>
          <span className="hidden md:inline text-xs text-fg-muted truncate">{actorEmail}</span>
        </div>

        <nav className="flex items-center gap-1 bg-elevated p-1 rounded-xl border border-line" aria-label="Superadmin sections">
          {(
            [
              { id: 'overview', label: 'Overview', icon: Activity },
              { id: 'institutions', label: 'Institutions & Admins', icon: Building2 },
              { id: 'config', label: 'Platform Config', icon: Settings },
              { id: 'audit', label: 'Audit Logs', icon: ScrollText },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
                  active ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden />
                <span className="hidden sm:inline">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void refreshAll()}
            aria-label="Refresh data"
            className="h-8 w-8 rounded-lg bg-elevated hover:bg-sunken border border-line text-fg-muted hover:text-fg inline-flex items-center justify-center transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden />
          </button>
          <ThemeSwitcher />
          <button
            type="button"
            onClick={handleSignOut}
            className="h-8 px-3 rounded-lg bg-elevated hover:bg-sunken border border-line text-xs font-semibold text-fg-muted hover:text-fg inline-flex items-center gap-1.5 transition cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto p-4 sm:p-6 max-w-[1280px] w-full mx-auto space-y-6">
        {/* TAB 1: OVERVIEW */}
        {tab === 'overview' && overview && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                { label: 'Active Institutions', value: overview.kpis.activeInstitutions, sub: `${overview.kpis.suspendedInstitutions} suspended` },
                { label: 'Live Chairs Now', value: overview.kpis.liveChairsNow, sub: 'Across all colleges' },
                { label: 'Active Monitors', value: overview.kpis.activeMonitors, sub: 'CCTV wall + inspectors' },
                { label: 'Sessions (7d)', value: overview.kpis.sessionsLast7d, sub: 'Completed institutional' },
              ].map((kpi) => (
                <div key={kpi.label} className="rounded-2xl bg-surface border border-line p-4 space-y-1">
                  <p className="text-xs font-medium text-fg-muted">{kpi.label}</p>
                  <p className="font-display text-3xl font-bold text-fg clinical-nums">{kpi.value}</p>
                  <p className="text-[11px] text-fg-subtle">{kpi.sub}</p>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <section className="rounded-2xl bg-surface border border-line p-5 space-y-3">
                <h2 className="text-sm font-semibold text-fg">Institution Live Breakdown</h2>
                <div className="divide-y divide-line/60">
                  {overview.perInstitution.map((item) => (
                    <div key={item.id} className="py-2.5 flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-fg">{item.name}</span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                            item.status === 'active'
                              ? 'bg-success-soft text-success border-success/30'
                              : 'bg-danger-soft text-danger border-danger/30'
                          }`}
                        >
                          {item.status}
                        </span>
                      </div>
                      <span className="font-mono clinical-nums text-fg-muted">{item.liveChairs} live</span>
                    </div>
                  ))}
                </div>
              </section>

              <section className="rounded-2xl bg-surface border border-line p-5 space-y-3">
                <h2 className="text-sm font-semibold text-fg">Recent Completed Sessions</h2>
                {overview.recentSessions.length === 0 ? (
                  <p className="text-xs text-fg-muted py-4">No completed institutional sessions recorded yet.</p>
                ) : (
                  <div className="divide-y divide-line/60">
                    {overview.recentSessions.map((s) => (
                      <div key={s.id} className="py-2.5 flex items-center justify-between text-xs">
                        <div>
                          <span className="font-mono font-semibold text-fg clinical-nums">{s.roomId}</span>
                          <span className="text-fg-muted ml-2">{s.institutionId}</span>
                          {s.departmentLabel && <span className="text-fg-subtle ml-1.5">· {s.departmentLabel}</span>}
                        </div>
                        <span className="font-mono clinical-nums text-fg-muted">
                          {Math.floor(s.durationSec / 60)}m {s.durationSec % 60}s · {s.snapshotCount}s
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}

        {/* TAB 2: INSTITUTIONS & ADMINS */}
        {tab === 'institutions' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative w-full sm:w-72">
                <Search className="w-3.5 h-3.5 text-fg-subtle absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search institution name or slug..."
                  className="w-full h-10 pl-8 pr-3 rounded-xl bg-surface border border-line text-xs text-fg placeholder:text-fg-subtle focus:outline-none focus:border-accent"
                />
              </div>
              <button
                type="button"
                onClick={() => setAddInstOpen(true)}
                className="h-10 px-4 rounded-xl bg-accent hover:bg-accent-hover text-accent-fg text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
              >
                <Plus className="w-4 h-4" aria-hidden />
                <span>Add Institution</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filteredInstitutions.map((inst) => (
                <button
                  key={inst.id}
                  type="button"
                  onClick={() => void openInstitution(inst)}
                  className="text-left rounded-2xl bg-surface border border-line hover:border-accent/60 p-4 space-y-3 transition cursor-pointer"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="font-display text-base font-semibold text-fg truncate">{inst.name}</h3>
                      <p className="font-mono text-xs text-fg-subtle">{inst.id}</p>
                    </div>
                    <span
                      className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                        inst.status === 'active'
                          ? 'bg-success-soft text-success border-success/30'
                          : 'bg-danger-soft text-danger border-danger/30'
                      }`}
                    >
                      {inst.status === 'active' ? 'Active' : 'Suspended'}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-xs text-fg-muted pt-2 border-t border-line/60">
                    <span className="inline-flex items-center gap-1">
                      <Users className="w-3.5 h-3.5" aria-hidden />
                      {inst.adminCount ?? 0} admin{(inst.adminCount ?? 0) === 1 ? '' : 's'}
                    </span>
                    <span className="font-mono clinical-nums">{inst.liveChairs ?? 0} live chairs</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* TAB 3: PLATFORM CONFIG */}
        {tab === 'config' && draftCfg && platformCfg && (
          <div className="max-w-2xl rounded-2xl bg-surface border border-line p-6 space-y-5">
            <div>
              <h2 className="font-display text-lg font-semibold text-fg">Global Dynamic Platform Defaults</h2>
              <p className="text-xs text-fg-muted mt-0.5">
                Stored in Neon <code className="font-mono">platform_config</code>. Secrets remain strictly in server environment variables.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-fg-muted mb-1">Default CCTV Preview Interval (sec)</label>
                <input
                  type="number"
                  min={4}
                  max={15}
                  step={0.5}
                  value={draftCfg.cctvPreviewIntervalSec}
                  onChange={(e) => setDraftCfg({ ...draftCfg, cctvPreviewIntervalSec: Number(e.target.value) })}
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-fg-muted mb-1">Default Max Concurrent Observers</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={draftCfg.maxConcurrentObservers}
                  onChange={(e) => setDraftCfg({ ...draftCfg, maxConcurrentObservers: Number(e.target.value) })}
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-fg-muted mb-1">Default Max Active Chairs</label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={draftCfg.maxActiveRooms}
                  onChange={(e) => setDraftCfg({ ...draftCfg, maxActiveRooms: Number(e.target.value) })}
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-fg-muted mb-1">Maintenance Notice</label>
                <input
                  type="text"
                  maxLength={500}
                  value={draftCfg.maintenanceNotice}
                  onChange={(e) => setDraftCfg({ ...draftCfg, maintenanceNotice: e.target.value })}
                  placeholder="Optional banner message"
                  className={INPUT_CLS}
                />
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-line/60 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draftCfg.defaultObserverAudioAllowed}
                  onChange={(e) => setDraftCfg({ ...draftCfg, defaultObserverAudioAllowed: e.target.checked })}
                />
                <span>Allow observer audio by default</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draftCfg.allowNormalMode}
                  onChange={(e) => setDraftCfg({ ...draftCfg, allowNormalMode: e.target.checked })}
                />
                <span>Allow Normal Mode (/)</span>
              </label>
            </div>

            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => void handleSavePlatformConfig()}
                className="h-10 px-4 rounded-xl bg-accent hover:bg-accent-hover text-accent-fg text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
              >
                <Check className="w-4 h-4" aria-hidden />
                <span>Save Defaults</span>
              </button>
              <button
                type="button"
                onClick={() => setDraftCfg(platformCfg)}
                className="h-10 px-4 rounded-xl bg-elevated hover:bg-sunken border border-line text-xs font-semibold text-fg-muted hover:text-fg transition cursor-pointer"
              >
                Undo
              </button>
            </div>
          </div>
        )}

        {/* TAB 4: AUDIT LOGS */}
        {tab === 'audit' && (
          <div className="space-y-4">
            <div className="relative w-full sm:w-80">
              <Search className="w-3.5 h-3.5 text-fg-subtle absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden />
              <input
                type="search"
                value={auditFilter}
                onChange={(e) => setAuditFilter(e.target.value)}
                placeholder="Filter by action, target, or actor..."
                className="w-full h-10 pl-8 pr-3 rounded-xl bg-surface border border-line text-xs text-fg placeholder:text-fg-subtle focus:outline-none focus:border-accent"
              />
            </div>

            <div className="rounded-2xl bg-surface border border-line overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-elevated border-b border-line text-fg-muted">
                    <tr>
                      <th className="py-2.5 px-4 font-semibold">Timestamp</th>
                      <th className="py-2.5 px-4 font-semibold">Action</th>
                      <th className="py-2.5 px-4 font-semibold">Target</th>
                      <th className="py-2.5 px-4 font-semibold">Actor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/60">
                    {filteredLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-elevated/40">
                        <td className="py-2.5 px-4 font-mono clinical-nums text-fg-muted whitespace-nowrap">
                          {new Date(log.createdAt).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-4 font-mono font-semibold text-fg">{log.action}</td>
                        <td className="py-2.5 px-4 text-fg-muted">
                          {log.targetType}
                          {log.targetId ? ` · ${log.targetId}` : ''}
                        </td>
                        <td className="py-2.5 px-4 text-fg-muted">{log.actorEmail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Add Institution Modal */}
      <MotionModal isOpen={addInstOpen} onBackdropClick={() => setAddInstOpen(false)} className="w-full max-w-md rounded-2xl bg-surface border border-line p-5 shadow-2xl space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold text-fg">Add Institution</h2>
          <button type="button" onClick={() => setAddInstOpen(false)} aria-label="Close" className="p-1.5 rounded-lg text-fg-muted hover:text-fg transition-all duration-150 active:scale-[0.97] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <form onSubmit={handleCreateInstitution} className="space-y-3">
          <div>
            <label htmlFor="new-inst-name" className="block text-xs font-medium text-fg-muted mb-1">
              Institution Name
            </label>
            <input
              id="new-inst-name"
              type="text"
              required
              value={newInstName}
              onChange={(e) => {
                setNewInstName(e.target.value);
                if (!newInstSlug) setNewInstSlug(slugify(e.target.value));
              }}
              placeholder="e.g. Saveetha Dental College"
              className={INPUT_CLS}
            />
          </div>
          <div>
            <label htmlFor="new-inst-slug" className="block text-xs font-medium text-fg-muted mb-1">
              URL Slug ID
            </label>
            <input
              id="new-inst-slug"
              type="text"
              required
              value={newInstSlug}
              onChange={(e) => setNewInstSlug(e.target.value.toLowerCase())}
              placeholder="saveetha-dental"
              className={`${INPUT_CLS} font-mono`}
            />
          </div>
          <div>
            <label htmlFor="new-inst-depts" className="block text-xs font-medium text-fg-muted mb-1">
              Preset Departments (comma-separated)
            </label>
            <textarea
              id="new-inst-depts"
              rows={2}
              value={newInstDepts}
              onChange={(e) => setNewInstDepts(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-canvas border border-line text-sm text-fg focus:outline-none focus:border-accent resize-none"
            />
          </div>
          <div className="flex items-center justify-between gap-3 pt-1">
            <button
              type="button"
              onClick={() => setAddInstOpen(false)}
              className="h-10 px-4 rounded-xl bg-elevated hover:bg-sunken border border-line text-fg text-xs font-semibold transition-all duration-150 active:scale-[0.97] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creatingInst}
              className="h-10 px-5 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-accent-fg text-xs font-semibold transition-all duration-150 active:scale-[0.97] cursor-pointer"
            >
              {creatingInst ? 'Creating...' : 'Create Institution'}
            </button>
          </div>
        </form>
      </MotionModal>

      {/* Institution Detail Sheet Modal */}
      <MotionModal
        isOpen={Boolean(selectedInst)}
        onBackdropClick={() => setSelectedInst(null)}
        className="w-full max-w-3xl max-h-[88vh] rounded-2xl bg-surface border border-line shadow-2xl flex flex-col overflow-hidden"
      >
        {selectedInst && (
          <>
            <div className="px-5 py-4 border-b border-line flex items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="font-display text-lg font-semibold text-fg">{selectedInst.name}</h2>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                      selectedInst.status === 'active'
                        ? 'bg-success-soft text-success border-success/30'
                        : 'bg-danger-soft text-danger border-danger/30'
                    }`}
                  >
                    {selectedInst.status}
                  </span>
                </div>
                <p className="font-mono text-xs text-fg-subtle">{selectedInst.id}</p>
              </div>
              <button type="button" onClick={() => setSelectedInst(null)} aria-label="Close detail" className="p-1.5 rounded-lg text-fg-muted hover:text-fg">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 py-2 border-b border-line bg-elevated/50 flex items-center gap-1">
              {(
                [
                  { id: 'profile', label: 'Profile & Departments' },
                  { id: 'admins', label: `Admin Accounts (${instAdmins.length})` },
                  { id: 'floor', label: `Floor Staff (${instStaff.length})` },
                  { id: 'configs', label: 'Clinical Configs' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setDetailTab(t.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    detailTab === t.id ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {detailTab === 'floor' && (
                <div className="space-y-5">
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-muted mb-2">
                      Departments ({instDepts.length})
                    </h3>
                    <div className="space-y-1.5">
                      {instDepts.map((d) => (
                        <div key={d.id} className="p-2.5 rounded-xl bg-elevated border border-line flex items-center justify-between text-xs">
                          <span className="font-semibold text-fg">{d.name}</span>
                          <span className="text-fg-muted">{d.chairCount} chairs · {d.status}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-muted mb-2">
                      Senior Staff ({instStaff.length})
                    </h3>
                    <div className="space-y-1.5">
                      {instStaff.map((s) => (
                        <div key={s.id} className="p-2.5 rounded-xl bg-elevated border border-line flex items-center justify-between text-xs">
                          <div>
                            <p className="font-semibold text-fg">{s.fullName} ({s.designation})</p>
                            <p className="text-fg-muted">{s.email}</p>
                          </div>
                          <span className="text-fg-muted">{s.status}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {detailTab === 'profile' && (
                <div className="space-y-5">
                  <div className="flex items-center justify-between p-3.5 rounded-xl bg-elevated border border-line">
                    <div>
                      <p className="text-xs font-semibold text-fg">
                        {selectedInst.status === 'active' ? 'Institution is Active' : 'Institution is Suspended'}
                      </p>
                      <p className="text-[11px] text-fg-muted">
                        Suspending immediately blocks new rooms, admin sign-ins, and disconnects active monitors.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void handlePatchInstitution(
                          selectedInst.id,
                          { status: selectedInst.status === 'active' ? 'suspended' : 'active' },
                          selectedInst.status === 'active' ? 'Institution suspended.' : 'Institution re-activated.'
                        )
                      }
                      className={`h-9 px-3.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                        selectedInst.status === 'active'
                          ? 'bg-warning-soft text-warning border-warning/40'
                          : 'bg-success-soft text-success border-success/40'
                      }`}
                    >
                      {selectedInst.status === 'active' ? 'Suspend Institution' : 'Activate Institution'}
                    </button>
                  </div>

                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-fg-muted">Departments</label>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedInst.departments.map((d) => (
                        <span key={d} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-elevated border border-line text-xs">
                          <span>{d}</span>
                          <button
                            type="button"
                            onClick={() =>
                              void handlePatchInstitution(
                                selectedInst.id,
                                { departments: selectedInst.departments.filter((x) => x !== d) },
                                `Removed ${d}`
                              )
                            }
                            aria-label={`Remove ${d}`}
                            className="text-fg-subtle hover:text-danger cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                    <div className="flex gap-2 pt-1">
                      <input
                        type="text"
                        value={deptInput}
                        onChange={(e) => setDeptInput(e.target.value)}
                        placeholder="Add department..."
                        className={INPUT_CLS}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const v = deptInput.trim();
                          if (!v || selectedInst.departments.includes(v)) return;
                          setDeptInput('');
                          void handlePatchInstitution(selectedInst.id, { departments: [...selectedInst.departments, v] }, `Added ${v}`);
                        }}
                        className="h-10 px-4 rounded-xl bg-elevated hover:bg-sunken border border-line text-xs font-semibold shrink-0 cursor-pointer"
                      >
                        Add
                      </button>
                    </div>
                  </div>

                  <div className="pt-4 border-t border-line/60 space-y-2">
                    <p className="text-xs font-semibold text-danger">Danger Zone — Permanent Delete</p>
                    <p className="text-[11px] text-fg-muted">
                      Type <code className="font-mono font-semibold">{selectedInst.id}</code> to confirm permanent deletion (blocked if live chairs are active).
                    </p>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={deleteConfirmSlug}
                        onChange={(e) => setDeleteConfirmSlug(e.target.value)}
                        placeholder={selectedInst.id}
                        className={`${INPUT_CLS} font-mono`}
                      />
                      <button
                        type="button"
                        disabled={deleteConfirmSlug !== selectedInst.id}
                        onClick={() => void handleDeleteInstitution()}
                        className="h-10 px-4 rounded-xl bg-danger-soft disabled:opacity-40 text-danger border border-danger/40 text-xs font-semibold shrink-0 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {detailTab === 'admins' && (
                <div className="space-y-5">
                  <form onSubmit={handleCreateAdmin} className="p-4 rounded-xl bg-elevated border border-line space-y-3">
                    <p className="text-xs font-semibold text-fg flex items-center gap-1.5">
                      <UserPlus className="w-3.5 h-3.5 text-accent" aria-hidden />
                      <span>Add Admin Account</span>
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <input
                        type="text"
                        required
                        value={newAdminName}
                        onChange={(e) => setNewAdminName(e.target.value)}
                        placeholder="Full name (e.g. Dr. Dean)"
                        className={INPUT_CLS}
                      />
                      <input
                        type="email"
                        required
                        value={newAdminEmail}
                        onChange={(e) => setNewAdminEmail(e.target.value)}
                        placeholder="Email (e.g. dean@college.edu)"
                        className={INPUT_CLS}
                      />
                      <input
                        type="text"
                        value={newAdminRole}
                        onChange={(e) => setNewAdminRole(e.target.value)}
                        placeholder="Role (Dean, HOD, Admin)"
                        className={INPUT_CLS}
                      />
                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          required
                          minLength={10}
                          value={newAdminPass}
                          onChange={(e) => setNewAdminPass(e.target.value)}
                          placeholder="Password (min 10 chars)"
                          className={INPUT_CLS}
                        />
                        <button
                          type="button"
                          onClick={() => setNewAdminPass(generateStrongPassword())}
                          title="Generate strong password"
                          className="h-10 px-2.5 rounded-xl bg-surface border border-line text-xs font-semibold shrink-0 cursor-pointer"
                        >
                          Gen
                        </button>
                      </div>
                    </div>
                    <button
                      type="submit"
                      className="h-9 px-4 rounded-xl bg-accent hover:bg-accent-hover text-accent-fg text-xs font-semibold cursor-pointer"
                    >
                      Create Admin
                    </button>
                  </form>

                  <div className="divide-y divide-line/60 border border-line rounded-xl overflow-hidden">
                    {instAdmins.map((admin) => (
                      <div key={admin.id} className="p-3.5 flex flex-wrap items-center justify-between gap-2 bg-surface">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-fg">{admin.fullName}</span>
                            <span className="px-2 py-0.5 rounded-full bg-elevated border border-line text-[10px] font-medium text-fg-muted">
                              {admin.roleLabel}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                admin.status === 'active' ? 'bg-success-soft text-success' : 'bg-danger-soft text-danger'
                              }`}
                            >
                              {admin.status}
                            </span>
                          </div>
                          <p className="text-xs text-fg-muted font-mono">{admin.email}</p>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setResetTarget(admin);
                              setResetPass('');
                            }}
                            className="h-8 px-2.5 rounded-lg bg-elevated hover:bg-sunken border border-line text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <KeyRound className="w-3 h-3" aria-hidden />
                            <span>Reset Password</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleAdminAction(admin, { forceSignOut: true }, 'forced sign-out')}
                            className="h-8 px-2.5 rounded-lg bg-elevated hover:bg-sunken border border-line text-[11px] font-semibold cursor-pointer"
                          >
                            Force Sign Out
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleAdminAction(
                                admin,
                                { status: admin.status === 'active' ? 'disabled' : 'active' },
                                admin.status === 'active' ? 'disabled' : 'enabled'
                              )
                            }
                            className="h-8 px-2.5 rounded-lg bg-elevated hover:bg-sunken border border-line text-[11px] font-semibold cursor-pointer"
                          >
                            {admin.status === 'active' ? 'Disable' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteAdmin(admin)}
                            aria-label={`Delete ${admin.email}`}
                            className="h-8 px-2 rounded-lg bg-danger-soft text-danger border border-danger/30 text-[11px] font-semibold cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {resetTarget && (
                    <div className="p-3.5 rounded-xl bg-elevated border border-accent/40 flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-fg">New password for {resetTarget.email}:</span>
                      <input
                        type="text"
                        minLength={10}
                        value={resetPass}
                        onChange={(e) => setResetPass(e.target.value)}
                        placeholder="Min 10 characters"
                        className="h-9 px-3 rounded-lg bg-canvas border border-line text-xs flex-1 min-w-[180px]"
                      />
                      <button
                        type="button"
                        disabled={resetPass.length < 10}
                        onClick={() => {
                          const target = resetTarget;
                          setResetTarget(null);
                          void handleAdminAction(target, { password: resetPass }, 'password reset');
                        }}
                        className="h-9 px-3 rounded-lg bg-accent text-accent-fg text-xs font-semibold disabled:opacity-40 cursor-pointer"
                      >
                        Apply Reset
                      </button>
                      <button type="button" onClick={() => setResetTarget(null)} className="h-9 px-2 text-xs text-fg-muted cursor-pointer">
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              )}

              {detailTab === 'configs' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-fg-muted mb-1">Max Active Chairs</label>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        value={selectedInst.settings.maxActiveRooms}
                        onChange={(e) =>
                          setSelectedInst({
                            ...selectedInst,
                            settings: { ...selectedInst.settings, maxActiveRooms: Number(e.target.value) },
                          })
                        }
                        className={INPUT_CLS}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-fg-muted mb-1">Max Concurrent Observers</label>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={selectedInst.settings.maxConcurrentObservers}
                        onChange={(e) =>
                          setSelectedInst({
                            ...selectedInst,
                            settings: { ...selectedInst.settings, maxConcurrentObservers: Number(e.target.value) },
                          })
                        }
                        className={INPUT_CLS}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-fg-muted mb-1">
                        CCTV Preview Interval ({selectedInst.settings.cctvPreviewIntervalSec}s)
                      </label>
                      <input
                        type="range"
                        min={4}
                        max={15}
                        step={0.5}
                        value={selectedInst.settings.cctvPreviewIntervalSec}
                        onChange={(e) =>
                          setSelectedInst({
                            ...selectedInst,
                            settings: { ...selectedInst.settings, cctvPreviewIntervalSec: Number(e.target.value) },
                          })
                        }
                        className="w-full"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-line/60 text-xs">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedInst.settings.cctvPreviewEnabled}
                        onChange={(e) =>
                          setSelectedInst({
                            ...selectedInst,
                            settings: { ...selectedInst.settings, cctvPreviewEnabled: e.target.checked },
                          })
                        }
                      />
                      <span>Enable CCTV Wall Previews</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedInst.settings.observerAudioAllowed}
                        onChange={(e) =>
                          setSelectedInst({
                            ...selectedInst,
                            settings: { ...selectedInst.settings, observerAudioAllowed: e.target.checked },
                          })
                        }
                      />
                      <span>Allow Observer Audio</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedInst.settings.features.mobileCompanion}
                        onChange={(e) =>
                          setSelectedInst({
                            ...selectedInst,
                            settings: {
                              ...selectedInst.settings,
                              features: { ...selectedInst.settings.features, mobileCompanion: e.target.checked },
                            },
                          })
                        }
                      />
                      <span>Mobile Companion Feature</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedInst.settings.features.localRecording}
                        onChange={(e) =>
                          setSelectedInst({
                            ...selectedInst,
                            settings: {
                              ...selectedInst.settings,
                              features: { ...selectedInst.settings.features, localRecording: e.target.checked },
                            },
                          })
                        }
                      />
                      <span>Local Recording Feature</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedInst.settings.features.freezeStudio}
                        onChange={(e) =>
                          setSelectedInst({
                            ...selectedInst,
                            settings: {
                              ...selectedInst.settings,
                              features: { ...selectedInst.settings.features, freezeStudio: e.target.checked },
                            },
                          })
                        }
                      />
                      <span>Freeze &amp; Annotate Studio</span>
                    </label>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      void handlePatchInstitution(selectedInst.id, { settings: selectedInst.settings }, 'Clinical configs saved.')
                    }
                    className="h-10 px-4 rounded-xl bg-accent hover:bg-accent-hover text-accent-fg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <ShieldCheck className="w-4 h-4" aria-hidden />
                    <span>Save Clinical Configs</span>
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </MotionModal>
    </div>
  );
}
