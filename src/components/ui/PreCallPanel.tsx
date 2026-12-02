'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Mic, Network, Play, Video, Volume2 } from 'lucide-react';
import { HardwareFixCard } from './HardwareFixCard';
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

const CHIP: Record<CheckStatus, { cls: string; label: string }> = {
  idle: { cls: 'bg-elevated text-fg-muted border-line', label: 'Not run' },
  running: { cls: 'bg-accent-soft text-accent-soft-fg border-accent/40', label: 'Checking' },
  pass: { cls: 'bg-success-soft text-success border-success/40', label: 'Ready' },
  warn: { cls: 'bg-warning-soft text-warning border-warning/40', label: 'Limited' },
  fail: { cls: 'bg-danger-soft text-danger border-danger/40', label: 'Issue' },
};

function Chip({ status }: { status: CheckStatus }) {
  const c = CHIP[status];
  return <span className={`text-xs font-semibold px-2.5 py-0.5 rounded-md border ${c.cls}`}>{c.label}</span>;
}

function Row({
  icon,
  label,
  result,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  result: CheckResult;
  children?: React.ReactNode;
}) {
  return (
    <li className="py-2.5 border-t border-line first:border-t-0">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-xs font-semibold text-fg">
          <span className="text-accent">{icon}</span>
          {label}
        </span>
        <Chip status={result.status} />
      </div>
      {result.detail && <p className="text-xs text-fg-muted mt-1">{result.detail}</p>}
      {result.hint && (result.status === 'warn' || result.status === 'fail') && (
        <p className="text-xs font-medium text-warning mt-0.5">Fix: {result.hint}</p>
      )}
      {children}
    </li>
  );
}

export interface PreCallPanelProps {
  /** Room token, when it exists, enables the relay probe. */
  roomToken?: string | null;
  className?: string;
}

const IDLE: CheckResult = { status: 'idle' };

const SECONDARY_BTN =
  'min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-surface hover:bg-elevated border border-line text-fg font-semibold text-xs transition cursor-pointer';

export function PreCallPanel({ roomToken, className = '' }: PreCallPanelProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const camStream = useRef<MediaStream | null>(null);
  const micStream = useRef<MediaStream | null>(null);
  const stopVu = useRef<(() => void) | null>(null);

  const [cam, setCam] = useState<CheckResult>({ status: 'running' });
  const [mic, setMic] = useState<CheckResult>({ status: 'running' });
  const [level, setLevel] = useState(0);
  const [speaker, setSpeaker] = useState<CheckResult>(IDLE);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [sinkId, setSinkId] = useState('');
  const [signal, setSignal] = useState<CheckResult>(IDLE);
  const [srflx, setSrflx] = useState<CheckResult>(IDLE);
  const [relay, setRelay] = useState<CheckResult>({ status: 'idle', detail: 'Verified once a consultation starts or joins.' });
  const [retrying, setRetrying] = useState<'cam' | 'mic' | null>(null);

  const startCam = useCallback(async () => {
    camStream.current?.getTracks().forEach((t) => t.stop());
    setCam({ status: 'running' });
    try {
      const s = await startCameraPreview();
      camStream.current = s;
      if (videoRef.current) videoRef.current.srcObject = s;
      const settings = s.getVideoTracks()[0]?.getSettings();
      setCam({ status: 'pass', detail: settings?.width ? `${settings.width}×${settings.height} ready` : 'Camera ready' });
    } catch (err) {
      camStream.current = null;
      setCam(describeMediaError(err, 'camera'));
    }
  }, []);

  const startMic = useCallback(async () => {
    stopVu.current?.();
    stopVu.current = null;
    micStream.current?.getTracks().forEach((t) => t.stop());
    setMic({ status: 'running' });
    setLevel(0);
    try {
      const s = await startMicStream();
      micStream.current = s;
      stopVu.current = startVuMeter(s, setLevel);
      setMic({ status: 'pass', detail: 'Speak to check input level' });
    } catch (err) {
      micStream.current = null;
      setMic(describeMediaError(err, 'microphone'));
    }
  }, []);

  // Camera and microphone are requested independently: no mic never hides the camera.
  useEffect(() => {
    void startCam();
    void startMic();
    void listOutputDevices().then(setOutputs);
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

  // Relay probe runs once a room token exists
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

  const onChime = async () => {
    setSpeaker({ status: 'running', detail: 'Playing chime...' });
    try {
      await playTestChime(sinkId || undefined);
      setSpeaker({ status: 'pass', detail: 'Did you hear the chime? Pick another output if not.' });
    } catch (err) {
      setSpeaker({
        status: 'fail',
        detail: err instanceof Error ? err.message : 'Could not play audio',
        hint: 'Check volume and the selected output device.',
      });
    }
  };

  const retryCam = async () => {
    setRetrying('cam');
    await startCam();
    setRetrying(null);
  };
  const retryMic = async () => {
    setRetrying('mic');
    await startMic();
    setRetrying(null);
  };

  const hasVideo = cam.status === 'pass';

  // Aggregate network readiness into one plain-language status for clinicians
  const networkSummary: CheckResult = (() => {
    if (signal.status === 'fail' || srflx.status === 'fail') {
      return { status: 'fail', detail: 'Network blocked — see technical details below.' };
    }
    if (signal.status === 'running' || srflx.status === 'running' || relay.status === 'running') {
      return { status: 'running', detail: 'Testing clinic connection...' };
    }
    if (signal.status === 'pass' && srflx.status === 'pass') {
      return {
        status: relay.status === 'fail' ? 'warn' : 'pass',
        detail: relay.status === 'pass' ? 'Direct & firewall relay ready' : 'Clinic server reachable',
      };
    }
    return { status: 'warn', detail: 'Partial connectivity — see technical details.' };
  })();

  return (
    <aside aria-label="Equipment and connection check" className={`flex flex-col bg-elevated rounded-2xl border border-line p-4 ${className}`}>
      <div className="flex items-center justify-between mb-3 pb-2.5 border-b border-line gap-2">
        <h2 className="font-display font-bold text-xs text-fg uppercase tracking-wider flex items-center gap-1.5">
          <Camera className="w-4 h-4 text-accent" aria-hidden /> Equipment check
        </h2>
        <button
          type="button"
          onClick={() => {
            void runNetwork();
            void startCam();
            void startMic();
          }}
          className={SECONDARY_BTN}
        >
          Re-check all
        </button>
      </div>

      <div className="relative aspect-video bg-sunken rounded-xl overflow-hidden border border-line flex items-center justify-center mb-3">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          aria-label="Camera preview"
          className={`w-full h-full object-cover ${hasVideo ? 'block' : 'hidden'}`}
        />
        {!hasVideo && (
          <div className="flex flex-col items-center justify-center p-4 text-center text-fg-muted text-xs gap-1.5">
            <Video className="w-8 h-8 text-fg-subtle" aria-hidden />
            <span className="font-medium">
              {cam.status === 'running' ? 'Waiting for camera permission...' : 'Camera standby — allow access to preview'}
            </span>
          </div>
        )}
      </div>

      {cam.error && (
        <HardwareFixCard error={cam.error} device="camera" onRetry={retryCam} retrying={retrying === 'cam'} compact className="mb-3" />
      )}

      <ul>
        <Row icon={<Camera className="w-4 h-4" aria-hidden />} label="Camera" result={cam} />
        <Row icon={<Mic className="w-4 h-4" aria-hidden />} label="Microphone" result={mic}>
          <div
            role="meter"
            aria-label="Microphone input level"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={level}
            className="mt-2 w-full h-2 bg-surface rounded-full overflow-hidden border border-line"
          >
            <div className="h-full bg-accent transition-[width] duration-75" style={{ width: `${level}%` }} />
          </div>
          {mic.error && mic.error.kind !== 'not-found' && (
            <button type="button" onClick={retryMic} className={`${SECONDARY_BTN} mt-2`}>
              Retry microphone
            </button>
          )}
          {mic.error?.kind === 'not-found' && (
            <p className="text-xs text-fg-muted mt-1">No microphone detected — you can still join with video only.</p>
          )}
        </Row>
        <Row icon={<Volume2 className="w-4 h-4" aria-hidden />} label="Speaker" result={speaker}>
          <div className="mt-2 flex flex-col sm:flex-row sm:items-end gap-2">
            {supportsSinkId() && outputs.length > 0 && (
              <div className="min-w-0 flex-1">
                <label htmlFor="precall-speaker" className="block text-xs font-medium text-fg-muted mb-1">
                  Output device
                </label>
                <select
                  id="precall-speaker"
                  value={sinkId}
                  onChange={(e) => setSinkId(e.target.value)}
                  className="w-full min-h-[44px] bg-surface border border-line rounded-xl px-2.5 py-2 text-xs text-fg focus:outline-none focus:border-accent"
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
            <button type="button" onClick={onChime} className={`${SECONDARY_BTN} shrink-0`}>
              <Play className="w-3.5 h-3.5" aria-hidden />
              <span>Play test chime</span>
            </button>
          </div>
        </Row>
        <Row icon={<Network className="w-4 h-4" aria-hidden />} label="Clinic connection" result={networkSummary}>
          <details className="mt-2 text-xs text-fg-muted">
            <summary className="cursor-pointer font-semibold text-accent underline underline-offset-2 py-1">
              Technical details
            </summary>
            <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 bg-surface border border-line rounded-lg p-2.5 font-mono text-xs">
              <dt className="text-fg-subtle">Signaling</dt>
              <dd className="text-fg">{CHIP[signal.status].label}{signal.detail ? ` — ${signal.detail}` : ''}</dd>
              <dt className="text-fg-subtle">STUN</dt>
              <dd className="text-fg">{CHIP[srflx.status].label}{srflx.detail ? ` — ${srflx.detail}` : ''}</dd>
              <dt className="text-fg-subtle">TURN relay</dt>
              <dd className="text-fg">{CHIP[relay.status].label}{relay.detail ? ` — ${relay.detail}` : ''}</dd>
            </dl>
          </details>
        </Row>
      </ul>
    </aside>
  );
}
