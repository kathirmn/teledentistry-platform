'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Camera, Mic, Network, Play, Server, Volume2, Video } from 'lucide-react';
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
  idle: { cls: 'bg-slate-800 text-slate-300 border-slate-700', label: 'Not run' },
  running: { cls: 'bg-slate-800 text-cyan-300 border-cyan-800', label: 'Checking' },
  pass: { cls: 'bg-emerald-950 text-emerald-300 border-emerald-800', label: 'Pass' },
  warn: { cls: 'bg-amber-950 text-amber-300 border-amber-800', label: 'Warning' },
  fail: { cls: 'bg-rose-950 text-rose-300 border-rose-800', label: 'Fail' },
};

function Chip({ status }: { status: CheckStatus }) {
  const c = CHIP[status];
  return <span className={`text-xs font-semibold px-2 py-0.5 rounded-md border ${c.cls}`}>{c.label}</span>;
}

function Row({ icon, label, result, children }: { icon: React.ReactNode; label: string; result: CheckResult; children?: React.ReactNode }) {
  return (
    <li className="py-2 border-t border-slate-800 first:border-t-0">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">{icon}{label}</span>
        <Chip status={result.status} />
      </div>
      {result.detail && <p className="text-xs text-slate-400 mt-1">{result.detail}</p>}
      {result.hint && (result.status === 'warn' || result.status === 'fail') && (
        <p className="text-xs text-amber-300 mt-0.5">Fix: {result.hint}</p>
      )}
      {children}
    </li>
  );
}

export interface PreCallPanelProps {
  /** Room token, when it exists, enables the TURN relay probe. */
  roomToken?: string | null;
  /** Pause camera/mic (e.g. while navigating into the room). */
  className?: string;
}

const IDLE: CheckResult = { status: 'idle' };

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
  const [relay, setRelay] = useState<CheckResult>({ status: 'idle', detail: 'Runs after you start or join (needs a room token).' });
  const [retrying, setRetrying] = useState<'cam' | 'mic' | null>(null);

  const startCam = useCallback(async () => {
    camStream.current?.getTracks().forEach((t) => t.stop());
    setCam({ status: 'running' });
    try {
      const s = await startCameraPreview();
      camStream.current = s;
      if (videoRef.current) videoRef.current.srcObject = s;
      const settings = s.getVideoTracks()[0]?.getSettings();
      setCam({ status: 'pass', detail: settings?.width ? `${settings.width}x${settings.height}` : 'Camera ready' });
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
      setMic({ status: 'pass', detail: 'Speak to see the meter move' });
    } catch (err) {
      micStream.current = null;
      setMic(describeMediaError(err, 'microphone'));
    }
  }, []);

  // Camera and microphone are requested independently: no mic must never hide the camera.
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

  useEffect(() => { void runNetwork(); }, [runNetwork]);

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
        if (!cancelled) setRelay({ status: 'fail', detail: err instanceof Error ? err.message : 'TURN check failed', hint: 'Could not fetch relay credentials.' });
      }
    })();
    return () => { cancelled = true; };
  }, [roomToken]);

  const onChime = async () => {
    setSpeaker({ status: 'running', detail: 'Playing chime...' });
    try {
      await playTestChime(sinkId || undefined);
      setSpeaker({ status: 'pass', detail: 'Did you hear the chime? If not, pick another output.' });
    } catch (err) {
      setSpeaker({ status: 'fail', detail: err instanceof Error ? err.message : 'Could not play audio', hint: 'Check volume and the selected output device.' });
    }
  };

  const retryCam = async () => { setRetrying('cam'); await startCam(); setRetrying(null); };
  const retryMic = async () => { setRetrying('mic'); await startMic(); setRetrying(null); };

  const hasVideo = cam.status === 'pass';

  return (
    <div className={`flex flex-col bg-slate-950 rounded-2xl border border-slate-800 p-4 ${className}`}>
      <div className="flex items-center justify-between mb-3 pb-2 border-b border-slate-800">
        <h2 className="font-bold text-xs text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
          <Camera className="w-4 h-4 text-cyan-400" aria-hidden /> Pre-call check
        </h2>
        <button type="button" onClick={() => { void runNetwork(); void startCam(); void startMic(); }} className="text-xs font-semibold text-cyan-300 underline underline-offset-2">
          Re-run all
        </button>
      </div>

      <div className="relative aspect-video bg-black rounded-xl overflow-hidden border border-slate-800 flex items-center justify-center mb-2">
        <video ref={videoRef} autoPlay playsInline muted aria-label="Camera preview" className="w-full h-full object-cover" />
        {!hasVideo && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center text-slate-400 text-xs">
            <Video className="w-8 h-8 mb-1 opacity-50" aria-hidden />
            <span>{cam.status === 'running' ? 'Waiting for camera permission...' : 'No camera preview'}</span>
          </div>
        )}
      </div>

      {cam.error && <HardwareFixCard error={cam.error} device="camera" onRetry={retryCam} retrying={retrying === 'cam'} compact className="mb-2" />}

      <ul>
        <Row icon={<Camera className="w-3.5 h-3.5 text-cyan-400" aria-hidden />} label="Camera" result={cam} />
        <Row icon={<Mic className="w-3.5 h-3.5 text-cyan-400" aria-hidden />} label="Microphone" result={mic}>
          <div
            role="meter"
            aria-label="Microphone input level"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={level}
            className="mt-1.5 w-full h-2 bg-slate-900 rounded-full overflow-hidden border border-slate-800"
          >
            <div className="h-full bg-gradient-to-r from-emerald-500 via-cyan-400 to-amber-400 transition-[width] duration-75" style={{ width: `${level}%` }} />
          </div>
          {mic.error && mic.error.kind !== 'not-found' && (
            <button type="button" onClick={retryMic} className="mt-1.5 text-xs font-semibold text-cyan-300 underline underline-offset-2">Retry microphone</button>
          )}
          {mic.error?.kind === 'not-found' && <p className="text-xs text-slate-400 mt-1">No microphone: you can still join with video only.</p>}
        </Row>
        <Row icon={<Volume2 className="w-3.5 h-3.5 text-cyan-400" aria-hidden />} label="Speaker" result={speaker}>
          <div className="mt-1.5 flex items-center gap-2">
            <button type="button" onClick={onChime} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-100">
              <Play className="w-3.5 h-3.5" aria-hidden /> Play test chime
            </button>
            {supportsSinkId() && outputs.length > 0 && (
              <select aria-label="Speaker output device" value={sinkId} onChange={(e) => setSinkId(e.target.value)} className="min-w-0 flex-1 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200">
                <option value="">Default output</option>
                {outputs.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Speaker ${i + 1}`}</option>)}
              </select>
            )}
          </div>
        </Row>
        <Row icon={<Server className="w-3.5 h-3.5 text-cyan-400" aria-hidden />} label="Signaling server" result={signal} />
        <Row icon={<Network className="w-3.5 h-3.5 text-cyan-400" aria-hidden />} label="Network (STUN)" result={srflx} />
        <Row icon={<Activity className="w-3.5 h-3.5 text-cyan-400" aria-hidden />} label="Firewall relay (TURN)" result={relay} />
      </ul>
    </div>
  );
}
