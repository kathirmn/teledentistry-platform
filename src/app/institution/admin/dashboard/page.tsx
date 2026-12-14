'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { io } from 'socket.io-client';
import { ArrowRight, Camera, LogOut, Monitor, Search, ShieldCheck, Users } from 'lucide-react';
import type {
  FloorPolicies,
  InstitutionDepartment,
  InstitutionRoomSummary,
  InstitutionSessionResponse,
  InstitutionStaffMember,
} from '@/lib/protocol';
import type { NetworkStage, VideoFeedType } from '@/lib/webrtc-types';
import {
  getAdminDepartments,
  getAdminPolicies,
  getAdminStaff,
  getInstitutionMe,
  getInstitutionRooms,
  logoutInstitutionAdmin,
} from '@/lib/institution-api';
import { DepartmentsTab, FloorPoliciesTab, StaffGovernanceTab } from '@/components/institution/AdminGovernanceTabs';
import { ThemeSwitcher } from '@/components/ui/ThemeProvider';

type FilterKind = 'all' | 'live-mentorship' | 'waiting' | 'network-alert';
type GridDensity = '2x2' | '3x3' | '4x4';

type AdminTab = 'cctv' | 'departments' | 'staff' | 'policies';

const STAGE_BADGE: Record<NetworkStage, { label: string; cls: string }> = {
  'lan-ultra': { label: 'LAN Ultra-HD', cls: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30' },
  optimal: { label: 'Optimal', cls: 'bg-success-soft text-success border-success/30' },
  balanced: { label: 'Hotspot Balanced', cls: 'bg-accent-soft text-accent-soft-fg border-accent/30' },
  'shed-1': { label: 'Shedding (1)', cls: 'bg-warning-soft text-warning border-warning/30' },
  'shed-2': { label: 'Shedding (2)', cls: 'bg-warning-soft text-warning border-warning/30' },
  survival: { label: 'Survival Mode', cls: 'bg-danger-soft text-danger border-danger/30' },
};

const FEED_LABEL: Record<VideoFeedType, string> = {
  intraoral: 'Intraoral',
  mobile: 'Mobile',
  webcam: 'Webcam',
  'senior-cam': 'Specialist',
};

function formatElapsed(createdAt: number, now: number): string {
  const sec = Math.max(0, Math.floor((now - createdAt) / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function formatAgo(capturedAt: number, now: number): string {
  const sec = Math.max(0, Math.floor((now - capturedAt) / 1000));
  if (sec < 2) return 'Just now';
  return `Updated ${sec}s ago`;
}

function BrandMark() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="text-accent shrink-0">
      <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" stroke="currentColor" strokeWidth="1.75" />
      <path d="M12 7.25v9.5M7.25 12h9.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export default function InstitutionDashboardPage() {
  const router = useRouter();
  const [session, setSession] = useState<InstitutionSessionResponse | null>(null);
  const [rooms, setRooms] = useState<InstitutionRoomSummary[]>([]);
  const [activeTab, setActiveTab] = useState<AdminTab>('cctv');
  const [departments, setDepartments] = useState<InstitutionDepartment[]>([]);
  const [staffList, setStaffList] = useState<InstitutionStaffMember[]>([]);
  const [policies, setPolicies] = useState<FloorPolicies | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterKind>('all');
  const [density, setDensity] = useState<GridDensity>('3x3');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const me = await getInstitutionMe();
        if (cancelled) return;
        setSession(me);
        const [list, deptsRes, staffRes, polRes] = await Promise.all([
          getInstitutionRooms(),
          getAdminDepartments().catch(() => ({ departments: [] })),
          getAdminStaff().catch(() => ({ staff: [] })),
          getAdminPolicies().catch(() => ({ policies: null })),
        ]);
        if (cancelled) return;
        setRooms(list.rooms || []);
        setDepartments(deptsRes.departments || []);
        setStaffList(staffRes.staff || []);
        setPolicies(polRes.policies);
        setLoading(false);
      } catch {
        if (!cancelled) router.replace('/institution/admin');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  useEffect(() => {
    if (!session) return;
    const s = io({ transports: ['websocket', 'polling'], reconnectionAttempts: 10 });

    s.on('connect', () => {
      s.emit('institution-wall-join', {});
      void getInstitutionRooms()
        .then((res) => setRooms(res.rooms || []))
        .catch(() => undefined);
    });

    s.on('observer-error', (err: { code?: string }) => {
      if (err?.code === 'UNAUTHORIZED' || err?.code === 'REVOKED') router.replace('/institution/admin');
    });

    s.on('institution-wall-update', (d: { room?: InstitutionRoomSummary; removedRoomId?: string }) => {
      if (d?.removedRoomId) {
        setRooms((prev) => prev.filter((r) => r.roomId !== d.removedRoomId));
        return;
      }
      if (d?.room) {
        const updated = d.room;
        setRooms((prev) => {
          const idx = prev.findIndex((r) => r.roomId === updated.roomId);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = { ...updated, preview: updated.preview ?? prev[idx].preview };
            return next;
          }
          return [updated, ...prev];
        });
      }
    });

    s.on('institution-room-preview', (d: { roomId: string; preview: { dataUrl: string; feedType: VideoFeedType; capturedAt: number } }) => {
      if (!d?.roomId || !d.preview) return;
      setRooms((prev) => prev.map((r) => (r.roomId === d.roomId ? { ...r, preview: d.preview } : r)));
    });

    return () => {
      s.removeAllListeners();
      s.disconnect();
    };
  }, [session, router]);

  const handleSignOut = async () => {
    await logoutInstitutionAdmin().catch(() => undefined);
    router.replace('/institution/admin');
  };

  const stats = useMemo(() => {
    const activeChairs = rooms.length;
    const specialistsLive = rooms.filter((r) => r.seniorPresent).length;
    const waiting = activeChairs - specialistsLive;
    return { activeChairs, specialistsLive, waiting };
  }, [rooms]);

  const filteredRooms = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rooms.filter((r) => {
      if (filter === 'live-mentorship' && !r.seniorPresent) return false;
      if (filter === 'waiting' && r.seniorPresent) return false;
      if (filter === 'network-alert' && (r.networkStage === 'optimal' || r.networkStage === 'balanced')) return false;
      if (!q) return true;
      return (
        r.roomId.toLowerCase().includes(q) ||
        (r.juniorName ?? '').toLowerCase().includes(q) ||
        (r.seniorName ?? '').toLowerCase().includes(q) ||
        (r.departmentLabel ?? '').toLowerCase().includes(q)
      );
    });
  }, [rooms, search, filter]);

  if (loading || !session) {
    return (
      <div className="flex-1 flex flex-col bg-canvas">
        <div className="h-14 border-b border-line/70 px-6 flex items-center justify-between">
          <div className="h-5 w-48 bg-elevated rounded animate-pulse" />
          <div className="h-7 w-28 bg-elevated rounded-full animate-pulse" />
        </div>
        <div className="p-6 grid grid-cols-1 md:grid-cols-3 gap-5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-64 rounded-2xl bg-elevated animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const gridCols =
    density === '2x2'
      ? 'grid-cols-1 md:grid-cols-2'
      : density === '4x4'
      ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'
      : 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3';

  return (
    <div className="flex-1 flex flex-col bg-canvas overflow-hidden">
      {/* Slim 56px Command Header */}
      <header className="h-14 shrink-0 border-b border-line/70 px-4 sm:px-6 flex items-center justify-between gap-3 bg-canvas">
        <div className="flex items-center gap-3 min-w-0">
          <BrandMark />
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-accent-soft text-accent-soft-fg border border-accent/30 truncate whitespace-nowrap">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden />
            <span className="truncate">{session.institutionName} · Live Command</span>
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="hidden md:flex items-center gap-1 bg-elevated p-1 rounded-lg border border-line shrink-0">
            {(
              [
                { id: 'cctv', label: 'CCTV Wall' },
                { id: 'departments', label: 'Departments' },
                { id: 'staff', label: 'Senior Staff' },
                { id: 'policies', label: 'Policies' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 transition cursor-pointer ${
                  activeTab === t.id ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <ThemeSwitcher />
          <button
            type="button"
            onClick={handleSignOut}
            className="h-8 px-3 rounded-lg bg-elevated hover:bg-sunken border border-line text-xs font-semibold text-fg-muted hover:text-fg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" aria-hidden />
            <span>Sign out</span>
          </button>
        </div>
      </header>

      {activeTab !== 'cctv' ? (
        <main className="flex-1 overflow-y-auto p-4 sm:p-6">
          {activeTab === 'departments' && (
            <DepartmentsTab
              departments={departments}
              onReload={async () => {
                const res = await getAdminDepartments();
                setDepartments(res.departments || []);
              }}
            />
          )}
          {activeTab === 'staff' && (
            <StaffGovernanceTab
              staff={staffList}
              departments={departments}
              onReload={async () => {
                const res = await getAdminStaff();
                setStaffList(res.staff || []);
              }}
            />
          )}
          {activeTab === 'policies' && policies && (
            <FloorPoliciesTab
              policies={policies}
              onReload={async () => {
                const res = await getAdminPolicies();
                setPolicies(res.policies);
              }}
            />
          )}
        </main>
      ) : (
        <>
          {/* Controls Bar */}
      <div className="border-b border-line/60 px-4 sm:px-6 py-3 bg-surface/60 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
          <div className="flex items-center gap-1.5 text-xs shrink-0">
            <span className="px-2.5 py-1 rounded-full bg-elevated border border-line text-fg font-medium clinical-nums whitespace-nowrap">
              {stats.activeChairs} Active Chair{stats.activeChairs === 1 ? '' : 's'}
            </span>
            <span className="px-2.5 py-1 rounded-full bg-success-soft border border-success/30 text-success font-medium clinical-nums whitespace-nowrap">
              {stats.specialistsLive} Specialists Live
            </span>
            <span className="px-2.5 py-1 rounded-full bg-elevated border border-line text-fg-muted font-medium clinical-nums whitespace-nowrap">
              {stats.waiting} Waiting
            </span>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-fg-subtle absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search doctor, dept, room..."
              aria-label="Search active consultations"
              className="w-full h-9 pl-8 pr-3 rounded-lg bg-canvas border border-line text-xs text-fg placeholder:text-fg-subtle focus:outline-none focus:border-accent"
            />
          </div>

          <div className="flex items-center gap-1 bg-elevated p-1 rounded-lg border border-line" role="group" aria-label="Filter rooms">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'live-mentorship', label: 'Live Mentorship' },
                { id: 'waiting', label: 'Waiting' },
                { id: 'network-alert', label: 'Network Alert' },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
                  filter === f.id ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1 bg-elevated p-1 rounded-lg border border-line" role="group" aria-label="Grid density">
          {(['2x2', '3x3', '4x4'] as const).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setDensity(d)}
              className={`px-2 py-1 rounded-md text-xs font-mono font-medium transition cursor-pointer ${
                density === d ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
              }`}
            >
              {d.replace('x', '×')}
            </button>
          ))}
        </div>
      </div>

      {/* Main CCTV Grid */}
      <main className="flex-1 overflow-y-auto p-4 sm:p-6">
        {filteredRooms.length === 0 ? (
          <div className="h-full min-h-[320px] flex flex-col items-center justify-center text-center px-6">
            <div className="w-12 h-12 rounded-2xl bg-elevated border border-line flex items-center justify-center mb-3 text-fg-muted">
              <Monitor className="w-6 h-6" aria-hidden />
            </div>
            <h2 className="font-display text-lg font-semibold text-fg">
              {rooms.length === 0
                ? `No active consultations at ${session.institutionName}`
                : 'No chairs match the current filter'}
            </h2>
            <p className="text-sm text-fg-muted mt-1 max-w-md">
              {rooms.length === 0
                ? 'Live sessions started from the institution lobby appear here automatically.'
                : 'Try clearing your search query or switching back to All chairs.'}
            </p>
          </div>
        ) : (
          <div className={`grid ${gridCols} gap-4`}>
            {filteredRooms.map((room) => {
              const stageMeta = STAGE_BADGE[room.networkStage] ?? STAGE_BADGE.optimal;
              return (
                <Link
                  key={room.roomId}
                  href={`/institution/admin/room/${room.roomId}`}
                  className="group rounded-2xl bg-surface border border-line hover:border-accent/60 overflow-hidden flex flex-col transition-all duration-150 shadow-sm hover:shadow-md"
                >
                  {/* 16:9 Dark Camera Preview Tile */}
                  <div className="relative aspect-video bg-slate-950 overflow-hidden">
                    {room.previewDisabled ? (
                      <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 text-xs gap-1.5 px-4 text-center">
                        <Camera className="w-5 h-5 opacity-50" aria-hidden />
                        <span>Preview disabled by policy</span>
                      </div>
                    ) : room.preview ? (
                      <img
                        src={room.preview.dataUrl}
                        alt={`Live preview of ${room.roomId}`}
                        className="w-full h-full object-cover transition-opacity duration-300"
                      />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 text-xs gap-1.5">
                        <Camera className="w-5 h-5 opacity-70" aria-hidden />
                        <span>Awaiting camera preview</span>
                      </div>
                    )}

                    {/* Top-left LIVE pulse */}
                    <div className="absolute top-2.5 left-2.5 flex items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-black/70 backdrop-blur-sm text-white text-[11px] font-semibold">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 motion-safe:animate-pulse" aria-hidden />
                        LIVE
                      </span>
                      {room.preview && (
                        <span className="px-2 py-0.5 rounded-full bg-black/60 backdrop-blur-sm text-slate-200 text-[11px]">
                          {formatAgo(room.preview.capturedAt, now)}
                        </span>
                      )}
                    </div>

                    {/* Top-right Duration */}
                    <span className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded-full bg-black/70 backdrop-blur-sm text-white text-[11px] font-mono clinical-nums">
                      {formatElapsed(room.createdAt, now)}
                    </span>

                    {/* Hover CTA */}
                    <div className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                      <span className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-accent text-accent-fg text-xs font-semibold shadow-lg">
                        <span>Inspect Live Session</span>
                        <ArrowRight className="w-3.5 h-3.5" aria-hidden />
                      </span>
                    </div>
                  </div>

                  {/* Card Footer */}
                  <div className="p-3.5 space-y-2.5 flex-1 flex flex-col justify-between">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold text-fg clinical-nums">{room.roomId}</span>
                          {room.departmentLabel && (
                            <span className="text-xs text-fg-muted truncate">· {room.departmentLabel}</span>
                          )}
                        </div>
                        <p className="text-sm font-semibold text-fg truncate mt-0.5">
                          {room.juniorName || 'Clinician connecting...'}
                        </p>
                      </div>
                      <span className={`shrink-0 text-[11px] font-semibold px-2 py-0.5 rounded-full border ${stageMeta.cls}`}>
                        {stageMeta.label}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-line/60 text-[11px]">
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          room.seniorPresent ? 'text-success' : 'text-fg-muted'
                        }`}
                      >
                        <Users className="w-3 h-3" aria-hidden />
                        {room.seniorPresent ? room.seniorName || 'Specialist Live' : 'Waiting for Specialist'}
                      </span>

                      <div className="flex items-center gap-1.5 text-fg-muted">
                        {room.activeFeeds.slice(0, 3).map((f) => (
                          <span key={f} className="px-1.5 py-0.5 rounded bg-elevated border border-line text-[10px] font-medium">
                            {FEED_LABEL[f] ?? f}
                          </span>
                        ))}
                        <span className="font-mono clinical-nums text-fg-subtle ml-1">
                          {room.snapshotCount}s · {room.findingCount}f
                        </span>
                      </div>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </main>
        </>
      )}
    </div>
  );
}
