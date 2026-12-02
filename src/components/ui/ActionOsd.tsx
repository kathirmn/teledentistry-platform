'use client';

import React from 'react';
import { AnimatePresence, m } from 'framer-motion';
import { Camera, Circle, Crosshair, Mic, MicOff } from 'lucide-react';
import { SPRING_SNAPPY } from '@/lib/motion';

export type ActionOsdKind = 'muted' | 'unmuted' | 'laser-on' | 'laser-off' | 'frozen' | 'recording';

export interface ActionOsdState {
  id: number;
  kind: ActionOsdKind;
}

const OSD_META: Record<ActionOsdKind, { label: string; icon: React.ReactNode }> = {
  muted: { label: 'Muted', icon: <MicOff className="w-6 h-6 text-danger" aria-hidden /> },
  unmuted: { label: 'Unmuted', icon: <Mic className="w-6 h-6 text-success" aria-hidden /> },
  'laser-on': { label: 'Laser On', icon: <Crosshair className="w-6 h-6 text-accent" aria-hidden /> },
  'laser-off': { label: 'Laser Off', icon: <Crosshair className="w-6 h-6 text-fg-muted" aria-hidden /> },
  frozen: { label: 'Frozen', icon: <Camera className="w-6 h-6 text-accent" aria-hidden /> },
  recording: { label: 'Recording', icon: <Circle className="w-6 h-6 text-danger fill-danger" aria-hidden /> },
};

export function ActionOsd({ state }: { state: ActionOsdState | null }) {
  return (
    <div className="pointer-events-none fixed inset-0 z-[150] flex items-center justify-center" aria-hidden="true">
      <AnimatePresence>
        {state && (
          <m.div
            key={state.id}
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={SPRING_SNAPPY}
            className="w-[76px] h-[76px] rounded-2xl bg-media-scrim/85 glass-specular border border-media-border/20 text-media-fg shadow-2xl flex flex-col items-center justify-center gap-1"
          >
            {OSD_META[state.kind].icon}
            <span className="text-[11px] font-semibold tracking-tight">{OSD_META[state.kind].label}</span>
          </m.div>
        )}
      </AnimatePresence>
    </div>
  );
}
