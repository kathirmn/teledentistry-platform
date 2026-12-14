'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, Check, Copy, Loader2, ShieldCheck } from 'lucide-react';
import { AnimatePresence, m } from 'framer-motion';
import { EASE_SURFACE, SPRING_SNAPPY } from '@/lib/motion';
import type { ParticipantRole } from '@/lib/webrtc-types';
import type { PublicInstitution } from '@/lib/protocol';
import { DEFAULT_INSTITUTION_ID, INSTITUTIONS } from '@/lib/institutions';
import { getPublicInstitutions } from '@/lib/institution-api';
import { getStaffMe, loginStaff } from '@/lib/staff-api';
import { savePrejoinPrefs, type PrejoinMediaPrefs } from '@/lib/prejoin-prefs';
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
  'w-full h-12 bg-surface border border-line rounded-xl px-4 text-sm text-fg placeholder:text-fg-subtle focus:outline-none focus:border-accent transition';

const PRIMARY_BTN =
  'w-full h-12 flex items-center justify-center gap-2 px-6 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-accent-fg font-semibold text-sm transition-all duration-150 active:scale-[0.97] cursor-pointer';

/** Minimalist geometric dental/clinical brand mark (no generic icon box). */
function BrandMark() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="text-accent shrink-0">
      <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" stroke="currentColor" strokeWidth="1.75" />
      <path d="M12 7.25v9.5M7.25 12h9.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function LobbyStudio({ institutionMode = false }: { institutionMode?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const mainRef = useRef<HTMLElement>(null);

  const [role, setRole] = useState<ParticipantRole>('junior-dentist');
  const [institutions, setInstitutions] = useState<PublicInstitution[]>(() =>
    INSTITUTIONS.map((i) => ({ ...i, departments: [], departmentDetails: [], features: { mobileCompanion: true, localRecording: true, freezeStudio: true } }))
  );
  const [institutionId, setInstitutionId] = useState<string>(DEFAULT_INSTITUTION_ID);
  const [departmentId, setDepartmentId] = useState<string>('');
  const [chairLabel, setChairLabel] = useState('');
  const [departmentLabel, setDepartmentLabel] = useState('');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffPassword, setStaffPassword] = useState('');
  const [useInviteInstead, setUseInviteInstead] = useState(false);
  const [existingStaff, setExistingStaff] = useState<{ fullName: string; institutionName: string } | null>(null);
  const [userName, setUserName] = useState('');
  const [roomId, setRoomId] = useState('');
  const [inviteToken, setInviteToken] = useState('');
  const [inviteText, setInviteText] = useState('');
  const [deepLinked, setDeepLinked] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<CreatedRoom | null>(null);
  const [copied, setCopied] = useState(false);
  const [instLoading, setInstLoading] = useState(institutionMode);
  const prejoinPrefsRef = useRef<PrejoinMediaPrefs>({ micEnabled: true, camEnabled: true });
  const initRef = useRef(false);

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    if (!institutionMode) return;
    let cancelled = false;
    getPublicInstitutions()
      .then((res) => {
        if (cancelled || !res.institutions.length) return;
        setInstitutions(res.institutions);
        const activeId = res.institutions.some((i) => i.id === institutionId) ? institutionId : res.institutions[0].id;
        setInstitutionId(activeId);
        const inst = res.institutions.find((i) => i.id === activeId);
        if (inst?.departmentDetails?.length) {
          setDepartmentId((cur) => (inst.departmentDetails!.some((d) => d.id === cur) ? cur : inst.departmentDetails![0].id));
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setInstLoading(false);
      });
    getStaffMe()
      .then((me) => {
        if (!cancelled) setExistingStaff({ fullName: me.fullName, institutionName: me.institutionName });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [institutionMode, institutionId]);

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
    if (institutionMode && !institutionId) {
      setFormError('Please select an institution.');
      return;
    }
    setFormError(null);
    setBusy(true);
    try {
      const dept = departmentLabel.trim();
      const chair = chairLabel.trim();
      const res = await createRoom(
        name,
        institutionMode
          ? {
              institutionId,
              ...(departmentId ? { departmentId } : {}),
              ...(chair ? { chairLabel: chair } : {}),
              ...(dept ? { departmentLabel: dept } : {}),
            }
          : undefined
      );
      storeRoomToken(res.roomId, res.token);
      savePrejoinPrefs(res.roomId, prejoinPrefsRef.current);
      if (institutionMode) {
        router.push(`/room/${res.roomId}`);
        return;
      }
      setCreated({ roomId: res.roomId, token: res.token, inviteUrl: res.inviteUrl });
      toast.toast({
        id: 'room-created',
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
      savePrejoinPrefs(res.roomId, prejoinPrefsRef.current);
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

  const handleStaffLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!institutionId || !staffEmail.trim() || !staffPassword) {
      setFormError('Enter your institution email and password.');
      return;
    }
    setFormError(null);
    setBusy(true);
    try {
      await loginStaff({ institutionId, email: staffEmail.trim(), password: staffPassword });
      router.push('/institution/staff/dashboard');
    } catch (err) {
      setFormError(describe(err));
      setBusy(false);
    }
  };

  const isJunior = role === 'junior-dentist';
  const isStaffLoginFlow = institutionMode && !isJunior && !deepLinked && !useInviteInstead;
  const selectedInst = institutions.find((i) => i.id === institutionId);
  const deptDetails = selectedInst?.departmentDetails ?? [];

  return (
    <div className="flex-1 flex flex-col bg-canvas overflow-hidden">
      {/* Clean 56px Full-Width Top Navbar */}
      <header className="h-14 shrink-0 border-b border-line/70 px-5 sm:px-8 flex items-center justify-between bg-canvas">
        <div className="flex items-center gap-2.5">
          <BrandMark />
          <span className="font-display text-base font-bold tracking-tight text-fg">Teledentistry</span>
        </div>

        <div className="flex items-center gap-2.5">
          <span className="hidden sm:inline-flex items-center gap-1.5 text-xs font-medium text-fg-muted px-2.5 py-1 rounded-full bg-elevated border border-line">
            <ShieldCheck className="w-3.5 h-3.5 text-success" aria-hidden />
            <span>End-to-End Encrypted</span>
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

      {/* Main Studio Stage */}
      <main ref={mainRef} id="main" className="flex-1 overflow-y-auto flex flex-col">
        <div className="flex-1 flex items-center">
          <div className="w-full max-w-[1200px] mx-auto px-5 sm:px-8 py-6">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 xl:gap-16 items-center">
              {/* Left Column (~58%): Video-First Studio Preview */}
              <div className="lg:col-span-7">
                <PreCallPanel
                  roomToken={created?.token ?? null}
                  onMediaPrefsChange={(p) => {
                    prejoinPrefsRef.current = p;
                  }}
                />
              </div>

              {/* Right Column (~42%): Unboxed Editorial Setup */}
              <div className="lg:col-span-5 space-y-5">
                {/* Segmented Pill Toggle */}
                {!created && (
                  <div
                    role="radiogroup"
                    aria-label="Your clinical role"
                    className="inline-flex p-1 rounded-full bg-elevated border border-line"
                  >
                    {(
                      [
                        { id: 'junior-dentist', label: 'Junior Clinician' },
                        { id: 'senior-doctor', label: institutionMode ? 'Senior Staff' : 'Senior Specialist' },
                      ] as const
                    ).map((item) => {
                      const selected = role === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          disabled={busy}
                          onClick={() => {
                            setRole(item.id);
                            setFormError(null);
                          }}
                          className={`relative px-4 py-1.5 rounded-full text-xs font-semibold transition-colors duration-150 active:scale-[0.97] cursor-pointer disabled:opacity-60 ${
                            selected ? 'text-fg' : 'text-fg-muted hover:text-fg'
                          }`}
                        >
                          {selected && (
                            <m.span
                              layoutId="lobby-role-pill"
                              transition={SPRING_SNAPPY}
                              className="absolute inset-0 rounded-full bg-surface shadow-sm border border-line-strong"
                              aria-hidden
                            />
                          )}
                          <span className="relative z-10">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Editorial Display Headline & 1-Line Subtitle */}
                <div className="space-y-1.5">
                  <h1 className="font-display text-[32px] sm:text-[36px] leading-[1.12] font-semibold tracking-[-0.025em] text-fg">
                    {created
                      ? 'Your room is ready'
                      : isJunior
                      ? institutionMode
                        ? 'Open a clinical chair'
                        : 'Start a live consultation'
                      : isStaffLoginFlow
                      ? 'Senior Staff Floor Hub'
                      : 'Join a consultation'}
                  </h1>
                  <p className="text-sm text-fg-muted">
                    {created
                      ? 'Share the invite link with your specialist, then enter the consultation room.'
                      : isJunior
                      ? 'Stream your intraoral camera and webcam directly to a specialist.'
                      : isStaffLoginFlow
                      ? 'Sign in to monitor your department floor and join chairs with one click.'
                      : 'Connect to the clinic room with live telestration and freeze studio.'}
                  </p>
                </div>

                <AnimatePresence mode="wait">
                  {created ? (
                    <m.div
                      key="ready"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      transition={EASE_SURFACE}
                      className="space-y-4 pt-1"
                      aria-live="polite"
                    >
                    <div className="border-t border-b border-line py-4 space-y-3">
                      <p className="text-sm font-semibold text-success flex items-center gap-2">
                        <Check className="w-4 h-4 shrink-0" aria-hidden />
                        <span>
                          Room <span className="font-mono clinical-nums">{created.roomId}</span> is ready
                        </span>
                      </p>
                      <div>
                        <label htmlFor="invite-link" className="block text-xs font-medium text-fg-muted mb-1.5">
                          Specialist invite link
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
                            className="h-12 px-4 rounded-xl bg-elevated hover:bg-sunken border border-line text-fg text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition cursor-pointer"
                          >
                            {copied ? <Check className="w-4 h-4 text-success" aria-hidden /> : <Copy className="w-4 h-4" aria-hidden />}
                            <span>{copied ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                      </div>
                    </div>

                    <button type="button" onClick={() => { toast.dismiss('room-created'); router.push(`/room/${created.roomId}`); }} className={PRIMARY_BTN}>
                      <span>Enter consultation room</span>
                      <ArrowRight className="w-4 h-4" aria-hidden />
                    </button>
                    </m.div>
                  ) : isStaffLoginFlow ? (
                    <m.form
                      key="staff-form"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      transition={EASE_SURFACE}
                      onSubmit={handleStaffLogin}
                      className="space-y-4"
                      noValidate
                    >
                      {existingStaff && (
                        <div className="p-3.5 rounded-xl bg-accent-soft/60 border border-accent/30 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-fg truncate">Signed in as {existingStaff.fullName}</p>
                            <p className="text-[11px] text-fg-muted truncate">{existingStaff.institutionName}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => router.push('/institution/staff/dashboard')}
                            className="h-9 px-3.5 rounded-lg bg-accent text-accent-fg text-xs font-semibold shrink-0 inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <span>Open Floor</span>
                            <ArrowRight className="w-3.5 h-3.5" aria-hidden />
                          </button>
                        </div>
                      )}
                      <div>
                        <label htmlFor="staff-inst" className="block text-xs font-medium text-fg-muted mb-1.5">
                          Institution
                        </label>
                        <select
                          id="staff-inst"
                          value={institutionId}
                          onChange={(e) => setInstitutionId(e.target.value)}
                          className={INPUT_CLS}
                        >
                          {institutions.map((inst) => (
                            <option key={inst.id} value={inst.id}>
                              {inst.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="staff-email" className="block text-xs font-medium text-fg-muted mb-1.5">
                          Staff email
                        </label>
                        <input
                          id="staff-email"
                          type="email"
                          autoComplete="email"
                          required
                          value={staffEmail}
                          onChange={(e) => setStaffEmail(e.target.value)}
                          placeholder="dr.alan@vinayakamissions.edu"
                          className={INPUT_CLS}
                        />
                      </div>
                      <div>
                        <label htmlFor="staff-password" className="block text-xs font-medium text-fg-muted mb-1.5">
                          Password
                        </label>
                        <input
                          id="staff-password"
                          type="password"
                          autoComplete="current-password"
                          required
                          value={staffPassword}
                          onChange={(e) => setStaffPassword(e.target.value)}
                          placeholder="••••••••••"
                          className={INPUT_CLS}
                        />
                      </div>
                      {formError && (
                        <p role="alert" className="text-xs font-medium text-danger bg-danger-soft border border-danger/40 rounded-xl px-3.5 py-2.5">
                          {formError}
                        </p>
                      )}
                      <button type="submit" disabled={busy} className={PRIMARY_BTN}>
                        {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : null}
                        <span>Open Floor Command</span>
                        {!busy && <ArrowRight className="w-4 h-4" aria-hidden />}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setUseInviteInstead(true); setFormError(null); }}
                        className="w-full text-center text-xs text-fg-muted hover:text-fg transition cursor-pointer"
                      >
                        Have an invite link instead?
                      </button>
                    </m.form>
                  ) : (
                    <m.form
                      key="form"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      transition={EASE_SURFACE}
                      onSubmit={isJunior ? startConsultation : joinConsultation}
                      className="space-y-4"
                      noValidate
                    >
                    {institutionMode && isJunior && (
                      <>
                        <div>
                          <label htmlFor="institution" className="block text-xs font-medium text-fg-muted mb-1.5">
                            Institution
                          </label>
                          <select
                            id="institution"
                            value={institutionId}
                            disabled={instLoading}
                            onChange={(e) => {
                              const nextId = e.target.value;
                              setInstitutionId(nextId);
                              const nextInst = institutions.find((i) => i.id === nextId);
                              setDepartmentId(nextInst?.departmentDetails?.[0]?.id ?? '');
                            }}
                            required
                            className={`${INPUT_CLS} disabled:opacity-60`}
                          >
                            {instLoading ? (
                              <option>Loading institutions...</option>
                            ) : (
                              institutions.map((inst) => (
                                <option key={inst.id} value={inst.id}>
                                  {inst.name}
                                </option>
                              ))
                            )}
                          </select>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label htmlFor="department-select" className="block text-xs font-medium text-fg-muted mb-1.5">
                              Department
                            </label>
                            {instLoading && deptDetails.length === 0 ? (
                              <select id="department-select" disabled className={INPUT_CLS}>
                                <option>Loading departments...</option>
                              </select>
                            ) : deptDetails.length > 0 ? (
                              <select
                                id="department-select"
                                value={departmentId}
                                onChange={(e) => setDepartmentId(e.target.value)}
                                className={INPUT_CLS}
                              >
                                {deptDetails.map((d) => (
                                  <option key={d.id} value={d.id}>
                                    {d.name}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                id="department"
                                type="text"
                                maxLength={80}
                                value={departmentLabel}
                                onChange={(e) => setDepartmentLabel(e.target.value)}
                                placeholder="e.g. Endodontics"
                                className={INPUT_CLS}
                              />
                            )}
                          </div>
                          <div>
                            <label htmlFor="chair-label" className="block text-xs font-medium text-fg-muted mb-1.5">
                              Chair / Bay # <span className="text-fg-subtle">(optional)</span>
                            </label>
                            <input
                              id="chair-label"
                              type="text"
                              maxLength={40}
                              value={chairLabel}
                              onChange={(e) => setChairLabel(e.target.value)}
                              placeholder="e.g. Chair 4"
                              className={INPUT_CLS}
                            />
                          </div>
                        </div>
                      </>
                    )}

                    <div>
                      <label htmlFor="name" className="block text-xs font-medium text-fg-muted mb-1.5">
                        Your name &amp; clinic label
                      </label>
                      <input
                        id="name"
                        type="text"
                        autoComplete="name"
                        required
                        maxLength={80}
                        value={userName}
                        aria-invalid={formError === 'Please enter your name.'}
                        aria-describedby={formError === 'Please enter your name.' ? 'name-error' : undefined}
                        onChange={(e) => {
                          setUserName(e.target.value);
                          if (formError === 'Please enter your name.') setFormError(null);
                        }}
                        placeholder={isJunior ? 'e.g. Dr. Sarah Jenkins (Rural Clinic)' : 'e.g. Dr. Alan Rao (Specialist)'}
                        className={`${INPUT_CLS} ${
                          formError === 'Please enter your name.' ? 'border-danger ring-2 ring-danger/20' : ''
                        }`}
                      />
                      {formError === 'Please enter your name.' && (
                        <p id="name-error" role="alert" className="text-[13px] font-medium text-danger mt-1.5">
                          {formError}
                        </p>
                      )}
                    </div>

                    {!isJunior && (
                      <>
                        <div>
                          <label htmlFor="room" className="block text-xs font-medium text-fg-muted mb-1.5">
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
                            className={`${INPUT_CLS} font-mono font-semibold uppercase tracking-wider clinical-nums ${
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
                            <label htmlFor="invite" className="block text-xs font-medium text-fg-muted mb-1.5">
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

                    {formError && formError !== 'Please enter your name.' && (
                      <p role="alert" className="text-xs font-medium text-danger bg-danger-soft border border-danger/40 rounded-xl px-3.5 py-2.5">
                        {formError}
                      </p>
                    )}

                    <button type="submit" disabled={busy} className={PRIMARY_BTN}>
                      {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : null}
                      <span>{isJunior ? (institutionMode ? 'Start clinical chair' : 'Start consultation') : 'Join consultation'}</span>
                      {!busy && <ArrowRight className="w-4 h-4" aria-hidden />}
                    </button>
                    {institutionMode && !isJunior && useInviteInstead && (
                      <button
                        type="button"
                        onClick={() => { setUseInviteInstead(false); setFormError(null); }}
                        className="w-full text-center text-xs text-fg-muted hover:text-fg transition cursor-pointer"
                      >
                        Back to Senior Staff sign in
                      </button>
                    )}
                    </m.form>
                  )}
                </AnimatePresence>

                <ConsentNotice variant="lobby" className="pt-1" />
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
