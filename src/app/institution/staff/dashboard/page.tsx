'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  Bell,
  BellOff,
  Camera,
  Check,
  Cloud,
  Hand,
  Loader2,
  Lock,
  LogOut,
  Monitor,
  Search,
  ShieldCheck,
  Users,
  Zap,
} from 'lucide-react';
import type { StaffChairSummary, StaffSessionResponse } from '@/lib/protocol';
import type { VideoFeedType } from '@/lib/webrtc-types';
import { storeRoomToken } from '@/lib/lobby-api';
import { getStaffMe, logoutStaff, requestStaffJoinToken, StaffApiError } from '@/lib/staff-api';
import { useStaffFloorGrid } from '@/hooks/useStaffFloorGrid';
import type { TileCameraChoice } from '@/hooks/useChairPreviewPublisher';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { ThemeSwitcher } from '@/components/ui/ThemeProvider';
import { MotionModal } from '@/components/ui/MotionModal';
import { useToast } from '@/components/ui/Toast';

type GridDensity = '2x2' | '3x3' | '4x4' | '5x4';

const FEED_LABEL: Record<VideoFeedType, string> = {
  intraoral: 'Intraoral',
  mobile: 'Mobile',
  webcam: 'Webcam',
  'senior-cam': 'Specialist',
};

function formatElapsed(ts: number, now: number): string {
  const sec = Math.max(0, Math.floor((now - ts) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export default function StaffFloorDashboardPage() {
  const router = useRouter();
  const toast = useToast();

  const [session, setSession] = useState<StaffSessionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [deptFilter, setDeptFilter] = useState<string>('all');
  const [needsHelpOnly, setNeedsHelpOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [density, setDensity] = useState<GridDensity>('4x4');
  const [chimeMuted, setChimeMuted] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [joiningRoomId, setJoiningRoomId] = useState<string | null>(null);
  const [occupiedModal, setOccupiedModal] = useState<StaffChairSummary | null>(null);
  const [proposalPending, setProposalPending] = useState<{ roomId: string; mode: 'co-consult' | 'handover' } | null>(null);

  const seenHelpIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    let cancelled = false;
    getStaffMe()
      .then((me) => {
        if (cancelled) return;
        setSession(me);
        if (me.primaryDepartmentId && !me.canViewAllDepartments) {
          setDeptFilter(me.primaryDepartmentId);
        } else if (me.primaryDepartmentId) {
          setDeptFilter(me.primaryDepartmentId);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) router.replace('/institution/staff');
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  const enterRoomWithToken = useCallback(
    async (roomId: string, approvalId?: string, suspendFn?: () => void) => {
      setJoiningRoomId(roomId);
      try {
        const res = await requestStaffJoinToken(roomId, approvalId);
        storeRoomToken(res.roomId, res.token);
        suspendFn?.();
        router.push(`/room/${res.roomId}`);
      } catch (err) {
        if (err instanceof StaffApiError && err.code === 'APPROVAL_REQUIRED') {
          const chair = chairs.find((c) => c.roomId === roomId) || null;
          setOccupiedModal(chair);
        } else {
          toast.error('Could not join chair', err instanceof Error ? err.message : 'Try again.');
        }
        setJoiningRoomId(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [router, toast]
  );

  const {
    chairs,
    onlineStaff,
    policies,
    previews,
    tileTransports,
    tileCameras,
    globalCamera,
    setGlobalCamera,
    setTileCamera,
    registerTileRef,
    ackHelpRequest,
    reassignHelpRequest,
    proposeChairAction,
    suspendGrid,
  } = useStaffFloorGrid({
    enabled: Boolean(session),
    onUnauthorized: () => router.replace('/institution/staff'),
    onPolicyUpdated: (d) => {
      setSession((prev) =>
        prev
          ? {
              ...prev,
              canViewAllDepartments: d.canViewAllDepartments,
              departmentIds: d.departmentIds,
              policies: d.policies,
            }
          : prev
      );
      if (!d.canViewAllDepartments && session?.primaryDepartmentId) {
        setDeptFilter(session.primaryDepartmentId);
      }
    },
    onProposalResult: (res) => {
      setProposalPending(null);
      if (res.accepted && res.approvalId) {
        setOccupiedModal(null);
        void enterRoomWithToken(res.roomId, res.approvalId, suspendGrid);
      } else {
        toast.warning(
          'Request not accepted',
          res.reason === 'declined'
            ? 'The active mentor declined the request.'
            : res.reason === 'timeout'
            ? 'No response from active mentor (30s).'
            : res.reason === 'already-pending'
            ? 'A request is already pending for this chair.'
            : 'Chair is unavailable.'
        );
      }
    },
  });

  // Subtle chime / toast for new help requests
  useEffect(() => {
    for (const c of chairs) {
      if (c.helpRequest?.active) {
        const key = `${c.roomId}:${c.helpRequest.requestedAt}`;
        if (!seenHelpIdsRef.current.has(key)) {
          seenHelpIdsRef.current.add(key);
          if (!chimeMuted && seenHelpIdsRef.current.size > 0) {
            toast.info(
              `${c.chairLabel || c.roomId} requested Senior`,
              `${c.helpRequest.checkpoint}${c.helpRequest.targetStaffId === session?.staffId ? ' · Directed to you' : ''}`
            );
          }
        }
      }
    }
  }, [chairs, chimeMuted, session?.staffId, toast]);

  const handleChairClick = (chair: StaffChairSummary) => {
    if (chair.seniorPresent && !(chair.activeSeniors || []).some((s) => s.staffId === session?.staffId)) {
      setOccupiedModal(chair);
      return;
    }
    void enterRoomWithToken(chair.roomId, undefined, suspendGrid);
  };

  const handlePropose = (mode: 'co-consult' | 'handover') => {
    if (!occupiedModal) return;
    setProposalPending({ roomId: occupiedModal.roomId, mode });
    proposeChairAction(occupiedModal.roomId, mode);
  };

  const filteredChairs = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = chairs.filter((c) => {
      if (deptFilter !== 'all' && c.departmentId && c.departmentId !== deptFilter) return false;
      if (deptFilter !== 'all' && !c.departmentId && session?.departments.find((d) => d.id === deptFilter)?.name !== c.departmentName) {
        return false;
      }
      if (needsHelpOnly && !c.helpRequest?.active) return false;
      if (!q) return true;
      return (
        c.roomId.toLowerCase().includes(q) ||
        (c.juniorName ?? '').toLowerCase().includes(q) ||
        (c.chairLabel ?? '').toLowerCase().includes(q) ||
        (c.departmentName ?? '').toLowerCase().includes(q)
      );
    });
    // Pin requesting chairs to top-left (directed-to-me first, then oldest request)
    return list.sort((a, b) => {
      const aHelp = a.helpRequest?.active ? 1 : 0;
      const bHelp = b.helpRequest?.active ? 1 : 0;
      if (aHelp !== bHelp) return bHelp - aHelp;
      if (aHelp && bHelp) {
        const aMe = a.helpRequest?.targetStaffId === session?.staffId ? 1 : 0;
        const bMe = b.helpRequest?.targetStaffId === session?.staffId ? 1 : 0;
        if (aMe !== bMe) return bMe - aMe;
        return (a.helpRequest?.requestedAt ?? 0) - (b.helpRequest?.requestedAt ?? 0);
      }
      return b.createdAt - a.createdAt;
    });
  }, [chairs, deptFilter, needsHelpOnly, search, session?.departments, session?.staffId]);

  const stats = useMemo(() => {
    const active = filteredChairs.length;
    const needHelp = filteredChairs.filter((c) => c.helpRequest?.active).length;
    const mentored = filteredChairs.filter((c) => c.seniorPresent).length;
    const lanCount = filteredChairs.filter((c) => (tileTransports[c.roomId] ?? (c.sameLanHint && c.lanAllowed ? 'lan' : 'cloud')) === 'lan').length;
    return { active, needHelp, mentored, lanCount };
  }, [filteredChairs, tileTransports]);

  if (loading || !session) {
    return (
      <div className="flex-1 flex flex-col bg-canvas">
        <div className="h-14 border-b border-line/70 px-6 flex items-center justify-between">
          <div className="h-5 w-48 bg-elevated rounded animate-pulse" />
          <div className="h-7 w-28 bg-elevated rounded-full animate-pulse" />
        </div>
        <div className="p-6 grid grid-cols-1 md:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-52 rounded-2xl bg-elevated animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const gridCols =
    density === '2x2'
      ? 'grid-cols-1 md:grid-cols-2'
      : density === '3x3'
      ? 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3'
      : density === '5x4'
      ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5'
      : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';

  const effectivePolicy = policies ?? session.policies;

  return (
    <div className="flex-1 flex flex-col bg-canvas overflow-hidden">
      {/* Slim 56px Floor Command Header */}
      <header className="h-14 shrink-0 border-b border-line/70 px-4 sm:px-6 flex items-center justify-between gap-3 bg-canvas">
        <div className="flex items-center gap-2.5 min-w-0">
          <BrandLogo size="sm" showWordmark={false} />
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-accent-soft text-accent-soft-fg border border-accent/30 truncate">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden />
            <span className="truncate">{session.institutionName}</span>
          </span>
          <span className="hidden sm:inline text-xs font-semibold text-fg truncate">{session.fullName}</span>
          <div className="hidden lg:flex items-center gap-1.5 text-xs">
            <span className="px-2.5 py-0.5 rounded-full bg-elevated border border-line text-fg font-medium clinical-nums">
              {stats.active} Active
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-warning-soft border border-warning/30 text-warning font-medium clinical-nums">
              {stats.needHelp} Need Help
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-success-soft border border-success/30 text-success font-medium clinical-nums">
              {stats.mentored} Mentored
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-elevated border border-line text-fg-muted font-medium clinical-nums">
              ⚡ {stats.lanCount} LAN · ☁ {Math.max(0, stats.active - stats.lanCount)} Cloud
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setChimeMuted((v) => !v)}
            aria-label={chimeMuted ? 'Unmute help alerts' : 'Mute help alerts'}
            className="h-8 w-8 rounded-lg bg-elevated hover:bg-sunken border border-line flex items-center justify-center text-fg-muted hover:text-fg transition cursor-pointer"
          >
            {chimeMuted ? <BellOff className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
          </button>
          <ThemeSwitcher />
          <button
            type="button"
            onClick={async () => {
              await logoutStaff().catch(() => undefined);
              router.replace('/institution/staff');
            }}
            className="h-8 px-3 rounded-lg bg-elevated hover:bg-sunken border border-line text-xs font-semibold text-fg-muted hover:text-fg inline-flex items-center gap-1.5 transition cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden />
            <span>Sign out</span>
          </button>
        </div>
      </header>

      {/* Single-line Floor Toolbar */}
      <div className="border-b border-line/60 px-4 sm:px-6 py-2.5 bg-surface/60 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {session.canViewAllDepartments ? (
            <select
              aria-label="Filter by department"
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className="h-8 px-2.5 rounded-lg bg-canvas border border-line text-xs font-medium text-fg focus:outline-none focus:border-accent"
            >
              <option value="all">All Departments</option>
              {session.departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="h-8 px-2.5 rounded-lg bg-elevated border border-line text-xs font-medium text-fg-muted inline-flex items-center gap-1.5">
              <Lock className="w-3 h-3" aria-hidden />
              <span>{session.departments[0]?.name ?? 'Assigned Dept'}</span>
            </span>
          )}

          <div className="flex items-center gap-1 bg-elevated p-0.5 rounded-lg border border-line" role="group" aria-label="Global camera">
            {(['auto', 'intraoral', 'webcam', 'mobile'] as const).map((cam) => (
              <button
                key={cam}
                type="button"
                onClick={() => setGlobalCamera(cam)}
                className={`px-2 py-1 rounded-md text-[11px] font-medium capitalize transition cursor-pointer ${
                  globalCamera === cam ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
                }`}
              >
                {cam}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setNeedsHelpOnly((v) => !v)}
            className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition cursor-pointer ${
              needsHelpOnly
                ? 'bg-warning-soft border-warning/40 text-warning'
                : 'bg-canvas border-line text-fg-muted hover:text-fg'
            }`}
          >
            <Hand className="w-3.5 h-3.5" aria-hidden />
            <span>Needs Help ({stats.needHelp})</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative w-44 sm:w-56">
            <Search className="w-3.5 h-3.5 text-fg-subtle absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search chair, student..."
              className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-canvas border border-line text-xs text-fg placeholder:text-fg-subtle focus:outline-none focus:border-accent"
            />
          </div>
          <div className="hidden sm:flex items-center gap-1 bg-elevated p-0.5 rounded-lg border border-line" role="group" aria-label="Grid density">
            {(['2x2', '3x3', '4x4', '5x4'] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDensity(d)}
                className={`px-2 py-1 rounded-md text-[11px] font-medium transition cursor-pointer ${
                  density === d ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
                }`}
              >
                {d === '5x4' ? '5×4 (20)' : d.replace('x', '×')}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 1-to-20 Chair Grid */}
      <main className="flex-1 overflow-y-auto p-4 sm:p-6">
        {filteredChairs.length === 0 ? (
          <div className="h-full min-h-[300px] flex flex-col items-center justify-center text-center max-w-md mx-auto space-y-2">
            <div className="w-12 h-12 rounded-2xl bg-elevated border border-line flex items-center justify-center text-fg-muted">
              <Monitor className="w-6 h-6" aria-hidden />
            </div>
            <h2 className="font-display text-lg font-semibold text-fg">No active chairs on the floor</h2>
            <p className="text-sm text-fg-muted">
              Students opening chairs from <span className="font-mono text-xs">/institution</span> appear here automatically.
            </p>
          </div>
        ) : (
          <div className={`grid ${gridCols} gap-4`}>
            {filteredChairs.map((chair) => {
              const preview = previews[chair.roomId];
              const previewUrl = preview?.url ?? chair.preview?.dataUrl ?? null;
              const previewFeed = preview?.feedType ?? chair.preview?.feedType ?? 'intraoral';
              const transport = tileTransports[chair.roomId] ?? (chair.sameLanHint && chair.lanAllowed ? 'lan' : 'cloud');
              const help = chair.helpRequest?.active ? chair.helpRequest : null;
              const directedToMe = help?.targetStaffId === session.staffId;
              const tileCam = tileCameras[chair.roomId] ?? globalCamera;

              return (
                <div
                  key={chair.roomId}
                  ref={registerTileRef(chair.roomId)}
                  className={`group rounded-2xl bg-surface border overflow-hidden flex flex-col transition ${
                    help
                      ? 'border-warning ring-2 ring-warning/30 shadow-md'
                      : 'border-line hover:border-accent/50'
                  }`}
                >
                  {/* 16:9 Tile Preview */}
                  <div className="relative aspect-video bg-black overflow-hidden">
                    {previewUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={previewUrl} alt={`${chair.chairLabel || chair.roomId} live feed`} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center text-xs text-white/60 gap-1">
                        <Camera className="w-5 h-5 opacity-60" aria-hidden />
                        <span>Connecting preview...</span>
                      </div>
                    )}

                    {/* Top-left Transport & Camera Badges */}
                    <div className="absolute top-2 left-2 flex items-center gap-1.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold inline-flex items-center gap-1 backdrop-blur-md ${
                          transport === 'lan'
                            ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40'
                            : 'bg-black/60 text-white/80 border border-white/15'
                        }`}
                      >
                        {transport === 'lan' ? <Zap className="w-2.5 h-2.5" aria-hidden /> : <Cloud className="w-2.5 h-2.5" aria-hidden />}
                        <span>{transport === 'lan' ? 'LAN' : 'Cloud'}</span>
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-black/60 text-white/90 border border-white/15">
                        {FEED_LABEL[previewFeed]}
                      </span>
                    </div>

                    {/* Top-right Elapsed Timer */}
                    <span className="absolute top-2 right-2 px-2 py-0.5 rounded-full text-[10px] font-mono clinical-nums bg-black/65 text-white/90">
                      {formatElapsed(chair.createdAt, now)}
                    </span>

                    {/* Hover Per-Tile Camera Mini-Switcher */}
                    <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <div className="flex items-center gap-0.5 bg-black/75 backdrop-blur-md p-0.5 rounded-lg border border-white/15">
                        {(
                          [
                            { id: 'auto', label: 'Auto' },
                            { id: 'intraoral', label: 'IO' },
                            { id: 'webcam', label: 'Cam' },
                            { id: 'mobile', label: 'Mob' },
                          ] as const
                        ).map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setTileCamera(chair.roomId, c.id as TileCameraChoice);
                            }}
                            className={`px-1.5 py-0.5 rounded text-[10px] font-medium cursor-pointer ${
                              tileCam === c.id ? 'bg-accent text-accent-fg' : 'text-white/80 hover:text-white'
                            }`}
                          >
                            {c.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Card Body */}
                  <div className="p-3 space-y-2.5 flex-1 flex flex-col justify-between">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-semibold text-fg truncate">
                          {chair.chairLabel || chair.departmentLabel || chair.roomId}
                        </p>
                        <span className="text-[11px] font-mono text-fg-muted shrink-0">{chair.roomId}</span>
                      </div>
                      <p className="text-xs text-fg-muted truncate">
                        {chair.juniorName || 'Clinician'}{chair.departmentName ? ` · ${chair.departmentName}` : ''}
                      </p>
                    </div>

                    {help && (
                      <div className="p-2 rounded-xl bg-warning-soft border border-warning/30 space-y-1.5">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-[11px] font-semibold text-warning inline-flex items-center gap-1">
                            <Hand className="w-3 h-3" aria-hidden />
                            <span>{help.checkpoint}</span>
                          </span>
                          <span className="text-[10px] font-mono clinical-nums text-warning">
                            {formatElapsed(help.requestedAt, now)}
                          </span>
                        </div>
                        {directedToMe && (
                          <p className="text-[10px] font-semibold text-accent-soft-fg">Directed to You</p>
                        )}
                        {help.ackByName && (
                          <p className="text-[10px] text-success inline-flex items-center gap-1">
                            <Check className="w-3 h-3" aria-hidden /> Ack by {help.ackByName}
                          </p>
                        )}
                        <div className="flex items-center gap-1.5 pt-0.5">
                          {!help.ackByStaffId && (
                            <button
                              type="button"
                              onClick={() => ackHelpRequest(chair.roomId)}
                              className="px-2 py-1 rounded-md bg-surface border border-line text-[11px] font-medium text-fg hover:bg-elevated cursor-pointer"
                            >
                              Ack
                            </button>
                          )}
                          {onlineStaff.length > 1 && (
                            <select
                              aria-label="Reassign request"
                              value={help.targetStaffId ?? ''}
                              onChange={(e) => reassignHelpRequest(chair.roomId, e.target.value || null)}
                              className="h-6 px-1.5 rounded-md bg-surface border border-line text-[10px] text-fg"
                            >
                              <option value="">Any Staff</option>
                              {onlineStaff.map((st) => (
                                <option key={st.staffId} value={st.staffId}>
                                  {st.fullName}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-line/60">
                      <span className="text-[11px] text-fg-muted inline-flex items-center gap-1 truncate">
                        <Users className="w-3 h-3 shrink-0" aria-hidden />
                        <span className="truncate">
                          {chair.seniorPresent ? chair.seniorName || 'Mentored' : 'Available'}
                        </span>
                      </span>
                      <button
                        type="button"
                        disabled={joiningRoomId === chair.roomId}
                        onClick={() => handleChairClick(chair)}
                        className="h-8 px-3 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-60 text-accent-fg text-xs font-semibold inline-flex items-center gap-1 transition cursor-pointer shrink-0"
                      >
                        {joiningRoomId === chair.roomId ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <>
                            <span>{chair.seniorPresent ? 'Consult' : 'Join Chair'}</span>
                            <ArrowRight className="w-3.5 h-3.5" aria-hidden />
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* Occupied Chair Mutual Decision Modal */}
      <MotionModal
        isOpen={Boolean(occupiedModal)}
        onBackdropClick={() => {
          setOccupiedModal(null);
          setProposalPending(null);
        }}
        className="w-full max-w-md rounded-2xl bg-surface border border-line p-5 shadow-2xl space-y-4"
      >
        {occupiedModal && (
          <div className="space-y-4">
            <h2 className="font-display text-base font-semibold text-fg">
              {occupiedModal.chairLabel || occupiedModal.roomId} is currently mentored
            </h2>
            <p className="text-sm text-fg-muted">
              <strong className="text-fg">{occupiedModal.seniorName || 'Another Senior Staff'}</strong> is currently mentoring{' '}
              <strong className="text-fg">{occupiedModal.juniorName || 'this chair'}</strong>. Choose how you would like to proceed:
            </p>
            {proposalPending ? (
              <div className="p-4 rounded-xl bg-elevated border border-line flex items-center gap-3 text-sm text-fg">
                <Loader2 className="w-4 h-4 animate-spin text-accent shrink-0" />
                <span>Waiting for {occupiedModal.seniorName || 'active mentor'} to respond (up to 30s)...</span>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {effectivePolicy?.occupiedChairPolicy !== 'handover-only' && effectivePolicy?.occupiedChairPolicy !== 'block' && (
                  <button
                    type="button"
                    onClick={() => handlePropose('co-consult')}
                    className="p-3.5 rounded-xl bg-accent-soft border border-accent/40 text-left hover:bg-accent-soft/80 transition cursor-pointer"
                  >
                    <p className="text-sm font-semibold text-fg">Request Co-Consult</p>
                    <p className="text-xs text-fg-muted mt-0.5">Join together with full 2-way audio &amp; video.</p>
                  </button>
                )}
                {effectivePolicy?.occupiedChairPolicy !== 'block' && (
                  <button
                    type="button"
                    onClick={() => handlePropose('handover')}
                    className="p-3.5 rounded-xl bg-elevated border border-line text-left hover:bg-sunken transition cursor-pointer"
                  >
                    <p className="text-sm font-semibold text-fg">Request Takeover</p>
                    <p className="text-xs text-fg-muted mt-0.5">Ask active mentor to hand over the chair to you.</p>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </MotionModal>
    </div>
  );
}
