'use client';

import { useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { AlertOctagon, Home, RefreshCw } from 'lucide-react';

export default function RoomError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  const params = useParams();
  const roomId = typeof params?.roomId === 'string' ? params.roomId : '';

  useEffect(() => {
    console.error('[room error]', error.name, error.digest ?? '');
  }, [error]);

  return (
    <main id="main" className="flex-1 flex items-center justify-center p-6 bg-slate-950">
      <div role="alert" className="max-w-md w-full rounded-2xl border border-rose-700/60 bg-slate-900 p-6 text-center">
        <AlertOctagon className="w-10 h-10 text-rose-400 mx-auto mb-3" aria-hidden />
        <h1 className="text-lg font-bold text-white">The consultation view crashed</h1>
        <p className="text-sm text-slate-300 mt-1.5">
          {roomId ? `Room ${roomId} is still open. ` : ''}Reload the view to rejoin. Snapshots and notes saved on this device are kept.
        </p>
        <div className="mt-5 flex flex-col sm:flex-row gap-2 justify-center">
          <button type="button" onClick={reset} className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-sm font-bold">
            <RefreshCw className="w-4 h-4" aria-hidden /> Reload consultation
          </button>
          <button type="button" onClick={() => router.push('/')} className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100 text-sm font-semibold">
            <Home className="w-4 h-4" aria-hidden /> Leave to lobby
          </button>
        </div>
      </div>
    </main>
  );
}
