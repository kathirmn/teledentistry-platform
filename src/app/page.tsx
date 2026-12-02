'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, Check, Copy, GraduationCap, Loader2, ShieldCheck, Stethoscope } from 'lucide-react';
import type { ParticipantRole } from '@/lib/webrtc-types';
import {
  ApiError,
  createRoom,
  isValidRoomId,
  joinRoom,
  normalizeRoomId,
  parseInviteInput,
  storeRoomToken,
} from '@/lib/lobby-api';
import { PreCallPanel } from '@/components/ui/PreCallPanel';
import { ConsentNotice } from '@/components/ui/ConsentNotice';
import { ThemeSwitcher } from '@/components/ui/ThemeProvider';
import { ShortcutsLegend } from '@/components/ui/ShortcutsLegend';
import { useToast } from '@/components/ui/Toast';

interface CreatedRoom {
  roomId: string;
  token: string;
  inviteUrl: string;
}

const INPUT_CLS =
  'w-full min-h-[44px] bg-surface border border-line rounded-xl px-4 py-2.5 text-sm text-fg placeholder:text-fg-subtle focus:outline-none focus:border-accent transition';

const PRIMARY_BTN =
  'w-full min-h-[48px] flex items-center justify-center gap-2 py-3 px-6 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-accent-fg font-bold text-sm transition cursor-pointer';

const SECONDARY_BTN =
  'min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-surface hover:bg-elevated border border-line text-fg font-semibold text-xs transition cursor-pointer';

export default function LobbyPage() {
  const router = useRouter();
  const toast = useToast();
  const mainRef = useRef<HTMLElement>(null);

  const [role, setRole] = useState<ParticipantRole>('junior-dentist');
  const [userName, setUserName] = useState('');
  // roomId is initialised ONCE from the deep link and never reset on role change.
  const [roomId, setRoomId] = useState('');
  const [inviteToken, setInviteToken] = useState('');
  const [inviteText, setInviteText] = useState('');
  const [deepLinked, setDeepLinked] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<CreatedRoom | null>(null);
  const [copied, setCopied] = useState(false);
  const initRef = useRef(false);

  // Reset scroll to top on mount (prevents post-call scroll offset)
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    if (initRef.current) return;
    initRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const room = params.get('room');
    const invite = params.get('invite');
    if (room) setRoomId(normalizeRoomId(room));
    if (invite) setInviteToken(invite);
    if (room || invite) {
      setRole('senior-doctor');
      setDeepLinked(true);
      try {
        window.history.replaceState(null, '', window.location.pathname);
      } catch {
        /* ignore */
      }
    }
  }, []);

  const onInvitePaste = useCallback((value: string) => {
    setInviteText(value);
    const parsed = parseInviteInput(value);
    if (parsed.room) {
      setRoomId(parsed.room);
      setRoomError(null);
    }
    if (parsed.invite) setInviteToken(parsed.invite);
  }, []);

  const handleRoomChange = (v: string) => {
    setRoomId(v.toUpperCase());
    setRoomError(null);
  };

  const validateRoom = (): boolean => {
    if (!isValidRoomId(roomId)) {
      setRoomError('Room code must look like CASE-ABC123 (6 letters or digits).');
      return false;
    }
    setRoomError(null);
    return true;
  };

  const describe = (err: unknown): string => {
    if (err instanceof ApiError) {
      if (err.status === 401 || err.status === 403 || err.code === 'UNAUTHORIZED') {
        return 'This invite link is invalid or has expired. Ask the clinic for a fresh link.';
      }
      if (err.status === 404) return 'Room not found. Check the room code.';
      return err.message;
    }
    return err instanceof Error ? err.message : 'Something went wrong. Try again.';
  };

  const startConsultation = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = userName.trim();
    if (!name) {
      setFormError('Please enter your name.');
      return;
    }
    setFormError(null);
    setBusy(true);
    try {
      const res = await createRoom(name);
      storeRoomToken(res.roomId, res.token);
      setCreated({ roomId: res.roomId, token: res.token, inviteUrl: res.inviteUrl });
      toast.toast({
        title: 'Consultation room created',
        description: 'Copy the specialist invite link below.',
        variant: 'success',
        durationMs: 2500,
      });
    } catch (err) {
      setFormError(describe(err));
    } finally {
      setBusy(false);
    }
  };

  const joinConsultation = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = userName.trim();
    if (!name) {
      setFormError('Please enter your name.');
      return;
    }
    if (!validateRoom()) return;
    if (!inviteToken) {
      setFormError('Paste the invite link you received from the clinic.');
      return;
    }
    setFormError(null);
    setBusy(true);
    try {
      const rid = normalizeRoomId(roomId);
      const res = await joinRoom(rid, inviteToken, name);
      storeRoomToken(res.roomId, res.token);
      router.push(`/room/${res.roomId}`);
    } catch (err) {
      setFormError(describe(err));
      setBusy(false);
    }
  };

  const copyInvite = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.inviteUrl);
      setCopied(true);
      toast.success('Invite link copied');
      setTimeout(() => setCopied(false), 2500);
    } catch {
      toast.warning('Could not copy automatically', 'Select the link and copy it manually.');
    }
  };

  const isJunior = role === 'junior-dentist';

  const roleBtn = (r: ParticipantRole, label: string, desc: string, icon: React.ReactNode) => {
    const selected = role === r;
    return (
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        disabled={busy || !!created}
        onClick={() => {
          setRole(r);
          setFormError(null);
        }}
        className={`min-h-[76px] flex flex-col items-start p-3.5 rounded-xl border text-left transition cursor-pointer disabled:opacity-60 ${
          selected
            ? 'bg-accent-soft border-accent text-fg'
            : 'bg-surface border-line text-fg-muted hover:border-line-strong hover:bg-elevated'
        }`}
      >
        <span className="flex items-center gap-2 mb-1">
          <span className={selected ? 'text-accent-soft-fg' : 'text-accent'}>{icon}</span>
          <span className={`font-bold text-sm ${selected ? 'text-accent-soft-fg' : 'text-fg'}`}>{label}</span>
        </span>
        <span className="text-xs text-fg-muted leading-snug">{desc}</span>
      </button>
    );
  };

  return (
    <main ref={mainRef} id="main" className="flex-1 flex flex-col overflow-y-auto bg-canvas px-4 py-6 sm:px-6">
      <div className="mx-auto my-auto w-full max-w-5xl bg-surface border border-line rounded-2xl shadow-sm p-5 sm:p-8">
        <header className="flex flex-col sm:flex-row sm:items-center justify-between pb-5 mb-6 border-b border-line gap-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-accent text-accent-fg flex items-center justify-center shrink-0">
              <Stethoscope className="w-6 h-6" aria-hidden />
            </div>
            <div>
              <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-fg">
                Clinical Dental Teleconsultation
              </h1>
              <p className="text-xs sm:text-sm text-fg-muted">
                Live multi-camera intraoral mentorship &amp; local-first case documentation
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <span className="inline-flex items-center gap-1.5 bg-elevated px-3 py-2 rounded-xl border border-line text-xs font-medium text-fg-muted min-h-[40px]">
              <ShieldCheck className="w-4 h-4 text-success shrink-0" aria-hidden />
              <span>Encrypted peer-to-peer</span>
            </span>
            <ThemeSwitcher />
            <ShortcutsLegend
              shortcuts={[
                { keys: '?', description: 'Show this shortcuts legend' },
                { keys: 'Tab', description: 'Move between fields' },
                { keys: 'Enter', description: 'Submit the form' },
              ]}
            />
          </div>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
          <div className="lg:col-span-7 space-y-5">
            <div role="radiogroup" aria-label="Your clinical role">
              <p className="block text-xs font-bold text-fg-muted uppercase tracking-wider mb-2">
                Select your clinical role
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {roleBtn(
                  'junior-dentist',
                  'Junior Clinician',
                  'Clinic host with PC webcam and USB intraoral camera',
                  <Stethoscope className="w-4 h-4" aria-hidden />
                )}
                {roleBtn(
                  'senior-doctor',
                  'Senior Specialist',
                  'Remote consultant with live telestration and freeze studio',
                  <GraduationCap className="w-4 h-4" aria-hidden />
                )}
              </div>
            </div>

            {created ? (
              <div className="space-y-4" aria-live="polite">
                <div className="rounded-xl border border-success/50 bg-success-soft p-4">
                  <p className="text-sm font-bold text-success flex items-center gap-2">
                    <Check className="w-4 h-4 shrink-0" aria-hidden />
                    <span>
                      Room <span className="font-mono clinical-nums">{created.roomId}</span> is ready
                    </span>
                  </p>
                  <label htmlFor="invite-link" className="block text-xs font-semibold text-fg mt-3 mb-1.5">
                    Specialist invite link (share securely):
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="invite-link"
                      readOnly
                      value={created.inviteUrl}
                      onFocus={(e) => e.currentTarget.select()}
                      className={`${INPUT_CLS} font-mono text-xs`}
                    />
                    <button
                      type="button"
                      onClick={copyInvite}
                      aria-label="Copy specialist invite link"
                      className={`${SECONDARY_BTN} shrink-0`}
                    >
                      {copied ? <Check className="w-4 h-4 text-success" aria-hidden /> : <Copy className="w-4 h-4" aria-hidden />}
                      <span>{copied ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <p className="text-xs text-fg-muted mt-2">
                    You can also copy this link later from inside the consultation room.
                  </p>
                </div>

                <button type="button" onClick={() => router.push(`/room/${created.roomId}`)} className={PRIMARY_BTN}>
                  <span>Enter consultation room</span>
                  <ArrowRight className="w-4 h-4" aria-hidden />
                </button>
              </div>
            ) : (
              <form onSubmit={isJunior ? startConsultation : joinConsultation} className="space-y-4" noValidate>
                <div>
                  <label htmlFor="name" className="block text-xs font-semibold text-fg mb-1.5">
                    Your name &amp; clinic label
                  </label>
                  <input
                    id="name"
                    type="text"
                    autoComplete="name"
                    required
                    maxLength={80}
                    value={userName}
                    onChange={(e) => setUserName(e.target.value)}
                    placeholder={isJunior ? 'e.g. Dr. Sarah Jenkins (Rural Clinic)' : 'e.g. Dr. Alan Rao (Specialist)'}
                    className={INPUT_CLS}
                  />
                </div>

                {!isJunior && (
                  <>
                    <div>
                      <label htmlFor="room" className="block text-xs font-semibold text-fg mb-1.5">
                        Consultation room code
                      </label>
                      <input
                        id="room"
                        type="text"
                        inputMode="text"
                        autoCapitalize="characters"
                        spellCheck={false}
                        value={roomId}
                        onChange={(e) => handleRoomChange(e.target.value)}
                        onBlur={() => roomId && validateRoom()}
                        aria-invalid={!!roomError}
                        aria-describedby={roomError ? 'room-error' : undefined}
                        placeholder="CASE-ABC123"
                        className={`${INPUT_CLS} font-mono font-bold uppercase tracking-wider clinical-nums ${
                          roomError ? 'border-danger' : ''
                        }`}
                      />
                      {roomError && (
                        <p id="room-error" role="alert" className="text-xs font-medium text-danger mt-1">
                          {roomError}
                        </p>
                      )}
                    </div>

                    {deepLinked && inviteToken ? (
                      <p className="text-xs font-medium text-success flex items-center gap-1.5">
                        <Check className="w-4 h-4 shrink-0" aria-hidden />
                        <span>Invite link detected. Enter your name and join.</span>
                      </p>
                    ) : (
                      <div>
                        <label htmlFor="invite" className="block text-xs font-semibold text-fg mb-1.5">
                          Invite link
                        </label>
                        <input
                          id="invite"
                          type="text"
                          autoComplete="off"
                          spellCheck={false}
                          value={inviteText}
                          onChange={(e) => onInvitePaste(e.target.value)}
                          placeholder="Paste the invite link you received"
                          className={`${INPUT_CLS} font-mono text-xs`}
                        />
                        {inviteToken && (
                          <p className="text-xs font-medium text-success mt-1">
                            Invite recognised{roomId ? ` for ${roomId}` : ''}.
                          </p>
                        )}
                      </div>
                    )}
                  </>
                )}

                {formError && (
                  <p role="alert" className="text-sm font-medium text-danger bg-danger-soft border border-danger/40 rounded-xl px-3.5 py-2.5">
                    {formError}
                  </p>
                )}

                <button type="submit" disabled={busy} className={PRIMARY_BTN}>
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : null}
                  <span>{isJunior ? 'Start consultation' : 'Join consultation'}</span>
                  {!busy && <ArrowRight className="w-4 h-4" aria-hidden />}
                </button>
              </form>
            )}

            <ConsentNotice variant="lobby" />
          </div>

          <PreCallPanel className="lg:col-span-5" roomToken={created?.token ?? null} />
        </div>
      </div>
    </main>
  );
}
