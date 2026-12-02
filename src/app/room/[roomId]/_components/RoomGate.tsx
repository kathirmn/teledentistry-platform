'use client';

import React from 'react';
import Link from 'next/link';
import { AlertTriangle, Loader2, LogIn } from 'lucide-react';
import type { JoinErrorPayload } from '@/lib/protocol';

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main id="main" className="flex-1 flex items-center justify-center bg-clinical-dark p-6">
      <div className="max-w-md w-full rounded-xl border border-slate-700 bg-slate-900 p-6 text-center shadow-2xl">{children}</div>
    </main>
  );
}

export function RoomLoading({ label = 'Preparing the consultation room...' }: { label?: string }) {
  return (
    <Shell>
      <Loader2 className="w-6 h-6 mx-auto mb-3 animate-spin text-cyan-400" aria-hidden="true" />
      <p role="status" className="text-sm text-slate-300">{label}</p>
    </Shell>
  );
}

export function NoTokenScreen({ roomId }: { roomId: string }) {
  return (
    <Shell>
      <LogIn className="w-7 h-7 mx-auto mb-3 text-cyan-400" aria-hidden="true" />
      <h1 className="text-lg font-bold text-slate-100">Join this consultation first</h1>
      <p className="mt-2 text-sm text-slate-400">
        This browser has no access pass for room <span className="font-mono text-slate-200">{roomId}</span>. Open your invite link, or enter the room code in the lobby.
      </p>
      <Link
        href={`/?room=${encodeURIComponent(roomId)}`}
        className="mt-5 inline-flex items-center justify-center px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-sm font-semibold text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
      >
        Go to the lobby
      </Link>
    </Shell>
  );
}

const COPY: Record<JoinErrorPayload['code'], { title: string; body: string; retryable: boolean }> = {
  UNAUTHORIZED: { title: 'Your access pass is not valid', body: 'It may have expired or belong to a different room. Rejoin from the lobby with a fresh invite.', retryable: false },
  REVOKED: { title: 'This pairing was revoked', body: 'The clinic unpaired this device. Ask for a new invite or pairing code.', retryable: false },
  ENDED: { title: 'This consultation has ended', body: 'The clinician closed the session. Your snapshots and notes remain saved on this device.', retryable: false },
  ROOM_FULL: { title: 'The room is full', body: 'Another participant already holds this seat. We will keep trying to join automatically.', retryable: true },
  INVALID: { title: 'Could not join the room', body: 'The server rejected the join request. Rejoin from the lobby.', retryable: false },
  RATE_LIMITED: { title: 'Too many attempts', body: 'Please wait a moment. We will retry automatically.', retryable: true },
};

export function JoinErrorScreen({ roomId, error }: { roomId: string; error: JoinErrorPayload }) {
  const copy = COPY[error.code] ?? COPY.INVALID;
  return (
    <Shell>
      <AlertTriangle className="w-7 h-7 mx-auto mb-3 text-amber-400" aria-hidden="true" />
      <h1 className="text-lg font-bold text-slate-100">{copy.title}</h1>
      <p className="mt-2 text-sm text-slate-400">{copy.body}</p>
      {error.message && <p className="mt-2 text-xs text-slate-500">{error.message}</p>}
      {copy.retryable && <Loader2 className="w-4 h-4 mx-auto mt-4 animate-spin text-cyan-400" aria-hidden="true" />}
      <Link
        href={`/?room=${encodeURIComponent(roomId)}`}
        className="mt-5 inline-flex items-center justify-center px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-sm font-semibold text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
      >
        Back to the lobby
      </Link>
    </Shell>
  );
}
