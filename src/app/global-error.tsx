'use client';

import './globals.css';

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en" className="dark h-full" data-theme="surgical-dark">
      <body className="h-full flex items-center justify-center p-6 bg-slate-950 text-slate-100">
        <main id="main" role="alert" className="max-w-md w-full rounded-2xl border border-rose-700/60 bg-slate-900 p-6 text-center">
          <h1 className="text-lg font-bold text-white">The application crashed</h1>
          <p className="text-sm text-slate-300 mt-1.5">Reload to continue. Locally saved case files are not affected.</p>
          {error.digest && <p className="text-xs text-slate-500 font-mono mt-2">Ref: {error.digest}</p>}
          <div className="mt-5 flex flex-col sm:flex-row gap-2 justify-center">
            <button type="button" onClick={reset} className="px-4 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-sm font-bold">Try again</button>
            <button type="button" onClick={() => window.location.assign('/')} className="px-4 py-2.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100 text-sm font-semibold">Back to lobby</button>
          </div>
        </main>
      </body>
    </html>
  );
}
