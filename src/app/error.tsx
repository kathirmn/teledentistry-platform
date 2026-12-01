'use client';

import { useEffect } from 'react';
import { AlertOctagon, Home, RefreshCw } from 'lucide-react';

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    // Metadata only: never log PHI
    console.error('[app error]', error.name, error.digest ?? '');
  }, [error]);

  return (
    <main id="main" className="flex-1 flex items-center justify-center p-6 bg-slate-950">
      <div role="alert" className="max-w-md w-full rounded-2xl border border-rose-700/60 bg-slate-900 p-6 text-center">
        <AlertOctagon className="w-10 h-10 text-rose-400 mx-auto mb-3" aria-hidden />
        <h1 className="text-lg font-bold text-white">Something went wrong</h1>
        <p className="text-sm text-slate-300 mt-1.5">The page hit an unexpected error. Your data on this device is untouched.</p>
        {error.digest && <p className="text-xs text-slate-500 font-mono mt-2">Ref: {error.digest}</p>}
        <div className="mt-5 flex flex-col sm:flex-row gap-2 justify-center">
          <button type="button" onClick={reset} className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-sm font-bold">
            <RefreshCw className="w-4 h-4" aria-hidden /> Try again
          </button>
          <a href="/" className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100 text-sm font-semibold">
            <Home className="w-4 h-4" aria-hidden /> Back to lobby
          </a>
        </div>
      </div>
    </main>
  );
}
