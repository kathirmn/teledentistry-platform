'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  Camera,
  CameraOff,
  ChevronUp,
  Mic,
  MicOff,
  Play,
  RefreshCw,
  Volume2,
  X,
} from 'lucide-react';
import {
  checkSignaling,
  describeMediaError,
  judgeRelay,
  judgeSrflx,
  listOutputDevices,
  playTestChime,
  probeIce,
  PUBLIC_STUN,
  startCameraPreview,
  startMicStream,
  startVuMeter,
  supportsSinkId,
  type CheckResult,
  type CheckStatus,
} from '@/lib/precall-checks';
import { fetchIceServers } from '@/lib/lobby-api';
import { savePrejoinPrefs, type PrejoinMediaPrefs } from '@/lib/prejoin-prefs';

export interface PreCallPanelProps {
  /** Room token, when it exists, enables the relay probe. */
  roomToken?: string | null;
  className?: string;
  onMediaPrefsChange?: (prefs: PrejoinMediaPrefs) => void;
}

type PopoverKind = 'mic' | 'cam' | 'speaker' | null;

const IDLE: CheckResult = { status: 'idle' };

const CHIP: Record<CheckStatus, { dot: string; text: string; label: string }> = {
  idle: { dot: 'bg-fg-subtle', text: 'text-fg-muted', label: 'Not run' },
  running: { dot: 'bg-accent animate-pulse', text: 'text-fg-muted', label: 'Checking' },
  pass: { dot: 'bg-success', text: 'text-success', label: 'Ready' },
  warn: { dot: 'bg-warning', text: 'text-warning', label: 'Limited' },
  fail: { dot: 'bg-danger', text: 'text-danger', label: 'Issue' },
};

export function PreCallPanel({ roomToken, className = '', onMediaPrefsChange }: PreCallPanelProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const camStream = useRef<MediaStream | null>(null);
  const micStream = useRef<MediaStream | null>(null);
  const stopVu = useRef<(() => void) | null>(null);
  const controlsRef = useRef<HTMLDivElement>(null);

  const [cam, setCam] = useState<CheckResult>({ status: 'running' });
  const [mic, setMic] = useState<CheckResult>({ status: 'running' });
  const [camMuted, setCamMuted] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const camMutedRef = useRef(camMuted);
  camMutedRef.current = camMuted;
  const micMutedRef = useRef(micMuted);
  micMutedRef.current = micMuted;
  const [level, setLevel] = useState(0);

  const [videoInputs, setVideoInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [selectedCamId, setSelectedCamId] = useState('');
  const [selectedMicId, setSelectedMicId] = useState('');
  const [sinkId, setSinkId] = useState('');

  const [speaker, setSpeaker] = useState<CheckResult>(IDLE);
  const [signal, setSignal] = useState<CheckResult>(IDLE);
  const [srflx, setSrflx] = useState<CheckResult>(IDLE);
  const [relay, setRelay] = useState<CheckResult>({ status: 'idle', detail: 'Verified when room starts or joins.' });

  const [popover, setPopover] = useState<PopoverKind>(null);
  const [diagOpen, setDiagOpen] = useState(false);
  const diagTitleId = useId();

  const refreshDeviceLists = useCallback(async () => {
    try {
      const [all, outs] = await Promise.all([
        navigator.mediaDevices?.enumerateDevices?.() ?? Promise.resolve([]),
        listOutputDevices(),
      ]);
      setVideoInputs(all.filter((d) => d.kind === 'videoinput'));
      setAudioInputs(all.filter((d) => d.kind === 'audioinput'));
      setOutputs(outs);
    } catch {
      /* ignore */
    }
  }, []);

  const startCam = useCallback(
    async (deviceId?: string) => {
      camStream.current?.getTracks().forEach((t) => t.stop());
      setCam({ status: 'running' });
      try {
        const s = deviceId
          ? await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
          : await startCameraPreview();
        camStream.current = s;
        s.getVideoTracks().forEach((t) => {
          t.enabled = !camMutedRef.current;
        });
        if (videoRef.current) videoRef.current.srcObject = s;
        const settings = s.getVideoTracks()[0]?.getSettings();
        if (settings?.deviceId) setSelectedCamId(settings.deviceId);
        setCam({ status: 'pass', detail: settings?.width ? `${settings.width}×${settings.height}` : 'Camera ready' });
        void refreshDeviceLists();
      } catch (err) {
        camStream.current = null;
        setCam(describeMediaError(err, 'camera'));
      }
    },
    [refreshDeviceLists]
  );

  const startMic = useCallback(
    async (deviceId?: string) => {
      stopVu.current?.();
      stopVu.current = null;
      micStream.current?.getTracks().forEach((t) => t.stop());
      setMic({ status: 'running' });
      setLevel(0);
      try {
        const s = deviceId
          ? await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: deviceId }, echoCancellation: true, noiseSuppression: true }, video: false })
          : await startMicStream();
        micStream.current = s;
        s.getAudioTracks().forEach((t) => {
          t.enabled = !micMutedRef.current;
        });
        const settings = s.getAudioTracks()[0]?.getSettings();
        if (settings?.deviceId) setSelectedMicId(settings.deviceId);
        stopVu.current = startVuMeter(s, setLevel);
        setMic({ status: 'pass', detail: 'Active' });
        void refreshDeviceLists();
      } catch (err) {
        micStream.current = null;
        setMic(describeMediaError(err, 'microphone'));
      }
    },
    [refreshDeviceLists]
  );

  useEffect(() => {
    const prefs: PrejoinMediaPrefs = {
      micEnabled: !micMuted,
      camEnabled: !camMuted,
      ...(selectedMicId ? { preferredMicId: selectedMicId } : {}),
      ...(selectedCamId ? { preferredCamId: selectedCamId } : {}),
    };
    savePrejoinPrefs(null, prefs);
    onMediaPrefsChange?.(prefs);
  }, [camMuted, micMuted, selectedCamId, selectedMicId, onMediaPrefsChange]);

  useEffect(() => {
    void startCam();
    void startMic();
    return () => {
      stopVu.current?.();
      camStream.current?.getTracks().forEach((t) => t.stop());
      micStream.current?.getTracks().forEach((t) => t.stop());
    };
  }, [startCam, startMic]);

  const runNetwork = useCallback(async () => {
    setSignal({ status: 'running' });
    setSrflx({ status: 'running' });
    void checkSignaling().then(setSignal);
    const stunResult = await probeIce(PUBLIC_STUN);
    setSrflx(judgeSrflx(stunResult));
  }, []);

  useEffect(() => {
    void runNetwork();
  }, [runNetwork]);

  useEffect(() => {
    if (!roomToken) return;
    let cancelled = false;
    setRelay({ status: 'running' });
    (async () => {
      try {
        const { iceServers } = await fetchIceServers(roomToken);
        const r = await probeIce(iceServers, 8000);
        if (!cancelled) setRelay(judgeRelay(r));
      } catch (err) {
        if (!cancelled) {
          setRelay({
            status: 'fail',
            detail: err instanceof Error ? err.message : 'Relay check failed',
            hint: 'Could not reach media relay.',
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [roomToken]);

  // Close floating device popovers on outside click / Escape
  useEffect(() => {
    if (!popover) return;
    const onDown = (e: MouseEvent) => {
      if (controlsRef.current && !controlsRef.current.contains(e.target as Node)) setPopover(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopover(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [popover]);

  useEffect(() => {
    if (!diagOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDiagOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [diagOpen]);

  const toggleCamMute = () => {
    const nextMuted = !camMuted;
    setCamMuted(nextMuted);
    const track = camStream.current?.getVideoTracks()[0];
    if (track) {
      track.enabled = !nextMuted;
    } else if (!nextMuted) {
      void startCam();
    }
  };

  const toggleMicMute = () => {
    const nextMuted = !micMuted;
    setMicMuted(nextMuted);
    const track = micStream.current?.getAudioTracks()[0];
    if (track) {
      track.enabled = !nextMuted;
    } else if (!nextMuted) {
      void startMic();
    }
  };

  const onChime = async () => {
    setSpeaker({ status: 'running', detail: 'Playing chime...' });
    try {
      await playTestChime(sinkId || undefined);
      setSpeaker({ status: 'pass', detail: 'Chime played' });
    } catch (err) {
      setSpeaker({
        status: 'fail',
        detail: err instanceof Error ? err.message : 'Could not play audio',
        hint: 'Check volume and selected output.',
      });
    }
  };

  const hasVideo = cam.status === 'pass' && !camMuted;

  // Overall readiness summary for the 36px status strip
  const summary = (() => {
    if (cam.status === 'running' || mic.status === 'running' || signal.status === 'running') {
      return { dot: 'bg-accent animate-pulse', text: 'text-fg-muted', label: 'Checking camera & network...' };
    }
    if (signal.status === 'fail' || srflx.status === 'fail') {
      return { dot: 'bg-danger', text: 'text-danger', label: 'Network connection blocked' };
    }
    if (cam.status === 'fail') {
      return { dot: 'bg-warning', text: 'text-warning', label: cam.error?.title || 'Camera unavailable' };
    }
    if (mic.status === 'fail' && mic.error?.kind !== 'not-found') {
      return { dot: 'bg-warning', text: 'text-warning', label: mic.error?.title || 'Microphone unavailable' };
    }
    if (camMuted && micMuted) {
      return { dot: 'bg-success', text: 'text-fg-muted', label: 'Ready · Camera & mic off' };
    }
    if (camMuted) {
      return { dot: 'bg-success', text: 'text-fg-muted', label: 'Ready · Camera off' };
    }
    if (micMuted) {
      return { dot: 'bg-success', text: 'text-fg-muted', label: 'Ready · Mic muted' };
    }
    return { dot: 'bg-success', text: 'text-fg-muted', label: 'All systems ready' };
  })();

  const barHeights = [
    Math.max(6, Math.min(16, Math.round(6 + level * 0.12))),
    Math.max(12, Math.min(20, Math.round(12 + level * 0.14))),
    Math.max(6, Math.min(16, Math.round(6 + level * 0.12))),
  ];

  return (
    <div className={`flex flex-col ${className}`}>
      {/* 16:9 Studio Preview */}
      <div className="relative aspect-video w-full rounded-2xl overflow-hidden bg-sunken border border-line">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          aria-label="Camera preview"
          className={`w-full h-full object-cover ${hasVideo ? 'block' : 'hidden'}`}
        />

        {!hasVideo && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-6 pb-24 text-center gap-2.5 bg-gradient-to-b from-sunken to-elevated/60">
            <div className="w-12 h-12 rounded-full bg-surface/80 border border-line flex items-center justify-center text-fg-subtle">
              <CameraOff className="w-5 h-5" aria-hidden />
            </div>
            <p className="text-sm font-medium text-fg">
              {camMuted
                ? 'Camera is off'
                : cam.status === 'running'
                ? 'Starting camera preview...'
                : cam.error?.title || 'Camera standby'}
            </p>
            {cam.status === 'fail' && (
              <button
                type="button"
                onClick={() => void startCam()}
                className="min-h-[36px] px-3.5 py-1.5 rounded-full bg-surface hover:bg-elevated border border-line text-xs font-semibold text-fg transition cursor-pointer"
              >
                Check camera again
              </button>
            )}
          </div>
        )}

        {/* Floating Glassmorphic Studio Controls */}
        <div
          ref={controlsRef}
          className="absolute bottom-3 inset-x-3 flex items-center justify-between gap-2 pointer-events-none"
        >
          <div className="pointer-events-auto relative flex items-center gap-0.5 rounded-full bg-media-scrim/80 backdrop-blur-md border border-media-border/20 p-1 text-media-fg shadow-lg">
            {/* Mic Toggle + Chevron */}
            <div className="flex items-center">
              <button
                type="button"
                onClick={toggleMicMute}
                aria-label={micMuted ? 'Unmute microphone' : 'Mute microphone'}
                aria-pressed={micMuted}
                className={`h-9 w-9 rounded-full inline-flex items-center justify-center transition cursor-pointer ${
                  micMuted || mic.status === 'fail' ? 'bg-rose-600 text-white' : 'hover:bg-white/15 text-media-fg'
                }`}
              >
                {micMuted || mic.status === 'fail' ? <MicOff className="w-4 h-4" aria-hidden /> : <Mic className="w-4 h-4" aria-hidden />}
              </button>
              <button
                type="button"
                aria-label="Select microphone"
                aria-expanded={popover === 'mic'}
                onClick={() => setPopover((p) => (p === 'mic' ? null : 'mic'))}
                className="h-9 w-5 rounded-full inline-flex items-center justify-center hover:bg-white/15 text-media-fg-muted transition cursor-pointer"
              >
                <ChevronUp className="w-3.5 h-3.5" aria-hidden />
              </button>
            </div>

            <span className="w-px h-5 bg-media-border/20 mx-0.5" aria-hidden />

            {/* Camera Toggle + Chevron */}
            <div className="flex items-center">
              <button
                type="button"
                onClick={toggleCamMute}
                aria-label={camMuted ? 'Turn camera on' : 'Turn camera off'}
                aria-pressed={camMuted}
                className={`h-9 w-9 rounded-full inline-flex items-center justify-center transition cursor-pointer ${
                  camMuted || cam.status === 'fail' ? 'bg-rose-600 text-white' : 'hover:bg-white/15 text-media-fg'
                }`}
              >
                {camMuted || cam.status === 'fail' ? <CameraOff className="w-4 h-4" aria-hidden /> : <Camera className="w-4 h-4" aria-hidden />}
              </button>
              <button
                type="button"
                aria-label="Select camera"
                aria-expanded={popover === 'cam'}
                onClick={() => setPopover((p) => (p === 'cam' ? null : 'cam'))}
                className="h-9 w-5 rounded-full inline-flex items-center justify-center hover:bg-white/15 text-media-fg-muted transition cursor-pointer"
              >
                <ChevronUp className="w-3.5 h-3.5" aria-hidden />
              </button>
            </div>

            <span className="w-px h-5 bg-media-border/20 mx-0.5" aria-hidden />

            {/* Speaker / Test Sound */}
            <button
              type="button"
              aria-label="Speaker and test sound"
              aria-expanded={popover === 'speaker'}
              onClick={() => setPopover((p) => (p === 'speaker' ? null : 'speaker'))}
              className="h-9 px-2.5 rounded-full inline-flex items-center gap-1.5 hover:bg-white/15 text-xs font-medium text-media-fg transition cursor-pointer"
            >
              <Volume2 className="w-4 h-4" aria-hidden />
              <span className="hidden sm:inline">Audio</span>
            </button>

            {/* Upward Device Popovers */}
            {popover === 'mic' && (
              <div className="absolute bottom-12 left-0 w-64 rounded-xl bg-surface border border-line p-2 shadow-xl text-fg z-30">
                <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">Microphone</p>
                {audioInputs.length === 0 ? (
                  <p className="px-2 py-1.5 text-xs text-fg-muted">No microphones detected</p>
                ) : (
                  audioInputs.map((d, i) => (
                    <button
                      key={d.deviceId || i}
                      type="button"
                      onClick={() => {
                        setPopover(null);
                        void startMic(d.deviceId);
                      }}
                      className={`w-full text-left px-2.5 py-2 rounded-lg text-xs truncate transition cursor-pointer ${
                        d.deviceId === selectedMicId ? 'bg-accent-soft text-accent-soft-fg font-semibold' : 'hover:bg-elevated text-fg'
                      }`}
                    >
                      {d.label || `Microphone ${i + 1}`}
                    </button>
                  ))
                )}
              </div>
            )}

            {popover === 'cam' && (
              <div className="absolute bottom-12 left-10 w-64 rounded-xl bg-surface border border-line p-2 shadow-xl text-fg z-30">
                <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">Camera</p>
                {videoInputs.length === 0 ? (
                  <p className="px-2 py-1.5 text-xs text-fg-muted">No cameras detected</p>
                ) : (
                  videoInputs.map((d, i) => (
                    <button
                      key={d.deviceId || i}
                      type="button"
                      onClick={() => {
                        setPopover(null);
                        void startCam(d.deviceId);
                      }}
                      className={`w-full text-left px-2.5 py-2 rounded-lg text-xs truncate transition cursor-pointer ${
                        d.deviceId === selectedCamId ? 'bg-accent-soft text-accent-soft-fg font-semibold' : 'hover:bg-elevated text-fg'
                      }`}
                    >
                      {d.label || `Camera ${i + 1}`}
                    </button>
                  ))
                )}
              </div>
            )}

            {popover === 'speaker' && (
              <div className="absolute bottom-12 left-20 w-64 rounded-xl bg-surface border border-line p-2.5 shadow-xl text-fg z-30 space-y-2">
                {supportsSinkId() && outputs.length > 0 && (
                  <div>
                    <label htmlFor="studio-speaker" className="block px-1 pb-1 text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">
                      Speaker output
                    </label>
                    <select
                      id="studio-speaker"
                      value={sinkId}
                      onChange={(e) => setSinkId(e.target.value)}
                      className="w-full min-h-[36px] bg-elevated border border-line rounded-lg px-2 py-1 text-xs text-fg focus:outline-none focus:border-accent"
                    >
                      <option value="">Default output</option>
                      {outputs.map((d, i) => (
                        <option key={d.deviceId || i} value={d.deviceId}>
                          {d.label || `Speaker ${i + 1}`}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => void onChime()}
                  className="w-full min-h-[36px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-elevated hover:bg-sunken border border-line text-xs font-semibold text-fg transition cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 text-accent" aria-hidden />
                  <span>Test speaker sound</span>
                </button>
              </div>
            )}
          </div>

          {/* Live Audio-Level Equalizer Pill */}
          <div
            role="meter"
            aria-label="Microphone input level"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={micMuted ? 0 : level}
            className="pointer-events-auto h-9 px-3 rounded-full bg-media-scrim/80 backdrop-blur-md border border-media-border/20 flex items-center gap-[3px]"
          >
            {micMuted || mic.status === 'fail' ? (
              <MicOff className="w-3.5 h-3.5 text-media-fg/60" aria-hidden />
            ) : (
              barHeights.map((h, i) => (
                <span
                  key={i}
                  className="w-[3px] rounded-full transition-all duration-75 bg-emerald-400"
                  style={{ height: `${h}px` }}
                />
              ))
            )}
          </div>
        </div>
      </div>

      {/* Single 36px Status Strip Directly Below Video */}
      <div className="h-9 mt-2 px-1 flex items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`w-2 h-2 rounded-full shrink-0 ${summary.dot}`} aria-hidden />
          <span className={`font-medium truncate ${summary.text}`}>{summary.label}</span>
        </div>

        <button
          type="button"
          onClick={() => setDiagOpen(true)}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium text-fg-muted hover:text-fg hover:bg-elevated transition cursor-pointer shrink-0"
        >
          <Activity className="w-3.5 h-3.5" aria-hidden />
          <span>Diagnostics</span>
        </button>
      </div>

      {/* Clean Diagnostics Modal */}
      {diagOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[160] flex items-center justify-center p-4 bg-black/60"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setDiagOpen(false);
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby={diagTitleId}
              className="animate-fadeIn w-full max-w-md rounded-2xl border border-line bg-surface p-6 text-fg shadow-2xl"
            >
              <div className="flex items-center justify-between mb-4">
                <h2 id={diagTitleId} className="font-display text-base font-semibold text-fg flex items-center gap-2">
                  <Activity className="w-4 h-4 text-accent" aria-hidden />
                  <span>System &amp; network diagnostics</span>
                </h2>
                <button
                  type="button"
                  aria-label="Close diagnostics"
                  onClick={() => setDiagOpen(false)}
                  className="p-1.5 rounded-lg text-fg-muted hover:text-fg hover:bg-elevated transition cursor-pointer"
                >
                  <X className="w-4 h-4" aria-hidden />
                </button>
              </div>

              <dl className="divide-y divide-line text-xs">
                {[
                  { name: 'Camera', res: cam },
                  { name: 'Microphone', res: mic },
                  { name: 'Speaker', res: speaker },
                  { name: 'Signaling server', res: signal },
                  { name: 'Network (STUN)', res: srflx },
                  { name: 'Firewall relay (TURN)', res: relay },
                ].map((row) => {
                  const st = CHIP[row.res.status];
                  return (
                    <div key={row.name} className="py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-3">
                      <div className="flex items-center justify-between gap-2">
                        <dt className="font-medium text-fg shrink-0">{row.name}</dt>
                        <span className={`sm:hidden inline-flex items-center gap-1.5 font-semibold whitespace-nowrap shrink-0 ${st.text}`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} aria-hidden />
                          {st.label}
                        </span>
                      </div>
                      <dd className="flex items-center sm:justify-end gap-2 sm:text-right min-w-0">
                        {row.res.detail && row.res.detail !== st.label && (
                          <span className="text-fg-muted font-mono break-words">{row.res.detail}</span>
                        )}
                        <span className={`hidden sm:inline-flex items-center gap-1.5 font-semibold whitespace-nowrap shrink-0 ${st.text}`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} aria-hidden />
                          {st.label}
                        </span>
                      </dd>
                    </div>
                  );
                })}
              </dl>

              <div className="mt-5 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void runNetwork();
                    void startCam();
                    void startMic();
                  }}
                  className="min-h-[40px] inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-elevated hover:bg-sunken border border-line text-xs font-semibold text-fg transition cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden />
                  <span>Re-check all</span>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
