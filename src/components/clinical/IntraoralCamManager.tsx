'use client';

import React, { useEffect, useRef, useState } from 'react';
import { MediaDeviceInfoSummary } from '@/hooks/useDeviceEnumeration';
import { useModalA11y } from '@/hooks/useModalA11y';
import { MicLevelMeter } from './MicLevelMeter';
import { formatResolution } from '@/lib/format';
import { Camera, RefreshCw, AlertTriangle, ArrowLeftRight, Mic, Volume2, VideoOff, X } from 'lucide-react';

export interface IntraoralCamManagerProps {
  videoDevices: MediaDeviceInfoSummary[];
  audioDevices?: MediaDeviceInfoSummary[];
  /** Speakers from useAudioOutput().speakers */
  speakerDevices?: Array<{ deviceId: string; label: string }>;
  selectedWebcamId: string;
  selectedIntraoralId: string;
  selectedAudioId?: string;
  selectedSpeakerId?: string;
  onSelectWebcam: (deviceId: string) => void;
  onSelectIntraoral: (deviceId: string) => void;
  onSelectAudio?: (deviceId: string) => void;
  onSelectSpeaker?: (deviceId: string) => void;
  /** False on Safari/Firefox (no setSinkId): hides the speaker selector. */
  speakerSelectionSupported?: boolean;
  onPlayTestChime?: () => void;
  /** Exchanges the intraoral and webcam assignments in one click. Defaults to swapping through the two select callbacks. */
  onSwapCameras?: () => void;
  onRefreshDevices: () => void;
  usbContentionWarning?: string | null;
  /** Live streams currently held by the page. Previews REUSE these and never reopen their device (Windows UVC lock). */
  activeIntraoralStream?: MediaStream | null;
  activeWebcamStream?: MediaStream | null;
  activeAudioStream?: MediaStream | null;
  isOpen: boolean;
  onClose: () => void;
}

const FIELD = 'w-full bg-slate-950 border border-slate-700 rounded-lg p-2.5 text-slate-200 text-xs font-mono focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400';

function trackDeviceId(stream?: MediaStream | null): string | undefined {
  return stream?.getVideoTracks()[0]?.getSettings?.().deviceId;
}

/**
 * Live thumbnail for one camera. If the device is already the page's active stream we attach that exact stream.
 * Otherwise we briefly open it at low resolution (exact deviceId) and always stop it on change/unmount.
 */
function CameraPreview({
  deviceId,
  activeStreams,
  excludeDeviceIds,
}: {
  deviceId: string;
  activeStreams: Array<MediaStream | null | undefined>;
  /** Devices held by the page that we must not open a second time even if their stream is not matched yet. */
  excludeDeviceIds: string[];
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [readout, setReadout] = useState('');
  const [status, setStatus] = useState<'idle' | 'loading' | 'live' | 'error'>('idle');
  const [isShared, setIsShared] = useState(false);

  // Primitive dependency so identity churn of the array does not reopen the camera
  const activeKey = activeStreams.map((s) => s?.id ?? '-').join('|');
  const excludeKey = excludeDeviceIds.join('|');

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;
    let own: MediaStream | null = null;
    let poll: ReturnType<typeof setInterval> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setReadout('');
    setIsShared(false);

    if (!deviceId) {
      video.srcObject = null;
      setStatus('idle');
      return;
    }

    const readSettings = (stream: MediaStream, live: boolean) => {
      const t = stream.getVideoTracks()[0];
      const s = t?.getSettings?.() ?? {};
      const fps = typeof s.frameRate === 'number' && Number.isFinite(s.frameRate) ? s.frameRate : undefined;
      if (live) {
        setReadout(formatResolution(s.width, s.height, fps));
      } else {
        const caps = (t?.getCapabilities?.() ?? {}) as MediaTrackCapabilities;
        const w = (caps.width as { max?: number } | undefined)?.max;
        const h = (caps.height as { max?: number } | undefined)?.max;
        const f = (caps.frameRate as { max?: number } | undefined)?.max;
        const r = formatResolution(w, h, f);
        setReadout(r ? `up to ${r}` : '');
      }
    };

    const matched = activeStreams.find((s) => s && s.getVideoTracks().some((t) => t.readyState === 'live') && trackDeviceId(s) === deviceId);
    if (matched) {
      setIsShared(true);
      video.srcObject = matched;
      video.play().catch(() => undefined);
      setStatus('live');
      readSettings(matched, true);
      poll = setInterval(() => readSettings(matched, true), 2000);
      return () => {
        if (poll) clearInterval(poll);
        video.srcObject = null; // never stop the page's stream
      };
    }

    if (excludeDeviceIds.includes(deviceId)) {
      // Held by the page but not (yet) matched: opening it again could lock the UVC driver.
      video.srcObject = null;
      setStatus('error');
      return;
    }

    setStatus('loading');
    timer = setTimeout(async () => {
      try {
        own = await navigator.mediaDevices.getUserMedia({
          video: { deviceId: { exact: deviceId }, width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 10 } },
          audio: false,
        });
        if (cancelled) {
          own.getTracks().forEach((t) => t.stop());
          return;
        }
        video.srcObject = own;
        await video.play().catch(() => undefined);
        setStatus('live');
        readSettings(own, false);
      } catch {
        if (!cancelled) setStatus('error');
      }
    }, 250);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (poll) clearInterval(poll);
      video.srcObject = null;
      own?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId, activeKey, excludeKey]);

  return (
    <div className="shrink-0 w-32">
      <div className="relative w-32 h-24 rounded-lg overflow-hidden bg-sunken border border-line flex items-center justify-center">
        <video ref={videoRef} muted playsInline autoPlay className={`w-full h-full object-cover ${status === 'live' ? 'block' : 'hidden'}`} />
        {status !== 'live' && (
          <div className="flex flex-col items-center gap-1 text-fg-subtle text-xs text-center px-1">
            <VideoOff className="w-5 h-5" aria-hidden="true" />
            {status === 'loading' ? 'Opening…' : status === 'error' ? 'No preview' : 'No device'}
          </div>
        )}
        {status === 'live' && isShared && (
          <span className="absolute top-1 left-1 px-1.5 rounded bg-media-scrim text-media-fg text-[10px] font-semibold">LIVE</span>
        )}
      </div>
      <p className="mt-1 text-xs font-mono clinical-nums text-fg-muted text-center min-h-[1rem]" aria-live="off">
        {readout}
      </p>
    </div>
  );
}

export function IntraoralCamManager({
  videoDevices,
  audioDevices = [],
  speakerDevices = [],
  selectedWebcamId,
  selectedIntraoralId,
  selectedAudioId = '',
  selectedSpeakerId = '',
  onSelectWebcam,
  onSelectIntraoral,
  onSelectAudio,
  onSelectSpeaker,
  speakerSelectionSupported = true,
  onPlayTestChime,
  onSwapCameras,
  onRefreshDevices,
  usbContentionWarning,
  activeIntraoralStream = null,
  activeWebcamStream = null,
  activeAudioStream = null,
  isOpen,
  onClose,
}: IntraoralCamManagerProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalA11y(isOpen, dialogRef, onClose);

  if (!isOpen) return null;

  const sameDevice = Boolean(selectedIntraoralId) && selectedIntraoralId === selectedWebcamId;
  const activeStreams = [activeIntraoralStream, activeWebcamStream];
  // Devices the page currently holds open; a preview must reuse, not reopen, these.
  const heldIds = activeStreams.map(trackDeviceId).filter((x): x is string => Boolean(x));

  const swap = () => {
    if (onSwapCameras) return onSwapCameras();
    const a = selectedIntraoralId;
    const b = selectedWebcamId;
    onSelectIntraoral(b);
    onSelectWebcam(a);
  };

  const audioActiveMatches =
    activeAudioStream && activeAudioStream.getAudioTracks()[0]?.getSettings?.().deviceId === selectedAudioId ? activeAudioStream : null;

  const renderCameraRow = (
    title: string,
    hint: string,
    value: string,
    onChange: (id: string) => void,
    otherValue: string,
    otherName: string,
    idPrefix: string
  ) => (
    <div className="flex gap-3 items-start">
      <CameraPreview deviceId={value} activeStreams={activeStreams} excludeDeviceIds={heldIds} />
      <div className="flex-1 min-w-0">
        <label htmlFor={`${idPrefix}-select`} className="flex items-center justify-between font-semibold text-slate-200 mb-1.5 text-xs">
          <span>{title}</span>
          <span className="text-cyan-400 font-mono font-normal">{hint}</span>
        </label>
        <select id={`${idPrefix}-select`} value={value} onChange={(e) => onChange(e.target.value)} className={FIELD}>
          <option value="">-- Select device --</option>
          {videoDevices.map((d) => (
            <option key={`${idPrefix}-${d.deviceId}`} value={d.deviceId} disabled={d.deviceId === otherValue}>
              {d.label}
              {d.deviceId === otherValue ? ` (in use as ${otherName})` : ''}
            </option>
          ))}
        </select>
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4 animate-fadeIn">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="devices-title"
        tabIndex={-1}
        className="relative w-full max-w-2xl max-h-[95vh] overflow-y-auto bg-surface border border-line rounded-2xl shadow-2xl p-6 text-fg animate-popoverIn"
      >
        <div className="flex items-center justify-between pb-3 mb-4 border-b border-line">
          <div className="flex items-center gap-2">
            <Camera className="w-5 h-5 text-accent" aria-hidden="true" />
            <h3 id="devices-title" className="text-base font-semibold text-fg">
              Camera, microphone &amp; speaker setup
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRefreshDevices}
              title="Scan for newly connected USB devices"
              className="flex items-center gap-1 px-2.5 py-1.5 text-xs text-fg bg-elevated hover:bg-sunken border border-line rounded-lg transition active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" /> Re-scan USB
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close device settings"
              className="p-1.5 rounded-lg text-fg-muted hover:text-fg hover:bg-elevated transition active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {usbContentionWarning && (
          <div role="alert" className="flex items-start gap-2.5 bg-warning-soft border border-warning/30 p-3 rounded-xl mb-4 text-xs text-fg">
            <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <span className="font-semibold text-warning">USB 2.0 bus constraint: </span>
              {usbContentionWarning}
            </div>
          </div>
        )}

        <div className="space-y-4">
          {renderCameraRow('Primary USB intraoral wand', 'Macro dental view', selectedIntraoralId, onSelectIntraoral, selectedWebcamId, 'webcam', 'intra')}

          <div className="flex items-center justify-center">
            <button
              type="button"
              onClick={swap}
              disabled={!selectedIntraoralId && !selectedWebcamId}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-line bg-elevated hover:bg-sunken text-xs font-medium text-fg disabled:opacity-40 transition active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" aria-hidden="true" /> Swap cameras
            </button>
          </div>

          {renderCameraRow('Clinician / face webcam', 'Room & ergonomics', selectedWebcamId, onSelectWebcam, selectedIntraoralId, 'intraoral', 'web')}

          {sameDevice && (
            <p role="alert" className="text-xs text-warning">
              The same camera is selected twice. Pick a different device for one of the views.
            </p>
          )}

          {(audioDevices.length > 0 || speakerDevices.length > 0) && (
            <div className="pt-4 border-t border-line space-y-4">
              {audioDevices.length > 0 && onSelectAudio && (
                <div>
                  <label htmlFor="mic-select" className="flex items-center gap-1.5 font-medium text-fg mb-1.5 text-xs">
                    <Mic className="w-3.5 h-3.5 text-success" aria-hidden="true" /> Microphone
                  </label>
                  <select id="mic-select" value={selectedAudioId} onChange={(e) => onSelectAudio(e.target.value)} className={FIELD}>
                    {audioDevices.map((d) => (
                      <option key={`mic-${d.deviceId}`} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                  <MicLevelMeter className="mt-2" stream={audioActiveMatches} deviceId={selectedAudioId} active={Boolean(selectedAudioId)} />
                </div>
              )}

              {speakerSelectionSupported && speakerDevices.length > 0 && onSelectSpeaker && (
                <div>
                  <label htmlFor="speaker-select" className="flex items-center gap-1.5 font-medium text-fg mb-1.5 text-xs">
                    <Volume2 className="w-3.5 h-3.5 text-accent" aria-hidden="true" /> Speaker / headset output
                  </label>
                  <div className="flex gap-2">
                    <select id="speaker-select" value={selectedSpeakerId} onChange={(e) => onSelectSpeaker(e.target.value)} className={FIELD}>
                      <option value="">System default</option>
                      {speakerDevices.map((d) => (
                        <option key={`spk-${d.deviceId}`} value={d.deviceId}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                    {onPlayTestChime && (
                      <button
                        type="button"
                        onClick={onPlayTestChime}
                        className="shrink-0 px-3 rounded-lg border border-line bg-elevated hover:bg-sunken text-xs font-medium text-fg transition active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        Test
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="mt-6 pt-4 border-t border-line flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-lg bg-accent hover:bg-accent-hover text-accent-fg font-medium text-xs transition active:scale-[0.97] shadow focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Apply &amp; close
          </button>
        </div>
      </div>
    </div>
  );
}
