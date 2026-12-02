import type { LiveKitSlice } from './LiveKitBridge';

/** Inert SFU state used while the LiveKit chunk is not loaded (type-only import keeps livekit-client out of the bundle). */
export const EMPTY_LIVEKIT: LiveKitSlice = {
  isActive: false,
  remoteIntraoral: null,
  remoteWebcam: null,
  remoteSenior: null,
  remoteMobile: null,
  remoteAudioStreams: new Map(),
};
