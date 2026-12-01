'use client';

/**
 * Optional SFU media transport (LiveKit). Drop-in alternative to the P2P media path of useWebRTC:
 * it returns the same remote feed shape. Signaling (chat, telestration, snapshots, room state) stays on Socket.IO.
 *
 * Enabled only when: `enabled` && NEXT_PUBLIC_MEDIA_TRANSPORT === 'sfu' && isLiveKitAvailable (from room-state).
 * Pass the SAME local streams you give useWebRTC; when this transport is active, pass `mediaTransport: 'sfu'`
 * handling on the page side (do not feed the streams into useWebRTC's PCs twice - see report).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ConnectionState,
  Room,
  RoomEvent,
  Track,
  VideoPreset,
  type LocalTrackPublication,
  type Participant as LKParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  type RemoteParticipant,
} from 'livekit-client';
import { getLiveKitToken } from '@/lib/api-client';
import { setContentHintForFeed } from '@/lib/webrtc/sender-params';
import type { ParticipantRole, RemoteFeed, VideoFeedType } from '@/lib/webrtc-types';

export const isSfuTransportSelected = (isLiveKitAvailable: boolean): boolean =>
  process.env.NEXT_PUBLIC_MEDIA_TRANSPORT === 'sfu' && isLiveKitAvailable;

export type SfuStatus = 'disabled' | 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'error';

export interface UseLiveKitTransportOptions {
  /** Master switch from the page (e.g. role resolved && room joined). */
  enabled: boolean;
  roomId: string;
  isLiveKitAvailable: boolean;
  selfRole: ParticipantRole | null;
  webcamStream: MediaStream | null;
  intraoralStream: MediaStream | null;
  audioStream: MediaStream | null;
  onFatalError?: (message: string) => void;
}

const TRACK_FEEDS: VideoFeedType[] = ['intraoral', 'webcam', 'senior-cam', 'mobile'];

const INTRAORAL_LAYERS = [
  new VideoPreset(1920, 1080, 2_500_000, 24),
  new VideoPreset(1280, 720, 900_000, 20),
  new VideoPreset(640, 360, 300_000, 12),
];
const WEBCAM_LAYERS = [new VideoPreset(1280, 720, 900_000, 24), new VideoPreset(640, 360, 300_000, 15), new VideoPreset(320, 180, 120_000, 10)];

function roleOf(p: LKParticipant): ParticipantRole | undefined {
  try {
    const meta = p.metadata ? (JSON.parse(p.metadata) as { role?: ParticipantRole }) : undefined;
    if (meta?.role) return meta.role;
  } catch {
    /* metadata is not JSON */
  }
  const attr = p.attributes?.role as ParticipantRole | undefined;
  return attr;
}

function feedFor(pub: RemoteTrackPublication, p: RemoteParticipant): VideoFeedType | null {
  const name = pub.trackName as VideoFeedType;
  if (TRACK_FEEDS.includes(name)) return name;
  const role = roleOf(p);
  if (role === 'mobile-cam') return 'mobile';
  if (role === 'senior-doctor') return 'senior-cam';
  if (role === 'junior-dentist') return 'webcam';
  return null;
}

export function useLiveKitTransport(opts: UseLiveKitTransportOptions) {
  const { enabled, roomId, isLiveKitAvailable, selfRole, webcamStream, intraoralStream, audioStream } = opts;
  const active = enabled && isSfuTransportSelected(isLiveKitAvailable);

  const [status, setStatus] = useState<SfuStatus>('disabled');
  const [error, setError] = useState<string | null>(null);
  const [remoteFeeds, setRemoteFeeds] = useState<Map<string, RemoteFeed>>(new Map());
  const [remoteAudioStreams, setRemoteAudioStreams] = useState<Map<string, MediaStream>>(new Map());
  const roomRef = useRef<Room | null>(null);
  const [roomReady, setRoomReady] = useState(false);
  const tracksRef = useRef<Map<string, RemoteTrack>>(new Map()); // feed key -> LK track (for attach())
  const optsRef = useRef(opts);
  optsRef.current = opts;

  // ---- connect / subscribe -------------------------------------------------
  useEffect(() => {
    if (!active) {
      setStatus('disabled');
      return;
    }
    let cancelled = false;
    const trackMap = tracksRef.current;
    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      stopLocalTrackOnUnpublish: false, // the page owns the MediaStreams
      publishDefaults: { dtx: true, red: true, videoCodec: 'h264', simulcast: true },
    });
    roomRef.current = room;
    setStatus('connecting');
    setError(null);

    const feedKey = (p: RemoteParticipant, feed: VideoFeedType) => `${p.identity}-${feed}`;

    const onSubscribed = (track: RemoteTrack, pub: RemoteTrackPublication, p: RemoteParticipant) => {
      if (track.kind === Track.Kind.Video) {
        const feed = feedFor(pub, p);
        if (!feed) return;
        const key = feedKey(p, feed);
        tracksRef.current.set(key, track);
        const stream = new MediaStream([track.mediaStreamTrack]);
        setRemoteFeeds((prev) => new Map(prev).set(key, { stream, feedType: feed, peerId: p.identity, participantId: p.identity }));
      } else if (track.kind === Track.Kind.Audio) {
        const stream = new MediaStream([track.mediaStreamTrack]);
        // attach() creates the playback element + handles autoplay/unlock; the stream is exposed for analysers
        const el = track.attach() as HTMLAudioElement;
        el.dataset.lkParticipant = p.identity;
        el.style.display = 'none';
        document.body.appendChild(el);
        setRemoteAudioStreams((prev) => new Map(prev).set(p.identity, stream));
      }
    };

    const onUnsubscribed = (track: RemoteTrack, pub: RemoteTrackPublication, p: RemoteParticipant) => {
      if (track.kind === Track.Kind.Video) {
        const feed = feedFor(pub, p);
        if (!feed) return;
        const key = feedKey(p, feed);
        tracksRef.current.delete(key);
        setRemoteFeeds((prev) => {
          if (!prev.has(key)) return prev;
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
      } else {
        track.detach().forEach((el) => el.remove());
        setRemoteAudioStreams((prev) => {
          if (!prev.has(p.identity)) return prev;
          const next = new Map(prev);
          next.delete(p.identity);
          return next;
        });
      }
    };

    const purgeParticipant = (p: RemoteParticipant) => {
      const prefix = `${p.identity}-`;
      Array.from(tracksRef.current.keys()).forEach((k) => k.startsWith(prefix) && tracksRef.current.delete(k));
      setRemoteFeeds((prev) => {
        const next = new Map(Array.from(prev).filter(([k]) => !k.startsWith(prefix)));
        return next.size === prev.size ? prev : next;
      });
      setRemoteAudioStreams((prev) => {
        if (!prev.has(p.identity)) return prev;
        const next = new Map(prev);
        next.delete(p.identity);
        return next;
      });
    };

    room
      .on(RoomEvent.TrackSubscribed, onSubscribed)
      .on(RoomEvent.TrackUnsubscribed, onUnsubscribed)
      .on(RoomEvent.ParticipantDisconnected, purgeParticipant)
      .on(RoomEvent.Reconnecting, () => setStatus('reconnecting'))
      .on(RoomEvent.Reconnected, () => setStatus('connected'))
      .on(RoomEvent.Disconnected, () => {
        setRoomReady(false);
        if (!cancelled) setStatus('disconnected');
      })
      .on(RoomEvent.ConnectionStateChanged, (s) => {
        if (s === ConnectionState.Connected) setStatus('connected');
      });

    (async () => {
      try {
        const { url, token } = await getLiveKitToken(roomId);
        if (cancelled) return;
        await room.connect(url, token, { autoSubscribe: true });
        if (cancelled) {
          void room.disconnect();
          return;
        }
        // Participants already in the room before we connected
        room.remoteParticipants.forEach((p) =>
          p.trackPublications.forEach((pub) => {
            if (pub.track && pub.isSubscribed) onSubscribed(pub.track as RemoteTrack, pub, p);
          })
        );
        setRoomReady(true);
        setStatus('connected');
      } catch (e) {
        if (cancelled) return;
        const msg = e instanceof Error ? e.message : 'SFU connection failed';
        setError(msg);
        setStatus('error');
        optsRef.current.onFatalError?.(msg);
      }
    })();

    return () => {
      cancelled = true;
      setRoomReady(false);
      roomRef.current = null;
      trackMap.clear();
      document.querySelectorAll('audio[data-lk-participant]').forEach((el) => el.remove());
      void room.disconnect();
      setRemoteFeeds(new Map());
      setRemoteAudioStreams(new Map());
    };
  }, [active, roomId]);

  // ---- publish local tracks (re-publishes when the page swaps a device) -----
  const publishedRef = useRef<Map<string, { track: MediaStreamTrack; pub: LocalTrackPublication }>>(new Map());

  useEffect(() => {
    const room = roomRef.current;
    if (!active || !roomReady || !room) return;
    let cancelled = false;
    const lp = room.localParticipant;

    const sync = async (
      name: string,
      track: MediaStreamTrack | undefined,
      publish: (t: MediaStreamTrack) => Promise<LocalTrackPublication>
    ) => {
      const current = publishedRef.current.get(name);
      if (current && current.track === track && current.track.readyState === 'live') return;
      if (current) {
        publishedRef.current.delete(name);
        try {
          await lp.unpublishTrack(current.track, false);
        } catch {
          /* already gone */
        }
      }
      if (!track || track.readyState !== 'live' || cancelled) return;
      try {
        const pub = await publish(track);
        publishedRef.current.set(name, { track, pub });
      } catch (e) {
        console.warn(`[SFU] publish ${name} failed:`, e);
      }
    };

    const isJunior = selfRole === 'junior-dentist';
    const webFeed: VideoFeedType = selfRole === 'senior-doctor' ? 'senior-cam' : 'webcam';

    void (async () => {
      if (isJunior) {
        const t = intraoralStream?.getVideoTracks()[0];
        setContentHintForFeed(t, 'intraoral');
        await sync('intraoral', t, (track) =>
          lp.publishTrack(track, {
            name: 'intraoral',
            source: Track.Source.Unknown,
            simulcast: true,
            videoSimulcastLayers: INTRAORAL_LAYERS.slice(1), // LiveKit derives the top layer from videoEncoding
            videoEncoding: INTRAORAL_LAYERS[0].encoding,
            videoCodec: 'h264',
            degradationPreference: 'maintain-resolution',
          })
        );
      }
      const w = webcamStream?.getVideoTracks()[0];
      setContentHintForFeed(w, webFeed);
      await sync(webFeed, w, (track) =>
        lp.publishTrack(track, {
          name: webFeed,
          source: Track.Source.Camera,
          simulcast: true,
          videoSimulcastLayers: WEBCAM_LAYERS.slice(1),
          videoEncoding: WEBCAM_LAYERS[0].encoding,
          videoCodec: 'h264',
          degradationPreference: 'maintain-framerate',
        })
      );
      await sync('mic', audioStream?.getAudioTracks()[0], (track) =>
        lp.publishTrack(track, { name: 'mic', source: Track.Source.Microphone, dtx: true, red: true })
      );
    })();

    return () => {
      cancelled = true;
    };
  }, [active, roomReady, selfRole, webcamStream, intraoralStream, audioStream]);

  useEffect(() => {
    if (!active) publishedRef.current.clear();
  }, [active]);

  /**
   * adaptiveStream sizes the simulcast layer from attached elements: call this from the video viewport
   * (instead of `video.srcObject = stream`) so the SFU sends the layer that matches the on-screen size.
   * Returns a detach function.
   */
  const attachVideoElement = useCallback((feed: VideoFeedType, peerId: string, el: HTMLVideoElement): (() => void) => {
    const track = tracksRef.current.get(`${peerId}-${feed}`);
    if (!track) return () => undefined;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, []);

  const feedOf = (t: VideoFeedType) => {
    for (const f of Array.from(remoteFeeds.values())) if (f.feedType === t) return f.stream;
    return null;
  };
  const remoteIntraoral = useMemo(() => feedOf('intraoral'), [remoteFeeds]); // eslint-disable-line react-hooks/exhaustive-deps
  const remoteWebcam = useMemo(() => feedOf('webcam'), [remoteFeeds]); // eslint-disable-line react-hooks/exhaustive-deps
  const remoteSenior = useMemo(() => feedOf('senior-cam'), [remoteFeeds]); // eslint-disable-line react-hooks/exhaustive-deps
  const remoteMobile = useMemo(() => feedOf('mobile'), [remoteFeeds]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    /** true when the page should use this transport instead of P2P media */
    isActive: active,
    status,
    error,
    remoteFeeds,
    remoteIntraoral,
    remoteWebcam,
    remoteSenior,
    remoteMobile,
    remoteAudioStreams,
    attachVideoElement,
    getRoom: () => roomRef.current,
  };
}
