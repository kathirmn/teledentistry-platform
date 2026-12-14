'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, Loader2, ShieldCheck } from 'lucide-react';
import type { PublicInstitution } from '@/lib/protocol';
import { DEFAULT_INSTITUTION_ID, INSTITUTIONS } from '@/lib/institutions';
import { getPublicInstitutions } from '@/lib/institution-api';
import { getStaffMe, loginStaff, StaffApiError } from '@/lib/staff-api';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { ThemeSwitcher } from '@/components/ui/ThemeProvider';

const INPUT_CLS =
  'w-full h-11 bg-surface border border-line rounded-xl px-4 text-sm text-fg placeholder:text-fg-subtle focus:outline-none focus:border-accent transition';

export default function StaffLoginPage() {
  const router = useRouter();
  const [institutions, setInstitutions] = useState<PublicInstitution[]>(() =>
    INSTITUTIONS.map((i) => ({ ...i, departments: [], features: { mobileCompanion: true, localRecording: true, freezeStudio: true } }))
  );
  const [institutionId, setInstitutionId] = useState(DEFAULT_INSTITUTION_ID);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getPublicInstitutions()
      .then((res) => {
        if (cancelled || !res.institutions.length) return;
        setInstitutions(res.institutions);
        setInstitutionId((cur) => (res.institutions.some((i) => i.id === cur) ? cur : res.institutions[0].id));
      })
      .catch(() => undefined);
    getStaffMe()
      .then(() => {
        if (!cancelled) router.replace('/institution/staff/dashboard');
      })
      .catch(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Enter your staff email and password.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await loginStaff({ institutionId, email: email.trim(), password });
      router.push('/institution/staff/dashboard');
    } catch (err) {
      setError(err instanceof StaffApiError ? err.message : 'Sign in failed. Check your credentials.');
      setBusy(false);
    }
  };

  if (checking) {
    return (
      <div className="flex-1 flex items-center justify-center bg-canvas">
        <Loader2 className="w-5 h-5 animate-spin text-fg-muted" />
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col bg-canvas">
      <header className="h-14 shrink-0 border-b border-line/70 px-5 sm:px-8 flex items-center justify-between">
        <Link href="/institution" className="inline-flex items-center">
          <BrandLogo size="md" subtitle="Senior Staff" />
        </Link>
        <ThemeSwitcher />
      </header>
      <main className="flex-1 flex items-center justify-center px-5 py-10">
        <div className="w-full max-w-md space-y-6">
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-accent-soft text-accent-soft-fg border border-accent/30">
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden />
              <span>Senior Staff Floor Command</span>
            </span>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-fg">
              Sign in to your floor
            </h1>
            <p className="text-sm text-fg-muted">Monitor active chairs in real time and join consultations with one click.</p>
          </div>

          <form onSubmit={onSubmit} className="space-y-4" noValidate>
            <div>
              <label htmlFor="inst" className="block text-xs font-medium text-fg-muted mb-1.5">
                Institution
              </label>
              <select
                id="inst"
                value={institutionId}
                onChange={(e) => setInstitutionId(e.target.value)}
                className={INPUT_CLS}
              >
                {institutions.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="email" className="block text-xs font-medium text-fg-muted mb-1.5">
                Staff email
              </label>
              <input
                id="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="staff1@vinayakamissions.edu"
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label htmlFor="password" className="block text-xs font-medium text-fg-muted mb-1.5">
                Password
              </label>
              <input
                id="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••"
                className={INPUT_CLS}
              />
            </div>
            {error && (
              <p role="alert" className="text-xs font-medium text-danger bg-danger-soft border border-danger/40 rounded-xl px-3.5 py-2.5">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={busy}
              className="w-full h-11 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-accent-fg text-sm font-semibold inline-flex items-center justify-center gap-2 transition cursor-pointer"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              <span>Open Floor Command</span>
              {!busy && <ArrowRight className="w-4 h-4" aria-hidden />}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
