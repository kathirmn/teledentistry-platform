'use client';

/**
 * Headless bridge that runs the LiveKit (SFU) transport hook. It is loaded with next/dynamic only when
 * NEXT_PUBLIC_MEDIA_TRANSPORT === 'sfu', so livekit-client stays out of the initial room bundle.
 */
import { useEffect, useMemo } from 'react';
import { EMPTY_LIVEKIT } from './livekit-empty';
import { useLiveKitTransport, type UseLiveKitTransportOptions } from '@/hooks/useLiveKitTransport';

type Full = ReturnType<typeof useLiveKitTransport>;
export type LiveKitSlice = Pick<Full, 'isActive' | 'remoteIntraoral' | 'remoteWebcam' | 'remoteSenior' | 'remoteMobile' | 'remoteAudioStreams'>;

export default function LiveKitBridge({ onChange, ...opts }: UseLiveKitTransportOptions & { onChange: (s: LiveKitSlice) => void }) {
  const lk = useLiveKitTransport(opts);
  const { isActive, remoteIntraoral, remoteWebcam, remoteSenior, remoteMobile, remoteAudioStreams } = lk;
  const slice = useMemo<LiveKitSlice>(
    () => ({ isActive, remoteIntraoral, remoteWebcam, remoteSenior, remoteMobile, remoteAudioStreams }),
    [isActive, remoteIntraoral, remoteWebcam, remoteSenior, remoteMobile, remoteAudioStreams]
  );
  useEffect(() => {
    onChange(slice);
  }, [slice, onChange]);
  useEffect(() => () => onChange(EMPTY_LIVEKIT), [onChange]);
  return null;
}
