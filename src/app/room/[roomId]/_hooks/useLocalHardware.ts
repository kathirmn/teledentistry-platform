'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { stopMediaStream, type CameraStreamResult, type useDeviceEnumeration } from '@/hooks/useDeviceEnumeration';
import type { ParticipantRole } from '@/lib/webrtc-types';

type Devices = ReturnType<typeof useDeviceEnumeration>;

export interface UseLocalHardwareArgs {
  /** null until the server confirmed our role (room-state): nothing is acquired before that. */
  role: ParticipantRole | null;
  devices: Devices;
  isAudioMuted: boolean;
  isVideoEnabled?: boolean;
  setWebcamStream: (s: MediaStream | null) => void;
  setIntraoralStream: (s: MediaStream | null) => void;
  setAudioStream: (s: MediaStream | null) => void;
  onCameraLost?: (kind: 'intraoral' | 'webcam') => void;
}

/**
 * Local camera + microphone acquisition.
 * Junior: intraoral (exact deviceId ladder) + webcam + mic. Senior: webcam + mic.
 * Every re-acquisition first stops the previous track (Windows UVC exclusive lock).
 */
export function useLocalHardware({ role, devices, isAudioMuted, isVideoEnabled = true, setWebcamStream, setIntraoralStream, setAudioStream, onCameraLost }: UseLocalHardwareArgs) {
  const { videoDevices, selectedWebcamId, selectedIntraoralId, selectedAudioId, acquireCameraWithFallback, reportError, retry } = devices;

  const activeIntraoralRef = useRef<MediaStream | null>(null);
  const activeWebcamRef = useRef<MediaStream | null>(null);
  const activeAudioRef = useRef<MediaStream | null>(null);
  const [activeIntraoral, setActiveIntraoral] = useState<MediaStream | null>(null);
  const [activeWebcam, setActiveWebcam] = useState<MediaStream | null>(null);
  const videoDevicesRef = useRef(videoDevices);
  videoDevicesRef.current = videoDevices;
  const mutedRef = useRef(isAudioMuted);
  mutedRef.current = isAudioMuted;
  const videoEnabledRef = useRef(isVideoEnabled);
  videoEnabledRef.current = isVideoEnabled;
  const lostRef = useRef(onCameraLost);
  lostRef.current = onCameraLost;

  const adoptIntraoral = useCallback(
    (stream: MediaStream | null) => {
      const track = stream?.getVideoTracks()[0];
      if (stream && track) {
        track.onended = () => {
          console.warn('[Hardware] USB Intraoral camera unplugged/ended');
          if (activeIntraoralRef.current === stream) {
            activeIntraoralRef.current = null;
            setActiveIntraoral(null);
            setIntraoralStream(null);
          }
          lostRef.current?.('intraoral');
        };
      }
      activeIntraoralRef.current = stream;
      setActiveIntraoral(stream);
      setIntraoralStream(stream);
    },
    [setIntraoralStream]
  );

  const adoptWebcam = useCallback(
    (stream: MediaStream | null) => {
      const track = stream?.getVideoTracks()[0];
      if (stream && track) {
        track.onended = () => {
          console.warn('[Hardware] Webcam unplugged/ended');
          if (activeWebcamRef.current === stream) {
            activeWebcamRef.current = null;
            setActiveWebcam(null);
            setWebcamStream(null);
          }
          lostRef.current?.('webcam');
        };
      }
      activeWebcamRef.current = stream;
      setActiveWebcam(stream);
      setWebcamStream(stream);
    },
    [setWebcamStream]
  );

  const acquireAudio = useCallback(
    async (isMounted: () => boolean = () => true) => {
      // Isolated: a missing microphone must NEVER abort camera initialisation
      try {
        const audio = await navigator.mediaDevices.getUserMedia({
          audio: {
            ...(selectedAudioId ? { deviceId: { ideal: selectedAudioId } } : {}),
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: { ideal: 1 },
            sampleRate: { ideal: 48000 },
          },
          video: false,
        });
        if (!isMounted()) {
          stopMediaStream(audio);
          return;
        }
        audio.getAudioTracks().forEach((t) => {
          t.enabled = !mutedRef.current;
        });
        const prev = activeAudioRef.current;
        activeAudioRef.current = audio;
        setAudioStream(audio);
        if (prev && prev !== audio) stopMediaStream(prev);
      } catch (err) {
        console.warn('[Hardware] Audio input unavailable (non-fatal, continuing to cameras):', err);
        reportError('microphone', err);
      }
    },
    [selectedAudioId, reportError, setAudioStream]
  );

  // Microphone
  useEffect(() => {
    if (!role) return;
    let mounted = true;
    void acquireAudio(() => mounted);
    return () => {
      mounted = false;
    };
  }, [role, acquireAudio]);

  // Cameras
  useEffect(() => {
    if (!role) return;
    let mounted = true;

    async function initCameras() {
      if (role === 'junior-dentist') {
        let targetIntraId = selectedIntraoralId;
        let targetWebId = selectedWebcamId;
        const list = videoDevicesRef.current;

        // Auto-assign fallback if both slots point to the same device ID
        if (targetIntraId && targetWebId && targetIntraId === targetWebId && list.length > 1) {
          const alternate = list.find((d) => d.deviceId !== targetIntraId);
          if (alternate) {
            targetWebId = alternate.deviceId;
            console.log(`[Hardware] Resolved camera collision: assigned webcam to alternate ${alternate.label}`);
          }
        }

        if (targetIntraId) {
          try {
            if (activeIntraoralRef.current) {
              stopMediaStream(activeIntraoralRef.current); // release the Windows UVC lock before re-opening
              activeIntraoralRef.current = null;
            }
            const intraResult = await acquireCameraWithFallback(targetIntraId, true);
            if (mounted) adoptIntraoral(intraResult.stream);
            else stopMediaStream(intraResult.stream);
          } catch (err) {
            console.warn('[Hardware] Could not acquire selected intraoral camera:', err);
            if (mounted) {
              setActiveIntraoral(null);
              setIntraoralStream(null);
            }
          }
        }

        if (targetWebId && videoEnabledRef.current) {
          try {
            if (activeWebcamRef.current) {
              stopMediaStream(activeWebcamRef.current);
              activeWebcamRef.current = null;
            }
            const webResult = await acquireCameraWithFallback(targetWebId, false);
            const track = webResult.stream.getVideoTracks()[0];
            const intraTrack = activeIntraoralRef.current?.getVideoTracks()[0];
            // Reject a duplicate if the browser ever returned the intraoral device for the webcam slot
            if (
              intraTrack &&
              track &&
              (track.id === intraTrack.id ||
                (track.getSettings().deviceId && track.getSettings().deviceId === intraTrack.getSettings().deviceId))
            ) {
              console.error('[Hardware] Duplicate camera stream detected between intraoral and webcam! Rejecting duplicate.');
              stopMediaStream(webResult.stream);
              if (mounted) {
                setActiveWebcam(null);
                setWebcamStream(null);
              }
              return;
            }
            if (mounted) adoptWebcam(webResult.stream);
            else stopMediaStream(webResult.stream);
          } catch (err) {
            console.warn('[Hardware] Could not acquire selected webcam:', err);
            if (mounted) {
              setActiveWebcam(null);
              setWebcamStream(null);
            }
          }
        }
      } else {
        // Senior specialist: single webcam (skip acquisition if user opted out at prejoin)
        if (!videoEnabledRef.current) {
          if (activeWebcamRef.current) {
            stopMediaStream(activeWebcamRef.current);
            activeWebcamRef.current = null;
          }
          setActiveWebcam(null);
          setWebcamStream(null);
          return;
        }
        try {
          if (activeWebcamRef.current) {
            stopMediaStream(activeWebcamRef.current);
            activeWebcamRef.current = null;
          }
          const targetDocId = selectedWebcamId || (videoDevicesRef.current[0]?.deviceId ?? undefined);
          const docConstraints: MediaStreamConstraints = targetDocId
            ? { video: { deviceId: { ideal: targetDocId }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24 } }, audio: false }
            : { video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24 } }, audio: false };
          const docCam = await navigator.mediaDevices.getUserMedia(docConstraints);
          if (mounted) adoptWebcam(docCam);
          else stopMediaStream(docCam);
        } catch (err) {
          console.warn('[Hardware] Specialist camera unavailable:', err);
          reportError('webcam', err);
          if (mounted) {
            setActiveWebcam(null);
            setWebcamStream(null);
          }
        }
      }
    }

    void initCameras();
    return () => {
      mounted = false;
    };
  }, [role, selectedIntraoralId, selectedWebcamId, isVideoEnabled, acquireCameraWithFallback, adoptIntraoral, adoptWebcam, reportError, setIntraoralStream, setWebcamStream]);

  /** HardwareFixCard retry: re-scan + re-acquire the last failed device (or the mic) and adopt the stream. */
  const retryDevice = useCallback(async () => {
    if (devices.lastError?.deviceKind === 'microphone') {
      devices.clearError();
      await acquireAudio();
      return;
    }
    const kind = devices.lastError?.deviceKind;
    const result: CameraStreamResult | null = await retry();
    if (!result) return;
    if (kind === 'intraoral') {
      stopMediaStream(activeIntraoralRef.current);
      adoptIntraoral(result.stream);
    } else {
      stopMediaStream(activeWebcamRef.current);
      adoptWebcam(result.stream);
    }
  }, [devices, acquireAudio, retry, adoptIntraoral, adoptWebcam]);

  /** Releases every camera/microphone (Windows UVC lock) - call when leaving the room. */
  const releaseAll = useCallback(() => {
    stopMediaStream(activeIntraoralRef.current);
    stopMediaStream(activeWebcamRef.current);
    stopMediaStream(activeAudioRef.current);
    activeIntraoralRef.current = null;
    activeWebcamRef.current = null;
    activeAudioRef.current = null;
  }, []);

  useEffect(() => releaseAll, [releaseAll]);

  return {
    activeIntraoralStream: activeIntraoral,
    activeWebcamStream: activeWebcam,
    retryDevice,
    releaseAll,
    activeAudioRef,
  };
}
