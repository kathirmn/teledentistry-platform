/**
 * Web Audio mixer: local mic (through a mute-able gain) + every remote audio
 * stream -> MediaStreamDestination. Deliberately NOT connected to ctx.destination,
 * so the mix never plays out loud (no feedback).
 */
export class AudioMixer {
  readonly ctx: AudioContext;
  private dest: MediaStreamAudioDestinationNode;
  private localGain: GainNode;
  private localSource: MediaStreamAudioSourceNode | null = null;
  private localTrackId: string | null = null;
  private remote = new Map<string, MediaStreamAudioSourceNode>(); // key: track id
  private muted = false;
  private closed = false;

  constructor() {
    const Ctor: typeof AudioContext =
      window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new Ctor();
    this.dest = this.ctx.createMediaStreamDestination();
    this.localGain = this.ctx.createGain();
    this.localGain.connect(this.dest);
  }

  get stream(): MediaStream { return this.dest.stream; }

  /** Must be called from (or after) a user gesture. */
  async resume(): Promise<void> {
    if (this.ctx.state !== 'running') {
      try { await this.ctx.resume(); } catch { /* retried on next gesture */ }
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.localGain.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.01);
  }

  setLocal(stream: MediaStream | null): void {
    if (this.closed) return;
    const track = stream?.getAudioTracks().find((t) => t.readyState === 'live') ?? null;
    if ((track?.id ?? null) === this.localTrackId) return;
    try { this.localSource?.disconnect(); } catch { /* ignore */ }
    this.localSource = null;
    this.localTrackId = null;
    if (track) {
      this.localSource = this.ctx.createMediaStreamSource(new MediaStream([track]));
      this.localSource.connect(this.localGain);
      this.localTrackId = track.id;
    }
    this.setMuted(this.muted);
  }

  /** Reconcile the set of connected remote audio tracks. Cheap; call whenever streams/tracks change. */
  setRemotes(streams: MediaStream[]): void {
    if (this.closed) return;
    const wanted = new Map<string, MediaStreamTrack>();
    for (const s of streams) {
      for (const t of s.getAudioTracks()) if (t.readyState === 'live') wanted.set(t.id, t);
    }
    for (const [id, node] of this.remote) {
      if (!wanted.has(id)) {
        try { node.disconnect(); } catch { /* ignore */ }
        this.remote.delete(id);
      }
    }
    for (const [id, track] of wanted) {
      if (this.remote.has(id)) continue;
      try {
        const node = this.ctx.createMediaStreamSource(new MediaStream([track]));
        node.connect(this.dest);
        this.remote.set(id, node);
      } catch (e) {
        console.warn('[recorder] could not connect remote audio track', e);
      }
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try { this.localSource?.disconnect(); } catch { /* ignore */ }
    for (const n of this.remote.values()) { try { n.disconnect(); } catch { /* ignore */ } }
    this.remote.clear();
    this.dest.stream.getTracks().forEach((t) => t.stop());
    try { await this.ctx.close(); } catch { /* ignore */ }
  }
}
