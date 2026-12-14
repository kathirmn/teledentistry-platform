'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, Loader2, ShieldCheck } from 'lucide-react';
import { DEFAULT_INSTITUTION_ID, INSTITUTIONS } from '@/lib/institutions';
import type { PublicInstitution } from '@/lib/protocol';
import { getInstitutionMe, getPublicInstitutions, InstitutionApiError, loginInstitutionAdmin } from '@/lib/institution-api';
import { ThemeSwitcher } from '@/components/ui/ThemeProvider';

const INPUT_CLS =
  'w-full h-12 bg-surface border border-line rounded-xl px-4 text-sm text-fg placeholder:text-fg-subtle focus:outline-none focus:border-accent transition';

const PRIMARY_BTN =
  'w-full h-12 flex items-center justify-center gap-2 px-6 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-accent-fg font-semibold text-sm transition-all duration-150 active:scale-[0.97] cursor-pointer';

function BrandMark() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="text-accent shrink-0">
      <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" stroke="currentColor" strokeWidth="1.75" />
      <path d="M12 7.25v9.5M7.25 12h9.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export default function InstitutionAdminLoginPage() {
  const router = useRouter();
  const [institutions, setInstitutions] = useState<Array<Pick<PublicInstitution, 'id' | 'name'>>>(() =>
    INSTITUTIONS.map((i) => ({ id: i.id, name: i.name }))
  );
  const [institutionId, setInstitutionId] = useState<string>(DEFAULT_INSTITUTION_ID);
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
        setInstitutions(res.institutions.map((i) => ({ id: i.id, name: i.name })));
        setInstitutionId((cur) => (res.institutions.some((i) => i.id === cur) ? cur : res.institutions[0].id));
      })
      .catch(() => undefined);
    getInstitutionMe()
      .then(() => {
        if (!cancelled) router.replace('/institution/admin/dashboard');
      })
      .catch(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Enter your admin email and password.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await loginInstitutionAdmin({ institutionId, email: email.trim(), password });
      router.push('/institution/admin/dashboard');
    } catch (err) {
      setError(err instanceof InstitutionApiError ? err.message : 'Unable to sign in. Please try again.');
      setBusy(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col bg-canvas overflow-hidden">
      <header className="h-14 shrink-0 border-b border-line/70 px-5 sm:px-8 flex items-center justify-between bg-canvas">
        <div className="flex items-center gap-2.5">
          <BrandMark />
          <span className="font-display text-base font-bold tracking-tight text-fg">Teledentistry</span>
          <span className="hidden sm:inline-flex items-center text-[11px] font-semibold px-2 py-0.5 rounded-full bg-elevated border border-line text-fg-muted">
            Institution Command
          </span>
        </div>
        <div className="flex items-center gap-2.5">
          <span className="hidden sm:inline-flex items-center gap-1.5 text-xs font-medium text-fg-muted px-2.5 py-1 rounded-full bg-elevated border border-line">
            <ShieldCheck className="w-3.5 h-3.5 text-success" aria-hidden />
            <span>Read-Only Audit Portal</span>
          </span>
          <ThemeSwitcher />
        </div>
      </header>

      <main className="flex-1 overflow-y-auto flex items-center justify-center px-5 py-10">
        {checking ? (
          <div className="w-full max-w-[420px] space-y-4 animate-pulse" aria-label="Checking session">
            <div className="h-8 w-56 bg-elevated rounded-lg" />
            <div className="h-4 w-72 bg-elevated rounded-lg" />
            <div className="h-12 w-full bg-elevated rounded-xl" />
            <div className="h-12 w-full bg-elevated rounded-xl" />
            <div className="h-12 w-full bg-elevated rounded-xl" />
          </div>
        ) : (
          <div className="w-full max-w-[420px] space-y-6">
            <div className="space-y-1.5">
              <h1 className="font-display text-[30px] leading-[1.12] font-semibold tracking-[-0.025em] text-fg">
                Command Center Sign In
              </h1>
              <p className="text-sm text-fg-muted">
                Monitor live institutional chairs in silent, strictly read-only mode.
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4" noValidate>
              <div>
                <label htmlFor="admin-institution" className="block text-xs font-medium text-fg-muted mb-1.5">
                  Institution
                </label>
                <select
                  id="admin-institution"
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
                <label htmlFor="admin-email" className="block text-xs font-medium text-fg-muted mb-1.5">
                  Admin Username / Email
                </label>
                <input
                  id="admin-email"
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@vinayakamissions.edu"
                  className={INPUT_CLS}
                />
              </div>

              <div>
                <label htmlFor="admin-password" className="block text-xs font-medium text-fg-muted mb-1.5">
                  Password
                </label>
                <input
                  id="admin-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className={INPUT_CLS}
                />
              </div>

              {error && (
                <p role="alert" className="text-xs font-medium text-danger bg-danger-soft border border-danger/40 rounded-xl px-3.5 py-2.5">
                  {error}
                </p>
              )}

              <button type="submit" disabled={busy} className={PRIMARY_BTN}>
                {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : null}
                <span>Sign in to Command Center</span>
                {!busy && <ArrowRight className="w-4 h-4" aria-hidden />}
              </button>
            </form>
          </div>
        )}
      </main>
    </div>
  );
}
