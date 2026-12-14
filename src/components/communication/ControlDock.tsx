'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, m } from 'framer-motion';
import { POPOVER_MOTION } from '@/lib/motion';
import { ParticipantRole } from '@/lib/webrtc-types';
import type { AudioDeviceOption } from '@/components/communication/ControlDockTypes';
import {
  Camera,
  ChevronUp,
  Circle,
  Crosshair,
  Mic,
  MicOff,
  MonitorUp,
  MoreHorizontal,
  PhoneOff,
  Smartphone,
  Video,
  VideoOff,
} from 'lucide-react';

export interface ControlDockProps {
  role: ParticipantRole;
  isAudioMuted: boolean;
  onToggleAudio: () => void;
  isVideoEnabled?: boolean;
  onToggleVideo?: () => void;
  onOpenDeviceModal: () => void;
  onOpenMobileModal: () => void;
  onTriggerSnapshot: () => void;
  isLaserActive: boolean;
  onToggleLaser: () => void;
  onShareScreen?: () => void;
  isScreenSharing?: boolean;
  screenShareSupported?: boolean;
  onOpenRecording: () => void;
  isRecording?: boolean;
  onEndCall: () => void;
  micDevices?: AudioDeviceOption[];
  selectedMicId?: string;
  onSelectMic?: (deviceId: string) => void;
  speakerDevices?: AudioDeviceOption[];
  selectedSpeakerId?: string;
  onSelectSpeaker?: (deviceId: string) => void;
  speakerSelectionSupported?: boolean;
  featureFlags?: { mobileCompanion?: boolean; localRecording?: boolean; freezeStudio?: boolean } | null;
}

const ITEM_BASE =
  'min-w-[52px] h-12 px-2.5 rounded-xl inline-flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-all duration-150 active:scale-[0.97] cursor-pointer';
const ITEM_GHOST = `${ITEM_BASE} text-fg-muted hover:text-fg hover:bg-elevated`;

export function ControlDock({
  role,
  isAudioMuted,
  onToggleAudio,
  isVideoEnabled = true,
  onToggleVideo,
  onOpenDeviceModal,
  onOpenMobileModal,
  onTriggerSnapshot,
  isLaserActive,
  onToggleLaser,
  onShareScreen,
  isScreenSharing = false,
  screenShareSupported = true,
  onOpenRecording,
  isRecording = false,
  onEndCall,
  micDevices = [],
  selectedMicId = '',
  onSelectMic,
  speakerDevices = [],
  selectedSpeakerId = '',
  onSelectSpeaker,
  speakerSelectionSupported = true,
  featureFlags = null,
}: ControlDockProps) {
  const allowMobile = featureFlags?.mobileCompanion !== false;
  const allowRecording = featureFlags?.localRecording !== false;
  const allowFreeze = featureFlags?.freezeStudio !== false;
  const [micOpen, setMicOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const micRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!micOpen && !moreOpen) return;
    const onDown = (e: MouseEvent) => {
      if (micRef.current && !micRef.current.contains(e.target as Node)) setMicOpen(false);
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMicOpen(false);
        setMoreOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [micOpen, moreOpen]);

  const isJunior = role === 'junior-dentist';
  const hasAudioChoices = micDevices.length > 0 || (speakerSelectionSupported && speakerDevices.length > 0);

  return (
    <footer
      aria-label="Clinical session controls"
      className="h-[72px] shrink-0 bg-canvas px-3 pb-2 flex items-center justify-center z-30 select-none"
    >
      {/* Unified Floating Glassmorphic Studio Capsule */}
      <div className="inline-flex items-center gap-1 px-2 py-1.5 rounded-2xl bg-surface/90 glass-specular border border-line shadow-lg">
        {/* Hardware Group: Mic + Cameras + Mobile */}
        <div ref={micRef} className="relative flex items-center">
          <button
            type="button"
            onClick={onToggleAudio}
            aria-label={isAudioMuted ? 'Unmute microphone' : 'Mute microphone'}
            aria-pressed={isAudioMuted}
            className={`${ITEM_BASE} ${
              isAudioMuted ? 'bg-danger-soft text-danger' : 'text-fg hover:bg-elevated'
            }`}
          >
            {isAudioMuted ? <MicOff className="w-4 h-4" aria-hidden /> : <Mic className="w-4 h-4" aria-hidden />}
            <span>{isAudioMuted ? 'Muted' : 'Mic'}</span>
          </button>

          {hasAudioChoices && (
            <button
              type="button"
              onClick={() => setMicOpen((v) => !v)}
              aria-label="Choose microphone or speaker"
              aria-expanded={micOpen}
              className="h-12 w-5 rounded-lg text-fg-subtle hover:text-fg hover:bg-elevated inline-flex items-center justify-center transition-all duration-150 cursor-pointer"
            >
              <ChevronUp className="w-3.5 h-3.5" aria-hidden />
            </button>
          )}

          <AnimatePresence>
            {micOpen && (
              <m.div
                {...POPOVER_MOTION}
                style={{ transformOrigin: 'bottom left' }}
                className="absolute bottom-14 left-0 w-64 rounded-xl bg-surface/95 glass-specular border border-line p-2.5 shadow-xl z-50 text-xs space-y-2"
              >
              {micDevices.length > 0 && onSelectMic && (
                <div>
                  <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">Microphone</p>
                  {micDevices.map((d, i) => (
                    <button
                      key={d.deviceId || i}
                      type="button"
                      onClick={() => {
                        onSelectMic(d.deviceId);
                        setMicOpen(false);
                      }}
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg truncate transition cursor-pointer ${
                        d.deviceId === selectedMicId ? 'bg-accent-soft text-accent-soft-fg font-semibold' : 'text-fg hover:bg-elevated'
                      }`}
                    >
                      {d.label || `Microphone ${i + 1}`}
                    </button>
                  ))}
                </div>
              )}
              {speakerSelectionSupported && speakerDevices.length > 0 && onSelectSpeaker && (
                <div className="pt-1 border-t border-line">
                  <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">Speaker</p>
                  {speakerDevices.map((d, i) => (
                    <button
                      key={d.deviceId || i}
                      type="button"
                      onClick={() => {
                        onSelectSpeaker(d.deviceId);
                        setMicOpen(false);
                      }}
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg truncate transition cursor-pointer ${
                        d.deviceId === selectedSpeakerId ? 'bg-accent-soft text-accent-soft-fg font-semibold' : 'text-fg hover:bg-elevated'
                      }`}
                    >
                      {d.label || `Speaker ${i + 1}`}
                    </button>
                  ))}
                </div>
              )}
              </m.div>
            )}
          </AnimatePresence>
        </div>

        {onToggleVideo && (
          <button
            type="button"
            onClick={onToggleVideo}
            aria-label={isVideoEnabled ? 'Turn camera off' : 'Turn camera on'}
            aria-pressed={!isVideoEnabled}
            className={`${ITEM_BASE} ${
              !isVideoEnabled ? 'bg-danger-soft text-danger border border-danger/40' : 'text-fg hover:bg-elevated'
            }`}
          >
            {isVideoEnabled ? <Video className="w-[18px] h-[18px]" aria-hidden /> : <VideoOff className="w-[18px] h-[18px]" aria-hidden />}
            <span>{isVideoEnabled ? 'Cam' : 'Cam Off'}</span>
          </button>
        )}

        {isJunior && (
          <>
            <button type="button" onClick={onOpenDeviceModal} aria-label="USB Cams" className={ITEM_GHOST}>
              <Video className="w-4 h-4" aria-hidden />
              <span>Cameras</span>
            </button>
            {allowMobile && (
              <button type="button" onClick={onOpenMobileModal} aria-label="Mobile QR" className={`hidden md:inline-flex ${ITEM_GHOST}`}>
                <Smartphone className="w-4 h-4" aria-hidden />
                <span>Mobile</span>
              </button>
            )}
          </>
        )}

        <span className="w-px h-7 bg-line mx-1" aria-hidden />

        {/* Clinical Action Group: Freeze (Primary), Laser, X-Ray, Record */}
        {allowFreeze && (
          <button
            type="button"
            onClick={onTriggerSnapshot}
            aria-label="Freeze and capture snapshot"
            title="Capture snapshot (Spacebar)"
            className={`${ITEM_BASE} px-4 bg-accent hover:bg-accent-hover text-accent-fg font-semibold`}
          >
            <Camera className="w-4 h-4" aria-hidden />
            <span>Freeze</span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggleLaser}
          aria-pressed={isLaserActive}
          aria-label={isLaserActive ? 'Turn laser pointer off' : 'Turn laser pointer on'}
          className={`${ITEM_BASE} ${
            isLaserActive ? 'bg-accent-soft text-accent-soft-fg font-semibold' : 'text-fg-muted hover:text-fg hover:bg-elevated'
          }`}
        >
          <Crosshair className="w-4 h-4" aria-hidden />
          <span>Laser</span>
        </button>

        {screenShareSupported && onShareScreen && (
          <button
            type="button"
            onClick={onShareScreen}
            aria-pressed={isScreenSharing}
            aria-label={isScreenSharing ? 'Stop sharing screen' : 'Share screen or radiograph'}
            className={`hidden md:inline-flex ${ITEM_BASE} ${
              isScreenSharing ? 'bg-accent-soft text-accent-soft-fg font-semibold' : 'text-fg-muted hover:text-fg hover:bg-elevated'
            }`}
          >
            <MonitorUp className="w-4 h-4" aria-hidden />
            <span>X-Ray</span>
          </button>
        )}

        {allowRecording && (
          <button
            type="button"
            onClick={onOpenRecording}
            aria-label={isRecording ? 'Recording active — open controls' : 'Record locally'}
            aria-pressed={isRecording}
            className={`hidden md:inline-flex ${ITEM_BASE} ${
              isRecording ? 'bg-danger-soft text-danger font-semibold' : 'text-fg-muted hover:text-fg hover:bg-elevated'
            }`}
          >
            <Circle className={`w-4 h-4 ${isRecording ? 'fill-current live-pulse' : ''}`} aria-hidden />
            <span>Record</span>
          </button>
        )}

        {/* Compact More Menu on <768px */}
        <div ref={moreRef} className="relative md:hidden">
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            aria-label="More controls"
            aria-expanded={moreOpen}
            className={ITEM_GHOST}
          >
            <MoreHorizontal className="w-4 h-4" aria-hidden />
            <span>More</span>
          </button>
          {moreOpen && (
            <div className="animate-popoverIn absolute bottom-14 right-0 w-44 rounded-xl bg-surface border border-line p-1.5 shadow-xl z-50 text-xs space-y-1">
              {isJunior && (
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onOpenMobileModal();
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2.5 rounded-lg text-fg hover:bg-elevated transition cursor-pointer"
                >
                  <Smartphone className="w-4 h-4" aria-hidden />
                  <span>Pair Mobile</span>
                </button>
              )}
              {screenShareSupported && onShareScreen && (
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onShareScreen();
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2.5 rounded-lg text-fg hover:bg-elevated transition cursor-pointer"
                >
                  <MonitorUp className="w-4 h-4" aria-hidden />
                  <span>{isScreenSharing ? 'Stop X-Ray Share' : 'Share X-Ray'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  onOpenRecording();
                }}
                className="w-full flex items-center gap-2 px-3 py-2.5 rounded-lg text-fg hover:bg-elevated transition cursor-pointer"
              >
                <Circle className="w-4 h-4" aria-hidden />
                <span>Record Locally</span>
              </button>
            </div>
          )}
        </div>

        <span className="w-px h-7 bg-line mx-1" aria-hidden />

        {/* End Consultation */}
        <button
          type="button"
          onClick={onEndCall}
          aria-label="End consultation"
          className={`${ITEM_BASE} bg-danger-soft hover:bg-danger/20 text-danger font-semibold`}
        >
          <PhoneOff className="w-4 h-4" aria-hidden />
          <span>End</span>
        </button>
      </div>
    </footer>
  );
}
