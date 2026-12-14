'use client';

import React, { useState } from 'react';
import { Archive, Check, KeyRound, LogOut, Plus, Save, Trash2, UserPlus } from 'lucide-react';
import type { FloorPolicies, InstitutionDepartment, InstitutionStaffMember } from '@/lib/protocol';
import {
  createAdminDepartment,
  createAdminStaff,
  deleteAdminDepartment,
  deleteAdminStaff,
  updateAdminDepartment,
  updateAdminPolicies,
  updateAdminStaff,
} from '@/lib/institution-api';
import { useToast } from '@/components/ui/Toast';

export function DepartmentsTab({
  departments,
  onReload,
}: {
  departments: InstitutionDepartment[];
  onReload: () => Promise<void>;
}) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [chairCount, setChairCount] = useState(20);
  const [checkpointsText, setCheckpointsText] = useState('Caries Check, Access Opening, Prep Margin, Restoration, Final Sign-Off, Urgent');
  const [busy, setBusy] = useState(false);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      const checkpoints = checkpointsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await createAdminDepartment({ name: name.trim(), code: code.trim() || null, chairCount, checkpoints });
      setName('');
      setCode('');
      await onReload();
      toast.success('Department created');
    } catch (err) {
      toast.error('Failed to create department', err instanceof Error ? err.message : 'Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <form onSubmit={handleCreate} className="p-4 rounded-2xl bg-surface border border-line space-y-3">
        <h2 className="font-display text-sm font-semibold text-fg flex items-center gap-1.5">
          <Plus className="w-4 h-4 text-accent" aria-hidden />
          <span>Add Department</span>
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div className="sm:col-span-2">
            <label htmlFor="add-dept-name" className="block text-[11px] font-semibold uppercase tracking-wide text-fg-muted mb-1">
              Department Name
            </label>
            <input
              id="add-dept-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Conservative Dentistry"
              className="w-full h-10 px-3 rounded-xl bg-canvas border border-line text-xs text-fg"
            />
          </div>
          <div>
            <label htmlFor="add-dept-code" className="block text-[11px] font-semibold uppercase tracking-wide text-fg-muted mb-1">
              Code
            </label>
            <input
              id="add-dept-code"
              type="text"
              maxLength={12}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="e.g. ENDO"
              className="w-full h-10 px-3 rounded-xl bg-canvas border border-line text-xs text-fg uppercase"
            />
          </div>
          <div>
            <label htmlFor="add-dept-chairs" className="block text-[11px] font-semibold uppercase tracking-wide text-fg-muted mb-1">
              Max Chairs
            </label>
            <input
              id="add-dept-chairs"
              type="number"
              min={1}
              max={100}
              value={chairCount}
              onChange={(e) => setChairCount(Number(e.target.value) || 20)}
              placeholder="20"
              className="w-full h-10 px-3 rounded-xl bg-canvas border border-line text-xs text-fg"
            />
          </div>
        </div>
        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
          <div className="flex-1">
            <label htmlFor="add-dept-checkpoints" className="block text-[11px] font-semibold uppercase tracking-wide text-fg-muted mb-1">
              Clinical Checkpoints
            </label>
            <input
              id="add-dept-checkpoints"
              type="text"
              value={checkpointsText}
              onChange={(e) => setCheckpointsText(e.target.value)}
              placeholder="Comma-separated clinical checkpoints"
              className="w-full h-10 px-3 rounded-xl bg-canvas border border-line text-xs text-fg"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="h-10 px-4 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-accent-fg text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            Add Department
          </button>
        </div>
      </form>

      <div className="space-y-2.5">
        {departments.map((d) => (
          <div key={d.id} className="p-4 rounded-2xl bg-surface border border-line flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-fg">{d.name}</span>
                {d.code && <span className="px-2 py-0.5 rounded bg-elevated border border-line text-[10px] font-mono text-fg-muted">{d.code}</span>}
                <span className="text-xs text-fg-muted clinical-nums">{d.chairCount} chairs</span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                    d.status === 'active'
                      ? 'bg-success-soft text-success border-success/30'
                      : 'bg-elevated text-fg-muted border-line'
                  }`}
                >
                  {d.status}
                </span>
              </div>
              <p className="text-xs text-fg-muted truncate">Checkpoints: {d.checkpoints.join(' · ')}</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  await updateAdminDepartment(d.id, { status: d.status === 'active' ? 'archived' : 'active' });
                  await onReload();
                }}
                className="h-8 px-2.5 rounded-lg bg-elevated hover:bg-sunken border border-line text-xs font-medium text-fg inline-flex items-center gap-1 cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5" aria-hidden />
                <span>{d.status === 'active' ? 'Archive' : 'Restore'}</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await deleteAdminDepartment(d.id);
                    await onReload();
                    toast.success('Department deleted');
                  } catch (err) {
                    toast.error('Cannot delete', err instanceof Error ? err.message : 'Archive instead.');
                  }
                }}
                className="h-8 px-2.5 rounded-lg bg-danger-soft border border-danger/30 text-xs font-medium text-danger inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden />
                <span>Delete</span>
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function StaffGovernanceTab({
  staff,
  departments,
  onReload,
}: {
  staff: InstitutionStaffMember[];
  departments: InstitutionDepartment[];
  onReload: () => Promise<void>;
}) {
  const toast = useToast();
  const activeDepts = departments.filter((d) => d.status === 'active');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [designation, setDesignation] = useState('Professor');
  const [password, setPassword] = useState('');
  const [selectedDepts, setSelectedDepts] = useState<string[]>(() => (activeDepts[0] ? [activeDepts[0].id] : []));
  const [primaryDept, setPrimaryDept] = useState<string>(() => activeDepts[0]?.id ?? '');
  const [canViewAll, setCanViewAll] = useState<'inherit' | 'true' | 'false'>('inherit');
  const [maxChairs, setMaxChairs] = useState(20);
  const [busy, setBusy] = useState(false);

  const toggleDept = (id: string) => {
    setSelectedDepts((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      if (!next.includes(primaryDept)) setPrimaryDept(next[0] ?? '');
      return next;
    });
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim() || !email.trim() || password.length < 10) {
      toast.warning('Check fields', 'Name, valid email, and password (min 10 chars) are required.');
      return;
    }
    setBusy(true);
    try {
      await createAdminStaff({
        fullName: fullName.trim(),
        email: email.trim(),
        designation,
        password,
        departmentIds: selectedDepts,
        primaryDepartmentId: primaryDept || null,
        canViewAllDepartments: canViewAll === 'inherit' ? null : canViewAll === 'true',
        maxGridChairs: maxChairs,
      });
      setFullName('');
      setEmail('');
      setPassword('');
      await onReload();
      toast.success('Senior Staff added');
    } catch (err) {
      toast.error('Failed to add staff', err instanceof Error ? err.message : 'Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <form onSubmit={handleCreate} className="p-4 rounded-2xl bg-surface border border-line space-y-3">
        <h2 className="font-display text-sm font-semibold text-fg flex items-center gap-1.5">
          <UserPlus className="w-4 h-4 text-accent" aria-hidden />
          <span>Add Senior Staff &amp; Map Departments</span>
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <input
            type="text"
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="Full Name (e.g. Dr. Alan)"
            className="h-10 px-3 rounded-xl bg-canvas border border-line text-xs text-fg"
          />
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email"
            className="h-10 px-3 rounded-xl bg-canvas border border-line text-xs text-fg"
          />
          <select
            value={designation}
            onChange={(e) => setDesignation(e.target.value)}
            className="h-10 px-3 rounded-xl bg-canvas border border-line text-xs text-fg"
          >
            <option value="Professor">Professor</option>
            <option value="Reader">Reader</option>
            <option value="Senior Lecturer">Senior Lecturer</option>
            <option value="Tutor">Tutor</option>
            <option value="Senior Staff">Senior Staff</option>
          </select>
          <input
            type="password"
            required
            minLength={10}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password (min 10 chars)"
            className="h-10 px-3 rounded-xl bg-canvas border border-line text-xs text-fg"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <span className="text-xs font-medium text-fg-muted">Departments:</span>
          {activeDepts.map((d) => {
            const checked = selectedDepts.includes(d.id);
            return (
              <label key={d.id} className="inline-flex items-center gap-1.5 text-xs text-fg cursor-pointer">
                <input type="checkbox" checked={checked} onChange={() => toggleDept(d.id)} />
                <span>{d.name}</span>
                {checked && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      setPrimaryDept(d.id);
                    }}
                    className={`px-1.5 py-0.5 rounded text-[10px] border ${
                      primaryDept === d.id ? 'bg-accent text-accent-fg border-accent' : 'bg-elevated border-line text-fg-muted'
                    }`}
                  >
                    {primaryDept === d.id ? 'Primary' : 'Set Primary'}
                  </button>
                )}
              </label>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-3">
            <select
              value={canViewAll}
              onChange={(e) => setCanViewAll(e.target.value as 'inherit' | 'true' | 'false')}
              className="h-9 px-2.5 rounded-xl bg-canvas border border-line text-xs text-fg"
            >
              <option value="inherit">Visibility: Inherit Policy</option>
              <option value="true">Visibility: Allow All Depts</option>
              <option value="false">Visibility: Locked to Mapped</option>
            </select>
            <label className="inline-flex items-center gap-1.5 text-xs text-fg-muted">
              <span>Max Chairs:</span>
              <input
                type="number"
                min={1}
                max={20}
                value={maxChairs}
                onChange={(e) => setMaxChairs(Math.min(20, Math.max(1, Number(e.target.value) || 20)))}
                className="w-16 h-9 px-2 rounded-xl bg-canvas border border-line text-xs text-fg"
              />
            </label>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="h-9 px-4 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-accent-fg text-xs font-semibold cursor-pointer"
          >
            Create Staff Account
          </button>
        </div>
      </form>

      <div className="space-y-2.5">
        {staff.map((st) => {
          const deptNames = st.departmentIds
            .map((id) => departments.find((d) => d.id === id)?.name)
            .filter(Boolean);
          return (
            <div key={st.id} className="p-4 rounded-2xl bg-surface border border-line flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-fg">{st.fullName}</span>
                  <span className="text-xs text-fg-muted">{st.designation}</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                      st.status === 'active'
                        ? 'bg-success-soft text-success border-success/30'
                        : 'bg-danger-soft text-danger border-danger/30'
                    }`}
                  >
                    {st.status}
                  </span>
                </div>
                <p className="text-xs text-fg-muted">
                  {st.email} · {deptNames.length ? deptNames.join(', ') : 'No dept mapped'} · Max {st.maxGridChairs} chairs
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    await updateAdminStaff(st.id, { status: st.status === 'active' ? 'disabled' : 'active' });
                    await onReload();
                  }}
                  className="h-8 px-2.5 rounded-lg bg-elevated hover:bg-sunken border border-line text-xs font-medium text-fg cursor-pointer"
                >
                  {st.status === 'active' ? 'Disable' : 'Enable'}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await updateAdminStaff(st.id, { forceSignOut: true });
                    toast.info('Signed out', `${st.fullName} was signed out immediately.`);
                  }}
                  className="h-8 px-2.5 rounded-lg bg-elevated hover:bg-sunken border border-line text-xs font-medium text-fg inline-flex items-center gap-1 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" aria-hidden />
                  <span>Force Sign Out</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const nextPw = window.prompt(`New password for ${st.fullName} (min 10 chars):`);
                    if (!nextPw || nextPw.length < 10) return;
                    await updateAdminStaff(st.id, { password: nextPw });
                    toast.success('Password reset & sessions revoked');
                  }}
                  className="h-8 px-2.5 rounded-lg bg-elevated hover:bg-sunken border border-line text-xs font-medium text-fg inline-flex items-center gap-1 cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5" aria-hidden />
                  <span>Reset PW</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await deleteAdminStaff(st.id);
                    await onReload();
                    toast.success('Staff removed');
                  }}
                  className="h-8 px-2.5 rounded-lg bg-danger-soft border border-danger/30 text-xs font-medium text-danger inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function FloorPoliciesTab({
  policies,
  onReload,
}: {
  policies: FloorPolicies;
  onReload: () => Promise<void>;
}) {
  const toast = useToast();
  const [draft, setDraft] = useState<FloorPolicies>(policies);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      await updateAdminPolicies(draft);
      await onReload();
      toast.success('Floor policies saved', 'Live staff grids updated immediately.');
    } catch (err) {
      toast.error('Failed to save policies', err instanceof Error ? err.message : 'Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto p-5 rounded-2xl bg-surface border border-line space-y-5">
      <h2 className="font-display text-base font-semibold text-fg">Campus Floor &amp; Network Policies</h2>
      <div className="space-y-4">
        <label className="flex items-center justify-between gap-4 cursor-pointer">
          <div>
            <p className="text-sm font-medium text-fg">Cross-Department Visibility</p>
            <p className="text-xs text-fg-muted">Allow Senior Staff to view chairs across all departments (default) or lock to mapped department(s).</p>
          </div>
          <input
            type="checkbox"
            checked={draft.staffCrossDepartmentAccess}
            onChange={(e) => setDraft({ ...draft, staffCrossDepartmentAccess: e.target.checked })}
          />
        </label>

        <label className="flex items-center justify-between gap-4 cursor-pointer">
          <div>
            <p className="text-sm font-medium text-fg">LAN Ultra-HD Active Call Mode (3 Mbps @ 24fps)</p>
            <p className="text-xs text-fg-muted">Automatically promote direct campus LAN calls (`host` &lt; 15ms) to Ultra-HD.</p>
          </div>
          <input
            type="checkbox"
            checked={draft.lanUltraHdEnabled}
            onChange={(e) => setDraft({ ...draft, lanUltraHdEnabled: e.target.checked })}
          />
        </label>

        <label className="flex items-center justify-between gap-4 cursor-pointer">
          <div>
            <p className="text-sm font-medium text-fg">Allow Specific-Staff Requests</p>
            <p className="text-xs text-fg-muted">Let students target an online Senior Staff member by name when requesting help.</p>
          </div>
          <input
            type="checkbox"
            checked={draft.allowSpecificStaffRequest}
            onChange={(e) => setDraft({ ...draft, allowSpecificStaffRequest: e.target.checked })}
          />
        </label>

        <div className="space-y-3 pt-2">
          <div>
            <label className="block text-xs font-medium text-fg-muted mb-1">Hybrid Grid Mode</label>
            <select
              value={draft.hybridGridMode}
              onChange={(e) => setDraft({ ...draft, hybridGridMode: e.target.value as FloorPolicies['hybridGridMode'] })}
              className="w-full h-10 px-3 rounded-xl bg-canvas border border-line text-xs text-fg"
            >
              <option value="auto">Auto (LAN + Cloud Fallback)</option>
              <option value="cloud-only">Cloud Relay Only</option>
            </select>
            <p className="text-[11px] text-fg-muted mt-1">
              Uses direct zero-TURN campus LAN DataChannels when available, falling back to Cloud preview relay automatically.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-fg-muted mb-1">Occupied Chair Policy</label>
              <select
                value={draft.occupiedChairPolicy}
                onChange={(e) => setDraft({ ...draft, occupiedChairPolicy: e.target.value as FloorPolicies['occupiedChairPolicy'] })}
                className="w-full h-10 px-3 rounded-xl bg-canvas border border-line text-xs text-fg"
              >
                <option value="mutual">Mutual Co-Consult or Handover</option>
                <option value="handover-only">Handover Only</option>
                <option value="block">Block Occupied Chairs</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-fg-muted mb-1">Max Staff Grid Chairs (1–20)</label>
              <input
                type="number"
                min={1}
                max={20}
                value={draft.maxStaffGridChairs}
                onChange={(e) => setDraft({ ...draft, maxStaffGridChairs: Math.min(20, Math.max(1, Number(e.target.value) || 20)) })}
                className="w-full h-10 px-3 rounded-xl bg-canvas border border-line text-xs text-fg"
              />
            </div>
          </div>
        </div>
      </div>

      <div className="flex justify-end pt-2 border-t border-line">
        <button
          type="button"
          disabled={saving}
          onClick={save}
          className="h-10 px-4 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-accent-fg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
        >
          {saving ? <Check className="w-4 h-4 animate-pulse" /> : <Save className="w-4 h-4" aria-hidden />}
          <span>Save Floor Policies</span>
        </button>
      </div>
    </div>
  );
}
