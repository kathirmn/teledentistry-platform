'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, Check, Copy, GraduationCap, Loader2, Sparkles, Stethoscope, ShieldCheck } from 'lucide-react';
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

interface CreatedRoom { roomId: string; token: string; inviteUrl: string }

const inputCls =
  'w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-500 transition';

export default function LobbyPage() {
  const router = useRouter();
  const toast = useToast();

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
      // Keep the invite out of history/referrers once captured
      try { window.history.replaceState(null, '', window.location.pathname); } catch { /* ignore */ }
    }
  }, []);

  const onInvitePaste = useCallback((value: string) => {
    setInviteText(value);
    const parsed = parseInviteInput(value);
    if (parsed.room) { setRoomId(parsed.room); setRoomError(null); }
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
      if (err.status === 401 || err.status === 403 || err.code === 'UNAUTHORIZED') return 'This invite link is invalid or has expired. Ask the clinic for a fresh link.';
      if (err.status === 404) return 'Room not found. Check the room code.';
      return err.message;
    }
    return err instanceof Error ? err.message : 'Something went wrong. Try again.';
  };

  const startConsultation = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = userName.trim();
    if (!name) { setFormError('Please enter your name.'); return; }
    setFormError(null);
    setBusy(true);
    try {
      const res = await createRoom(name);
      storeRoomToken(res.roomId, res.token);
      setCreated({ roomId: res.roomId, token: res.token, inviteUrl: res.inviteUrl });
      toast.toast({ title: 'Consultation room created', description: 'Copy the specialist invite link below.', variant: 'success', durationMs: 2500 });
    } catch (err) {
      setFormError(describe(err));
    } finally {
      setBusy(false);
    }
  };

  const joinConsultation = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = userName.trim();
    if (!name) { setFormError('Please enter your name.'); return; }
    if (!validateRoom()) return;
    if (!inviteToken) { setFormError('Paste the invite link you received from the clinic.'); return; }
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

  const roleBtn = (r: ParticipantRole, label: string, desc: string, icon: React.ReactNode) => (
    <button
      type="button"
      role="radio"
      aria-checked={role === r}
      disabled={busy || !!created}
      onClick={() => { setRole(r); setFormError(null); }}
      className={`flex flex-col items-start p-3.5 rounded-2xl border text-left transition disabled:opacity-60 ${
        role === r ? 'bg-cyan-950/40 border-cyan-500/80 text-white shadow-lg shadow-cyan-950/50' : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-600'
      }`}
    >
      <span className="flex items-center gap-2 mb-1">{icon}<span className="font-bold text-sm">{label}</span></span>
      <span className="text-xs text-slate-400 leading-tight">{desc}</span>
    </button>
  );

  return (
    <main id="main" className="flex-1 flex flex-col items-center justify-start sm:justify-center p-4 sm:p-6 bg-slate-950 overflow-y-auto relative">
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,_var(--tw-gradient-stops))] from-cyan-950/20 via-transparent to-transparent pointer-events-none" />

      <div className="relative w-full max-w-4xl bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl p-5 sm:p-8">
        <header className="flex flex-col sm:flex-row sm:items-center justify-between pb-5 mb-5 border-b border-slate-800 gap-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-cyan-500 to-teal-400 flex items-center justify-center shadow-lg shadow-cyan-500/20">
              <Sparkles className="w-6 h-6 text-slate-950" aria-hidden />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-black tracking-tight text-white">TELEDENTISTRY PLATFORM</h1>
              <p className="text-xs text-slate-400">Real-time remote clinical mentorship &amp; multi-feed teleconsultation</p>
            </div>
          </div>
          <div className="flex items-center gap-2 self-start sm:self-auto">
            <span className="flex items-center gap-2 bg-slate-950/80 px-3 py-1.5 rounded-xl border border-slate-800 text-xs text-slate-300">
              <ShieldCheck className="w-4 h-4 text-emerald-400" aria-hidden /> Encrypted peer-to-peer session
            </span>
            <ThemeSwitcher />
            <ShortcutsLegend shortcuts={[{ keys: '?', description: 'Show this shortcuts legend' }, { keys: 'Tab', description: 'Move between fields' }, { keys: 'Enter', description: 'Submit the form' }]} />
          </div>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-7 space-y-5">
            <div role="radiogroup" aria-label="Your clinical role">
              <p className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-2">I am the</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {roleBtn('junior-dentist', 'Junior Clinician', 'Clinic host with PC webcam + USB intraoral camera', <Stethoscope className="w-4 h-4 text-cyan-400" aria-hidden />)}
                {roleBtn('senior-doctor', 'Senior Specialist', 'Consultant with telestration and freeze tools (needs an invite link)', <GraduationCap className="w-4 h-4 text-cyan-400" aria-hidden />)}
              </div>
            </div>

            {created ? (
              <div className="space-y-4" aria-live="polite">
                <div className="rounded-2xl border border-emerald-700/60 bg-emerald-950/30 p-4">
                  <p className="text-sm font-bold text-emerald-300 flex items-center gap-2"><Check className="w-4 h-4" aria-hidden /> Room {created.roomId} is ready</p>
                  <label htmlFor="invite-link" className="block text-xs font-semibold text-slate-300 mt-3 mb-1.5">Specialist invite link (share securely):</label>
                  <div className="flex gap-2">
                    <input id="invite-link" readOnly value={created.inviteUrl} onFocus={(e) => e.currentTarget.select()} className={`${inputCls} font-mono text-xs`} />
                    <button type="button" onClick={copyInvite} aria-label="Copy specialist invite link" className="shrink-0 inline-flex items-center gap-1.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-100">
                      {copied ? <Check className="w-4 h-4 text-emerald-400" aria-hidden /> : <Copy className="w-4 h-4" aria-hidden />} {copied ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <p className="text-xs text-slate-400 mt-2">You can also copy it again from inside the room.</p>
                </div>
                <button type="button" onClick={() => router.push(`/room/${created.roomId}`)} className="w-full flex items-center justify-center gap-2 py-3.5 px-6 rounded-2xl bg-cyan-600 hover:bg-cyan-500 text-white font-extrabold text-sm shadow-xl shadow-cyan-600/30 transition">
                  <span>Enter consultation room</span><ArrowRight className="w-4 h-4" aria-hidden />
                </button>
              </div>
            ) : (
              <form onSubmit={isJunior ? startConsultation : joinConsultation} className="space-y-5" noValidate>
                <div>
                  <label htmlFor="name" className="block text-xs font-semibold text-slate-300 mb-1.5">Your name &amp; clinic label</label>
                  <input id="name" type="text" autoComplete="name" required maxLength={80} value={userName} onChange={(e) => setUserName(e.target.value)} placeholder={isJunior ? 'e.g. Dr. Sarah Jenkins (Rural Clinic)' : 'e.g. Dr. Alan Rao (Specialist)'} className={inputCls} />
                </div>

                {!isJunior && (
                  <>
                    <div>
                      <label htmlFor="room" className="block text-xs font-semibold text-slate-300 mb-1.5">Consultation room code</label>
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
                        className={`${inputCls} text-cyan-300 font-mono font-bold uppercase tracking-wider ${roomError ? 'border-rose-500' : ''}`}
                      />
                      {roomError && <p id="room-error" role="alert" className="text-xs text-rose-400 mt-1">{roomError}</p>}
                    </div>
                    {deepLinked && inviteToken ? (
                      <p className="text-xs text-emerald-300 flex items-center gap-1.5"><Check className="w-3.5 h-3.5" aria-hidden /> Invite link detected. Enter your name and join.</p>
                    ) : (
                      <div>
                        <label htmlFor="invite" className="block text-xs font-semibold text-slate-300 mb-1.5">Invite link</label>
                        <input id="invite" type="text" autoComplete="off" spellCheck={false} value={inviteText} onChange={(e) => onInvitePaste(e.target.value)} placeholder="Paste the invite link you received" className={`${inputCls} font-mono text-xs`} />
                        {inviteToken && <p className="text-xs text-emerald-300 mt-1">Invite recognised{roomId ? ` for ${roomId}` : ''}.</p>}
                      </div>
                    )}
                  </>
                )}

                {formError && <p role="alert" className="text-sm text-rose-300 bg-rose-950/40 border border-rose-800 rounded-xl px-3 py-2">{formError}</p>}

                <button type="submit" disabled={busy} className="w-full flex items-center justify-center gap-2 py-3.5 px-6 rounded-2xl bg-cyan-600 hover:bg-cyan-500 disabled:opacity-60 text-white font-extrabold text-sm shadow-xl shadow-cyan-600/30 transition">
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
