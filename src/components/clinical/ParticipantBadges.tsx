'use client';

import React from 'react';
import { Mic, MicOff, VideoOff } from 'lucide-react';
import type { ParticipantRole } from '@/lib/webrtc-types';

export interface ParticipantBadgeInfo {
  id: string;
  name: string;
  role: ParticipantRole;
  audioMuted?: boolean;
  videoEnabled?: boolean;
  speaking?: boolean;
}

interface ParticipantBadgesProps {
  participants: ParticipantBadgeInfo[];
  className?: string;
}

const ROLE_LABEL: Record<ParticipantRole, string> = {
  'junior-dentist': 'Junior Clinician',
  'senior-doctor': 'Senior Specialist',
  'mobile-cam': 'Mobile',
};

/** Participant cards with remote-muted + active-speaker indicators (muted vs. dead mic is visible at a glance). */
export function ParticipantBadges({ participants, className = '' }: ParticipantBadgesProps) {
  if (participants.length === 0) return null;
  return (
    <ul className={`flex flex-wrap items-center gap-2 ${className}`} aria-label="Participants">
      {participants.map((p) => (
        <li
          key={p.id}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs bg-slate-900/80 transition-shadow ${
            p.speaking && !p.audioMuted
              ? 'border-cyan-400 shadow-[0_0_10px_rgba(34,211,238,0.55)]'
              : 'border-slate-700'
          }`}
        >
          <span className={`font-semibold ${p.role === 'senior-doctor' ? 'text-cyan-300' : p.role === 'mobile-cam' ? 'text-purple-300' : 'text-amber-300'}`}>
            {p.name}
          </span>
          <span className="text-slate-400">{ROLE_LABEL[p.role]}</span>
          {p.audioMuted ? (
            <span className="flex items-center gap-0.5 text-rose-300" title={`${p.name} is muted`}>
              <MicOff className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="sr-only">Muted</span>
              <span aria-hidden="true">Muted</span>
            </span>
          ) : (
            <Mic className={`w-3.5 h-3.5 ${p.speaking ? 'text-cyan-300' : 'text-emerald-400'}`} aria-label={p.speaking ? 'Speaking' : 'Mic on'} />
          )}
          {p.videoEnabled === false && <VideoOff className="w-3.5 h-3.5 text-slate-400" aria-label="Camera off" />}
        </li>
      ))}
    </ul>
  );
}
