'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, m } from 'framer-motion';
import { POPOVER_MOTION, SPRING_SNAPPY } from '@/lib/motion';
import { ParticipantRole } from '@/lib/webrtc-types';
import { useSessionTimer } from '@/hooks/useSessionTimer';
import type { LowBandwidthStats } from '@/components/clinical/LowBandwidthBanner';
import {
  Activity,
  Check,
  Copy,
  Eraser,
  FolderOpen,
  LayoutGrid,
  Link2,
  MessageSquare,
  Settings,
  Sliders,
} from 'lucide-react';

export type PeerLinkState = 'connected' | 'connecting' | 'reconnecting' | 'failed' | 'absent';
export interface PeerLink {
  label: string;
  state: PeerLinkState;
}

export type DockTab = 'feeds' | 'case' | 'chat';

export interface SessionHeaderProps {
  roomId: string;
  role: ParticipantRole;
  links?: PeerLink[];
  onCopyInvite?: () => void | Promise<void>;
  recordingSlot?: React.ReactNode;
  sessionStartedAt?: number;
  networkStats: LowBandwidthStats;
  qualityLimitationReason?: string | null;
  remoteProtectionBy?: string | null;
  onToggleForceLowBandwidth: () => void;
  hasLiveMarkings?: boolean;
  onClearMarkings?: () => void;
  dockOpen: boolean;
  dockTab: DockTab;
  onSelectDockTab: (tab: DockTab) => void;
  snapshotCount: number;
  unreadChatCount: number;
  onOpenSettings?: () => void;
  institutionLeftSlot?: React.ReactNode;
}

const LINK_STYLE: Record<PeerLinkState, { dot: string; text: string; word: string }> = {
  connected: { dot: 'bg-success', text: 'text-fg', word: 'Live' },
  connecting: { dot: 'bg-warning motion-safe:animate-pulse', text: 'text-fg-muted', word: 'Connecting' },
  reconnecting: { dot: 'bg-warning motion-safe:animate-pulse', text: 'text-warning', word: 'Reconnecting' },
  failed: { dot: 'bg-danger', text: 'text-danger', word: 'Failed' },
  absent: { dot: 'bg-fg-subtle', text: 'text-fg-muted', word: 'Waiting' },
};

function BrandMark() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="text-accent shrink-0">
      <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" stroke="currentColor" strokeWidth="1.75" />
      <path d="M12 7.25v9.5M7.25 12h9.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

const num = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

export function SessionHeader({
  roomId,
  role,
  links = [],
  onCopyInvite,
  recordingSlot,
  sessionStartedAt,
  networkStats,
  qualityLimitationReason: _qualityLimitationReason = null,
  remoteProtectionBy = null,
  onToggleForceLowBandwidth,
  hasLiveMarkings = false,
  onClearMarkings,
  dockOpen,
  dockTab,
  onSelectDockTab,
  snapshotCount,
  unreadChatCount,
  onOpenSettings,
  institutionLeftSlot,
}: SessionHeaderProps) {
  const { formatted } = useSessionTimer(sessionStartedAt);
  const [copiedRoom, setCopiedRoom] = useState(false);
  const [inviteState, setInviteState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [netOpen, setNetOpen] = useState(false);
  const [netPos, setNetPos] = useState<{ top: number; left: number }>({ top: 60, left: 16 });
  const netRef = useRef<HTMLDivElement>(null);
  const netBtnRef = useRef<HTMLButtonElement>(null);
  const netPopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!netOpen) return;
    const updatePos = () => {
      const rect = netBtnRef.current?.getBoundingClientRect();
      if (!rect) return;
      const left = Math.max(12, Math.min(rect.right - 288, window.innerWidth - 300));
      setNetPos({ top: rect.bottom + 8, left });
    };
    updatePos();
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (netRef.current?.contains(target) || netPopoverRef.current?.contains(target)) return;
      setNetOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNetOpen(false);
    };
    window.addEventListener('resize', updatePos);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', updatePos);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [netOpen]);

  const copyRoomCode = () => {
    navigator.clipboard.writeText(roomId).catch(() => {});
    setCopiedRoom(true);
    setTimeout(() => setCopiedRoom(false), 2000);
  };

  const copyInvite = async () => {
    if (!onCopyInvite) return;
    try {
      await onCopyInvite();
      setInviteState('copied');
      setTimeout(() => setInviteState('idle'), 2500);
    } catch {
      setInviteState('failed');
      setTimeout(() => setInviteState('idle'), 3000);
    }
  };

  const stage = networkStats.activeStage ?? (networkStats.activeTier === 'critical' ? 'survival' : networkStats.activeTier === 'moderate' ? 'balanced' : 'optimal');
  const tierMeta = (() => {
    switch (stage) {
      case 'lan-ultra':
        return { dot: 'bg-emerald-400', label: '⚡ LAN Ultra', full: 'Campus LAN · Ultra HD' };
      case 'balanced':
        return { dot: 'bg-warning', label: 'Balanced', full: 'Hotspot Balanced' };
      case 'shed-1':
        return { dot: 'bg-warning', label: '1 Paused', full: '1 Feed Paused' };
      case 'shed-2':
        return { dot: 'bg-danger', label: '2 Paused', full: '2 Feeds Paused' };
      case 'survival':
        return { dot: 'bg-danger', label: 'Survival', full: 'Survival Mode' };
      default:
        return { dot: 'bg-success', label: 'Optimal', full: 'Optimal' };
    }
  })();

  const visibleLinks = links.filter((l) => !(l.label === 'Mobile' && l.state === 'absent'));
  const dockBtn = (tab: DockTab, label: string, ariaLabel: string, icon: React.ReactNode, badge?: number) => {
    const active = dockOpen && dockTab === tab;
    return (
      <button
        type="button"
        onClick={() => onSelectDockTab(tab)}
        aria-label={ariaLabel}
        aria-pressed={active}
        className={`relative h-9 px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
          active
            ? 'text-accent-soft-fg border-accent/50'
            : 'bg-elevated hover:bg-sunken text-fg-muted hover:text-fg border-line'
        }`}
      >
        {active && (
          <m.span
            layoutId="header-dock-pill"
            transition={SPRING_SNAPPY}
            className="absolute inset-0 rounded-lg bg-accent-soft"
            aria-hidden
          />
        )}
        <span className="relative z-10 inline-flex items-center gap-1.5">
          {icon}
          <span className="hidden md:inline">{label}</span>
          {typeof badge === 'number' && badge > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-accent text-accent-fg text-[11px] font-mono font-bold leading-none clinical-nums">
              {badge}
            </span>
          )}
        </span>
      </button>
    );
  };

  return (
    <header className="h-[52px] shrink-0 bg-surface border-b border-line px-3 sm:px-4 flex items-center justify-between gap-2 select-none z-30">
      {/* Left: Brand, Room Code, Invite (Junior), Timer, Recording HUD, Peer Status */}
      <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
        <BrandMark />

        <button
          type="button"
          onClick={copyRoomCode}
          title="Copy room code"
          aria-label={`Copy room code ${roomId}`}
          className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-elevated hover:bg-sunken border border-line text-xs font-mono font-semibold text-fg clinical-nums transition cursor-pointer shrink-0"
        >
          <span>{roomId}</span>
          {copiedRoom ? <Check className="w-3.5 h-3.5 text-success" aria-hidden /> : <Copy className="w-3.5 h-3.5 text-fg-subtle" aria-hidden />}
        </button>

        {role === 'junior-dentist' && onCopyInvite && (
          <button
            type="button"
            onClick={() => void copyInvite()}
            aria-label="Copy specialist invite link"
            className="hidden sm:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-elevated hover:bg-sunken border border-line text-xs font-semibold text-fg transition cursor-pointer shrink-0"
          >
            {inviteState === 'copied' ? <Check className="w-3.5 h-3.5 text-success" aria-hidden /> : <Link2 className="w-3.5 h-3.5 text-accent" aria-hidden />}
            <span>{inviteState === 'copied' ? 'Copied' : inviteState === 'failed' ? 'Copy failed' : 'Copy Invite'}</span>
          </button>
        )}

        {institutionLeftSlot}

        <time
          aria-label={`Session elapsed ${formatted}`}
          className="hidden md:inline-block font-mono text-xs font-semibold text-fg-muted clinical-nums px-1.5"
        >
          {formatted}
        </time>

        {recordingSlot}

        {visibleLinks.length > 0 && (
          <ul className="hidden lg:flex items-center gap-1.5 pl-2 border-l border-line" aria-label="Connection status">
            {visibleLinks.map((l) => {
              const st = LINK_STYLE[l.state];
              return (
                <li
                  key={l.label}
                  className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full bg-elevated border border-line text-xs font-medium"
                >
                  <span className={`w-2 h-2 rounded-full ${st.dot}`} aria-hidden />
                  <span className={st.text}>
                    {l.label === 'Specialist' && l.state === 'absent' ? 'Waiting for specialist' : `${l.label} ${st.word}`}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Right: Connection Quality Pill + Popover, Conditional Clear Markings, Dock Tabs, Settings */}
      <div className="flex items-center gap-1.5 shrink-0">
        {hasLiveMarkings && onClearMarkings && (
          <button
            type="button"
            onClick={onClearMarkings}
            className="h-9 px-2.5 rounded-lg bg-elevated hover:bg-sunken border border-line text-xs font-semibold text-fg inline-flex items-center gap-1.5 transition cursor-pointer"
          >
            <Eraser className="w-3.5 h-3.5 text-accent" aria-hidden />
            <span className="hidden sm:inline">Clear markings</span>
          </button>
        )}

        {/* Compact Connection Quality Pill */}
        <div ref={netRef} className="relative">
          <button
            ref={netBtnRef}
            type="button"
            onClick={() => setNetOpen((v) => !v)}
            aria-expanded={netOpen}
            aria-label="Network quality and low-bandwidth controls"
            className="h-9 px-2.5 rounded-lg bg-elevated hover:bg-sunken border border-line text-xs font-medium text-fg inline-flex items-center gap-1.5 transition cursor-pointer"
          >
            <span className={`w-2 h-2 rounded-full ${tierMeta.dot}`} aria-hidden />
            <span className="hidden sm:inline">{tierMeta.label}</span>
            {num(networkStats.rttMs) && (
              <span className="hidden xl:inline font-mono text-fg-subtle clinical-nums">· {Math.round(networkStats.rttMs)}ms</span>
            )}
          </button>

          {typeof document !== 'undefined' &&
            createPortal(
              <AnimatePresence>
                {netOpen && (
                  <m.div
                    ref={netPopoverRef}
                    style={{ top: netPos.top, left: netPos.left, transformOrigin: 'top right' }}
                    {...POPOVER_MOTION}
                    className="fixed w-72 rounded-xl bg-surface/95 glass-specular border border-line p-3.5 shadow-2xl z-[120] space-y-3 text-xs"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center gap-1.5 font-semibold text-fg whitespace-nowrap">
                        <Activity className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden />
                        <span>Local Link · {tierMeta.full}</span>
                      </div>

                      {(stage !== 'optimal' || remoteProtectionBy) && (
                        <div className="flex flex-col gap-1.5">
                          <span className="w-full px-2.5 py-1 rounded-lg bg-accent-soft text-accent-soft-fg text-[11px] font-semibold">
                            Audio + Intraoral Protected
                          </span>
                          {remoteProtectionBy && (
                            <span className="w-full px-2.5 py-1 rounded-lg bg-warning-soft border border-warning/30 text-[11px] font-medium text-warning">
                              Protection active · set by {remoteProtectionBy}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    <dl className="grid grid-cols-3 gap-2 bg-elevated border border-line rounded-lg p-2 font-mono clinical-nums">
                      <div>
                        <dt className="text-[11px] text-fg-subtle">RTT</dt>
                        <dd className="text-fg font-semibold">{num(networkStats.rttMs) ? `${Math.round(networkStats.rttMs)}ms` : '--'}</dd>
                      </div>
                      <div>
                        <dt className="text-[11px] text-fg-subtle">Loss</dt>
                        <dd className="text-fg font-semibold">{num(networkStats.packetLossPercent) ? `${networkStats.packetLossPercent.toFixed(1)}%` : '--'}</dd>
                      </div>
                      <div>
                        <dt className="text-[11px] text-fg-subtle">Your uplink</dt>
                        <dd className="text-fg font-semibold">
                          {num(networkStats.currentUplinkKbps) && networkStats.currentUplinkKbps > 0
                            ? `${Math.round(networkStats.currentUplinkKbps)} kbps`
                            : '—'}
                        </dd>
                      </div>
                    </dl>

                    <button
                      type="button"
                      onClick={onToggleForceLowBandwidth}
                      aria-pressed={networkStats.forcedLowBandwidth}
                      className={`w-full min-h-[38px] flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer ${
                        networkStats.forcedLowBandwidth
                          ? 'bg-accent text-accent-fg border-accent'
                          : 'bg-elevated hover:bg-sunken text-fg border-line'
                      }`}
                    >
                      <Sliders className="w-3.5 h-3.5" aria-hidden />
                      <span>{networkStats.forcedLowBandwidth ? 'Low-BW mode: FORCED ON' : 'Low-BW mode: AUTO'}</span>
                    </button>
                  </m.div>
                )}
              </AnimatePresence>,
              document.body
            )}
        </div>

        {/* Workspace Dock Tabs */}
        {dockBtn('feeds', 'Feeds', 'Secondary Feeds', <LayoutGrid className="w-3.5 h-3.5" aria-hidden />)}
        {dockBtn('case', 'Case', `Case Files (${snapshotCount})`, <FolderOpen className="w-3.5 h-3.5" aria-hidden />, snapshotCount)}
        {dockBtn('chat', 'Chat', 'Open clinical chat', <MessageSquare className="w-3.5 h-3.5" aria-hidden />, unreadChatCount)}

        {onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Settings"
            title="Settings"
            className="h-9 w-9 rounded-lg bg-elevated hover:bg-sunken border border-line text-fg-muted hover:text-fg inline-flex items-center justify-center transition cursor-pointer"
          >
            <Settings className="w-4 h-4" aria-hidden />
          </button>
        )}
      </div>
    </header>
  );
}
