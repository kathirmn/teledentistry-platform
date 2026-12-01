'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { ParticipantRole, Participant } from '@/lib/webrtc-types';
import { useSessionTimer } from '@/hooks/useSessionTimer';
import {
  Mic,
  MicOff,
  Camera,
  Smartphone,
  FolderOpen,
  MessageSquare,
  Copy,
  Check,
  Settings,
  PhoneOff,
  Sparkles,
  ChevronDown,
  MonitorUp,
  Circle,
  Link2,
  MoreHorizontal,
  Video,
} from 'lucide-react';

export type PeerLinkState = 'connected' | 'connecting' | 'reconnecting' | 'failed' | 'absent';
export interface PeerLink {
  /** e.g. "Specialist" | "Mobile" */
  label: string;
  state: PeerLinkState;
}

export interface AudioDeviceOption {
  deviceId: string;
  label: string;
}

export interface SessionHeaderProps {
  roomId: string;
  role: ParticipantRole;
  participantName: string;
  participants: Participant[];
  isAudioMuted: boolean;
  onToggleAudio: () => void;
  onTriggerSnapshot: () => void;
  onOpenMobileModal: () => void;
  onOpenDeviceModal: () => void;
  onOpenGallery: () => void;
  onOpenChat: () => void;
  snapshotCount: number;
  unreadChatCount: number;
  /** Opens the wrap-up flow (WrapUpModal). Must NOT navigate away directly. */
  onEndCall: () => void;
  /** Per-peer link status pills (replaces the old single global ICE badge). */
  links?: PeerLink[];
  /** Copies the specialist invite link (junior only). May be async; reject/throw shows a failure state. */
  onCopyInvite?: () => void | Promise<void>;
  /** Recording HUD (e.g. red "REC 00:14:22 | Local Disk" pill) rendered beside the timer. */
  recordingSlot?: React.ReactNode;
  /** Epoch ms the consultation began (defaults to header mount). */
  sessionStartedAt?: number;
  onOpenRecording?: () => void;
  isRecording?: boolean;
  onShareScreen?: () => void;
  isScreenSharing?: boolean;
  /** Hide the share button on unsupported browsers. */
  screenShareSupported?: boolean;
  /** Opens Settings / Diagnostics (theme, snapshot behaviour, shortcuts legend). */
  onOpenSettings?: () => void;
  /** Mic/speaker quick menu (chevron next to the mic button). */
  micDevices?: AudioDeviceOption[];
  selectedMicId?: string;
  onSelectMic?: (deviceId: string) => void;
  speakerDevices?: AudioDeviceOption[];
  selectedSpeakerId?: string;
  onSelectSpeaker?: (deviceId: string) => void;
  speakerSelectionSupported?: boolean;
}

const LINK_STYLE: Record<PeerLinkState, { dot: string; box: string; word: string }> = {
  connected: { dot: 'bg-emerald-400', box: 'bg-emerald-950/70 text-emerald-200 border-emerald-800', word: 'Live' },
  connecting: { dot: 'bg-amber-400 motion-safe:animate-pulse', box: 'bg-amber-950/70 text-amber-200 border-amber-800', word: 'Connecting' },
  reconnecting: { dot: 'bg-amber-400 motion-safe:animate-pulse', box: 'bg-amber-950/70 text-amber-200 border-amber-800', word: 'Reconnecting' },
  failed: { dot: 'bg-rose-500', box: 'bg-rose-950/70 text-rose-200 border-rose-800', word: 'Failed' },
  absent: { dot: 'bg-slate-500', box: 'bg-slate-900 text-slate-400 border-slate-700', word: 'Not connected' },
};

const FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 focus-visible:ring-offset-1 focus-visible:ring-offset-slate-950';
const BASE_BTN = `relative inline-flex items-center justify-center gap-1.5 h-9 min-w-9 px-2 min-[1440px]:px-3 rounded-lg border text-xs font-semibold transition ${FOCUS}`;
const NEUTRAL = 'bg-slate-900 text-slate-200 border-slate-700 hover:bg-slate-800';

interface ActionDef {
  key: string;
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  className?: string;
  badge?: number;
  pressed?: boolean;
  show: boolean;
}

function useOutsideClose(ref: React.RefObject<HTMLElement>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [ref, open, close]);
}

export function SessionHeader({
  roomId,
  role,
  participantName,
  participants,
  isAudioMuted,
  onToggleAudio,
  onTriggerSnapshot,
  onOpenMobileModal,
  onOpenDeviceModal,
  onOpenGallery,
  onOpenChat,
  snapshotCount,
  unreadChatCount,
  onEndCall,
  links = [],
  onCopyInvite,
  recordingSlot,
  sessionStartedAt,
  onOpenRecording,
  isRecording = false,
  onShareScreen,
  isScreenSharing = false,
  screenShareSupported = true,
  onOpenSettings,
  micDevices = [],
  selectedMicId = '',
  onSelectMic,
  speakerDevices = [],
  selectedSpeakerId = '',
  onSelectSpeaker,
  speakerSelectionSupported = true,
}: SessionHeaderProps) {
  const { formatted } = useSessionTimer(sessionStartedAt);
  const [copiedRoom, setCopiedRoom] = useState(false);
  const [inviteState, setInviteState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [micMenuOpen, setMicMenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const micRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const closeMic = useCallback(() => setMicMenuOpen(false), []);
  const closeMore = useCallback(() => setMoreOpen(false), []);
  useOutsideClose(micRef, micMenuOpen, closeMic);
  useOutsideClose(moreRef, moreOpen, closeMore);

  const isJunior = role === 'junior-dentist';

  const copyRoomCode = async () => {
    try {
      await navigator.clipboard.writeText(roomId);
      setCopiedRoom(true);
      setTimeout(() => setCopiedRoom(false), 2000);
    } catch {
      /* clipboard blocked */
    }
  };

  const copyInvite = async () => {
    if (!onCopyInvite) return;
    try {
      await onCopyInvite();
      setInviteState('copied');
    } catch {
      setInviteState('failed');
    }
    setTimeout(() => setInviteState('idle'), 2500);
  };

  const hasMicMenu = micDevices.length > 0 || speakerDevices.length > 0;

  // Center + right actions as data so the same set renders inline (>=1024px) or inside the overflow menu (<1024px)
  const centerActions: ActionDef[] = [
    {
      key: 'cams',
      label: 'USB Cams',
      icon: <Video className="w-4 h-4" />,
      onClick: onOpenDeviceModal,
      className: NEUTRAL,
      show: isJunior,
    },
    {
      key: 'mobile',
      label: 'Mobile QR',
      icon: <Smartphone className="w-4 h-4 text-purple-400" />,
      onClick: onOpenMobileModal,
      className: 'bg-purple-950/40 text-purple-200 border-purple-800 hover:bg-purple-900/50',
      show: isJunior,
    },
    {
      key: 'share',
      label: isScreenSharing ? 'Stop sharing' : 'Share X-ray',
      icon: <MonitorUp className="w-4 h-4" />,
      onClick: onShareScreen ?? (() => undefined),
      pressed: isScreenSharing,
      className: isScreenSharing ? 'bg-cyan-900/60 text-cyan-100 border-cyan-600' : NEUTRAL,
      show: !!onShareScreen && screenShareSupported,
    },
    {
      key: 'record',
      label: isRecording ? 'Recording' : 'Record',
      icon: <Circle className={`w-4 h-4 ${isRecording ? 'fill-rose-500 text-rose-500' : 'text-rose-400'}`} />,
      onClick: onOpenRecording ?? (() => undefined),
      pressed: isRecording,
      className: isRecording ? 'bg-rose-950/60 text-rose-100 border-rose-700' : NEUTRAL,
      show: !!onOpenRecording,
    },
  ];
  const rightActions: ActionDef[] = [
    {
      key: 'files',
      label: 'Case Files',
      icon: <FolderOpen className="w-4 h-4 text-amber-400" />,
      onClick: onOpenGallery,
      badge: snapshotCount,
      className: NEUTRAL,
      show: true,
    },
    {
      key: 'settings',
      label: 'Settings',
      icon: <Settings className="w-4 h-4" />,
      onClick: onOpenSettings ?? (() => undefined),
      className: NEUTRAL,
      show: !!onOpenSettings,
    },
  ];

  const renderAction = (a: ActionDef, inMenu: boolean) => {
    const aria = a.badge && a.badge > 0 ? `${a.label} (${a.badge})` : a.label;
    if (inMenu) {
      return (
        <button
          key={a.key}
          type="button"
          role="menuitem"
          onClick={() => {
            setMoreOpen(false);
            a.onClick();
          }}
          className={`w-full flex items-center gap-2 px-3 py-2 text-sm text-left text-slate-200 hover:bg-slate-800 rounded-md ${FOCUS}`}
        >
          {a.icon}
          <span className="flex-1">{a.label}</span>
          {a.badge ? <span className="px-1.5 rounded-full bg-cyan-500 text-slate-950 text-xs font-bold font-mono">{a.badge}</span> : null}
        </button>
      );
    }
    return (
      <button
        key={a.key}
        type="button"
        onClick={a.onClick}
        title={aria}
        aria-label={aria}
        aria-pressed={a.pressed}
        className={`${BASE_BTN} ${a.className ?? NEUTRAL}`}
      >
        {a.icon}
        <span className="hidden min-[1440px]:inline whitespace-nowrap">{a.label}</span>
        {a.badge && a.badge > 0 ? (
          <span className="flex items-center justify-center min-w-[1.25rem] px-1 bg-cyan-500 text-slate-950 text-xs font-bold rounded-full font-mono">
            {a.badge}
          </span>
        ) : null}
      </button>
    );
  };

  const visibleCenter = centerActions.filter((a) => a.show);
  const visibleRight = rightActions.filter((a) => a.show);
  const overflowItems = [...visibleCenter, ...visibleRight];

  return (
    <header className="flex items-center gap-2 px-3 min-[1440px]:px-4 py-2 bg-slate-950 border-b border-slate-800 text-slate-100 select-none">
      {/* LEFT: brand, room, invite, timer, recording, link pills */}
      <div className="flex-1 min-w-0 flex items-center gap-2 min-[1440px]:gap-3">
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-cyan-600 to-teal-400 flex items-center justify-center shadow-md" aria-hidden="true">
            <Sparkles className="w-4 h-4 text-slate-950" />
          </div>
          <div className="hidden xl:block leading-tight">
            <h1 className="text-sm font-extrabold tracking-tight text-white">TELEDENTISTRY</h1>
            <p className="hidden min-[1536px]:block text-xs text-slate-400">
              {participantName} · {role === 'senior-doctor' ? 'Senior Specialist' : 'Junior Clinician'} · {participants.length + 1} present
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0 text-xs font-mono text-slate-300">
          <span className="hidden sm:inline text-slate-400">Room</span>
          <strong className="text-slate-100">{roomId}</strong>
          <button
            type="button"
            onClick={copyRoomCode}
            title="Copy room code"
            aria-label="Copy room code"
            className={`p-1.5 rounded text-slate-400 hover:text-cyan-300 ${FOCUS}`}
          >
            {copiedRoom ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
          {isJunior && onCopyInvite && (
            <button
              type="button"
              onClick={copyInvite}
              title="Copy specialist invite link"
              aria-label="Copy specialist invite link"
              className={`inline-flex items-center gap-1.5 h-8 px-2 rounded-lg border text-xs font-semibold font-sans ${FOCUS} ${
                inviteState === 'failed'
                  ? 'bg-rose-950/60 border-rose-800 text-rose-200'
                  : inviteState === 'copied'
                  ? 'bg-emerald-950/60 border-emerald-800 text-emerald-200'
                  : 'bg-cyan-950/50 border-cyan-800 text-cyan-200 hover:bg-cyan-900/60'
              }`}
            >
              {inviteState === 'copied' ? <Check className="w-3.5 h-3.5" /> : <Link2 className="w-3.5 h-3.5" />}
              <span className="hidden min-[1440px]:inline whitespace-nowrap">
                {inviteState === 'copied' ? 'Link copied' : inviteState === 'failed' ? 'Copy failed' : 'Copy specialist invite link'}
              </span>
            </button>
          )}
        </div>

        <span className="shrink-0 text-sm font-mono font-semibold text-emerald-400 tabular-nums" aria-label={`Session time ${formatted}`}>
          {formatted}
        </span>

        {recordingSlot && <div className="shrink-0">{recordingSlot}</div>}

        {links.length > 0 && (
          <ul className="hidden sm:flex items-center gap-1.5 min-w-0" aria-label="Connection status">
            {links.map((l) => {
              const st = LINK_STYLE[l.state];
              const compact = l.state === 'connected' || l.state === 'absent';
              return (
                <li
                  key={l.label}
                  title={`${l.label}: ${st.word}`}
                  className={`inline-flex items-center gap-1.5 h-7 px-2 rounded-full border text-xs font-medium ${st.box}`}
                >
                  <span className={`w-2 h-2 rounded-full ${st.dot}`} aria-hidden="true" />
                  <span className={compact ? 'hidden min-[1440px]:inline' : ''}>{l.label}</span>
                  {!compact && <span className="hidden min-[1440px]:inline opacity-80">· {st.word}</span>}
                  <span className="sr-only">
                    {l.label} {st.word}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* CENTER: primary clinical actions */}
      <div className="shrink-0 flex items-center gap-1.5" role="group" aria-label="Clinical actions">
        <div ref={micRef} className="relative flex">
          <button
            type="button"
            onClick={onToggleAudio}
            title={isAudioMuted ? 'Unmute microphone' : 'Mute microphone'}
            aria-label={isAudioMuted ? 'Unmute microphone' : 'Mute microphone'}
            aria-pressed={isAudioMuted}
            className={`${BASE_BTN} ${hasMicMenu ? 'rounded-r-none border-r-0' : ''} ${
              isAudioMuted ? 'bg-rose-950/60 text-rose-200 border-rose-800 hover:bg-rose-900/60' : NEUTRAL
            }`}
          >
            {isAudioMuted ? <MicOff className="w-4 h-4 text-rose-400" /> : <Mic className="w-4 h-4 text-emerald-400" />}
            <span className="hidden min-[1440px]:inline whitespace-nowrap">{isAudioMuted ? 'Muted' : 'Mic'}</span>
          </button>
          {hasMicMenu && (
            <>
              <button
                type="button"
                onClick={() => setMicMenuOpen((o) => !o)}
                aria-label="Microphone and speaker settings"
                aria-haspopup="true"
                aria-expanded={micMenuOpen}
                title="Microphone and speaker settings"
                className={`h-9 w-7 inline-flex items-center justify-center rounded-r-lg border text-slate-300 ${FOCUS} ${
                  isAudioMuted ? 'bg-rose-950/60 border-rose-800 hover:bg-rose-900/60' : 'bg-slate-900 border-slate-700 hover:bg-slate-800'
                }`}
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
              {micMenuOpen && (
                <div
                  role="dialog"
                  aria-label="Audio devices"
                  className="absolute left-0 top-full mt-2 z-50 w-72 p-3 space-y-3 rounded-xl border border-slate-700 bg-slate-900 shadow-2xl text-xs"
                >
                  {micDevices.length > 0 && onSelectMic && (
                    <label className="block">
                      <span className="block mb-1 font-semibold text-slate-300">Microphone</span>
                      <select
                        value={selectedMicId}
                        onChange={(e) => onSelectMic(e.target.value)}
                        className={`w-full bg-slate-950 border border-slate-700 rounded-lg p-2 text-slate-200 ${FOCUS}`}
                      >
                        {micDevices.map((d) => (
                          <option key={d.deviceId} value={d.deviceId}>
                            {d.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {speakerDevices.length > 0 && onSelectSpeaker && speakerSelectionSupported && (
                    <label className="block">
                      <span className="block mb-1 font-semibold text-slate-300">Speaker</span>
                      <select
                        value={selectedSpeakerId}
                        onChange={(e) => onSelectSpeaker(e.target.value)}
                        className={`w-full bg-slate-950 border border-slate-700 rounded-lg p-2 text-slate-200 ${FOCUS}`}
                      >
                        <option value="">System default</option>
                        {speakerDevices.map((d) => (
                          <option key={d.deviceId} value={d.deviceId}>
                            {d.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {isJunior && (
                    <button
                      type="button"
                      onClick={() => {
                        setMicMenuOpen(false);
                        onOpenDeviceModal();
                      }}
                      className={`w-full text-left px-2 py-1.5 rounded-md text-cyan-300 hover:bg-slate-800 ${FOCUS}`}
                    >
                      More device settings…
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Inline (>= 1024px) */}
        <div className="hidden lg:flex items-center gap-1.5">{visibleCenter.map((a) => renderAction(a, false))}</div>

        <button
          type="button"
          onClick={onTriggerSnapshot}
          title="Freeze / Snapshot (Space)"
          aria-label="Freeze and capture snapshot (shortcut: Space)"
          className={`${BASE_BTN} bg-cyan-600 hover:bg-cyan-500 text-white border-cyan-500 shadow-lg active:scale-95`}
        >
          <Camera className="w-4 h-4" />
          <span className="hidden min-[1440px]:inline whitespace-nowrap">Freeze / Snapshot</span>
        </button>
      </div>

      {/* RIGHT: files, chat, settings, overflow, end call */}
      <div className="flex-1 min-w-0 flex items-center justify-end gap-1.5">
        <div className="hidden lg:flex items-center gap-1.5">{visibleRight.map((a) => renderAction(a, false))}</div>

        <button
          type="button"
          onClick={onOpenChat}
          title="Open clinical chat"
          aria-label={unreadChatCount > 0 ? `Open clinical chat, ${unreadChatCount} unread` : 'Open clinical chat'}
          className={`${BASE_BTN} ${NEUTRAL}`}
        >
          <MessageSquare className="w-4 h-4" />
          <span className="hidden min-[1440px]:inline">Chat</span>
          {unreadChatCount > 0 && (
            <span className="flex items-center justify-center min-w-[1.25rem] px-1 bg-cyan-400 text-slate-950 text-xs font-bold rounded-full font-mono">
              {unreadChatCount > 99 ? '99+' : unreadChatCount}
            </span>
          )}
        </button>

        {/* Overflow (< 1024px) */}
        {overflowItems.length > 0 && (
          <div ref={moreRef} className="relative lg:hidden">
            <button
              type="button"
              onClick={() => setMoreOpen((o) => !o)}
              aria-label="More actions"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              title="More actions"
              className={`${BASE_BTN} ${NEUTRAL}`}
            >
              <MoreHorizontal className="w-4 h-4" />
              {snapshotCount > 0 && <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-cyan-400" aria-hidden="true" />}
            </button>
            {moreOpen && (
              <div role="menu" className="absolute right-0 top-full mt-2 z-50 w-56 p-1.5 rounded-xl border border-slate-700 bg-slate-900 shadow-2xl">
                {overflowItems.map((a) => renderAction(a, true))}
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={onEndCall}
          title="End consultation"
          aria-label="End consultation"
          className={`${BASE_BTN} bg-rose-950/50 text-rose-200 border-rose-800 hover:bg-rose-800/70`}
        >
          <PhoneOff className="w-4 h-4" />
          <span className="hidden min-[1440px]:inline whitespace-nowrap">End</span>
        </button>
      </div>
    </header>
  );
}
