// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useBandwidthMonitor, STATS_POLL_MS } from '@/hooks/useBandwidthMonitor';
import { applyObserverTierToSender, applyObserverAudioParams, getObserverEncodingProfile } from '@/lib/webrtc/sender-params';

function makeStatsReport({ rttMs = 20, lossPct = 0, availKbps = 4000, sentBytes = 500_000, qReason = 'none' }) {
  const packetsSent = 1000;
  const packetsLost = Math.round((packetsSent * lossPct) / Math.max(1, 100 - lossPct));
  return new Map<string, Record<string, unknown>>([
    [
      'pair-1',
      {
        id: 'pair-1',
        type: 'candidate-pair',
        state: 'succeeded',
        nominated: true,
        currentRoundTripTime: rttMs / 1000,
        availableOutgoingBitrate: availKbps * 1000,
      },
    ],
    [
      'out-video',
      {
        id: 'out-video',
        type: 'outbound-rtp',
        kind: 'video',
        mediaType: 'video',
        bytesSent: sentBytes,
        packetsSent,
        framesPerSecond: 15,
        qualityLimitationReason: qReason,
      },
    ],
    [
      'rem-in',
      {
        id: 'rem-in',
        type: 'remote-inbound-rtp',
        kind: 'video',
        roundTripTime: rttMs / 1000,
        packetsLost,
        fractionLost: lossPct / 100,
      },
    ],
  ]);
}

describe('WebRTC Observer Isolation & 5-Stage Protection', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('excludes isObserver: true peer connections from useBandwidthMonitor stage calculations', async () => {
    const clinicalPc = {
      iceConnectionState: 'connected',
      getStats: vi.fn(async () => makeStatsReport({ rttMs: 22, lossPct: 0, availKbps: 5000, sentBytes: 400_000, qReason: 'none' })),
    } as unknown as RTCPeerConnection;

    const observerPc = {
      iceConnectionState: 'connected',
      getStats: vi.fn(async () => makeStatsReport({ rttMs: 650, lossPct: 18, availKbps: 150, sentBytes: 50_000, qReason: 'bandwidth' })),
    } as unknown as RTCPeerConnection;

    const applySenderTier = vi.fn();
    let latest: ReturnType<typeof useBandwidthMonitor> | null = null;
    function Harness() {
      latest = useBandwidthMonitor({
        getPeerConnections: () => [
          { peerId: 'senior-1', role: 'senior-doctor', pc: clinicalPc },
          { peerId: 'obs-1', role: 'senior-doctor', pc: observerPc, isObserver: true },
        ],
        applySenderTier,
        hasIntraoral: true,
      });
      return null;
    }

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(React.createElement(Harness));
    });

    // Run 10 ticks (20s) — well past 10s warmup
    for (let i = 0; i < 10; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STATS_POLL_MS);
      });
    }

    expect(observerPc.getStats).not.toHaveBeenCalled();
    expect(clinicalPc.getStats).toHaveBeenCalled();
    expect(latest!.activeStage).toBe('optimal');
    expect(latest!.pausedFeeds.webcam).toBe(false);

    await act(async () => {
      root.unmount();
    });
  });

  it('caps observer senders at very-low priority and throttles them first under clinic congestion', async () => {
    expect(getObserverEncodingProfile('intraoral', 'optimal', 'intraoral')).toEqual({
      active: true,
      maxBitrate: 600_000,
      maxFramerate: 12,
      scaleResolutionDownBy: 1.5,
    });
    expect(getObserverEncodingProfile('webcam', 'optimal', 'intraoral')).toEqual({
      active: true,
      maxBitrate: 200_000,
      maxFramerate: 8,
      scaleResolutionDownBy: 2,
    });
    expect(getObserverEncodingProfile('intraoral', 'shed-1', 'intraoral')).toEqual({
      active: true,
      maxBitrate: 250_000,
      maxFramerate: 6,
      scaleResolutionDownBy: 2,
    });
    expect(getObserverEncodingProfile('webcam', 'shed-1', 'intraoral')).toEqual({ active: false });

    let capturedVideoParams: RTCRtpSendParameters | null = null;
    const setParameters = vi.fn(async (p: RTCRtpSendParameters) => {
      capturedVideoParams = p;
    });
    const fakeVideoSender = {
      track: { kind: 'video' },
      getParameters: () => ({ encodings: [{}] }),
      setParameters,
    } as unknown as RTCRtpSender;

    await applyObserverTierToSender(fakeVideoSender, 'intraoral', 'optimal', { coreFeed: 'intraoral' });
    expect(setParameters).toHaveBeenCalledTimes(1);
    const appliedEnc = capturedVideoParams!.encodings[0] as RTCRtpEncodingParameters & { priority?: string; networkPriority?: string };
    expect(appliedEnc.priority).toBe('very-low');
    expect(appliedEnc.networkPriority).toBe('very-low');
    expect(appliedEnc.maxBitrate).toBe(600_000);
    expect(appliedEnc.maxFramerate).toBe(12);

    let capturedAudioParams: RTCRtpSendParameters | null = null;
    const setAudioParams = vi.fn(async (p: RTCRtpSendParameters) => {
      capturedAudioParams = p;
    });
    const fakeAudioSender = {
      track: { kind: 'audio' },
      getParameters: () => ({ encodings: [{}] }),
      setParameters: setAudioParams,
    } as unknown as RTCRtpSender;

    await applyObserverAudioParams(fakeAudioSender);
    const audioEnc = capturedAudioParams!.encodings[0] as RTCRtpEncodingParameters & { priority?: string; networkPriority?: string };
    expect(audioEnc.priority).toBe('very-low');
    expect(audioEnc.networkPriority).toBe('very-low');
    expect(audioEnc.maxBitrate).toBe(24_000);
  });
});
