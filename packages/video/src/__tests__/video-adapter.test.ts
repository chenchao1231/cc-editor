import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.self === 'undefined') g.self = globalThis;
});

import { UnifiedVideoPlayer, type VideoStatusReport } from '../video-adapter';

describe('UnifiedVideoPlayer', () => {
  it('ignores stale async WHEP rejection after stop() (regression: review async video)', async () => {
    const origWindow = globalThis.window;
    const origPc = globalThis.RTCPeerConnection;
    const origFetch = globalThis.fetch;

    let rejectFetch!: (e: Error) => void;
    const statuses: VideoStatusReport[] = [];

    (globalThis as Record<string, unknown>).window = {};
    (globalThis as Record<string, unknown>).RTCPeerConnection = class {
      connectionState = 'new';
      ontrack: unknown = null;
      onconnectionstatechange: unknown = null;
      addTransceiver() {}
      async createOffer() {
        return { sdp: 'v=0' };
      }
      async setLocalDescription() {}
      async setRemoteDescription() {}
      close() {}
    };
    (globalThis as Record<string, unknown>).fetch = () =>
      new Promise((_res, rej) => {
        rejectFetch = rej;
      });

    const fakeVideo = {
      src: '',
      srcObject: null,
      onloadeddata: null,
      onplaying: null,
      onerror: null,
      pause() {},
      removeAttribute() {},
      load() {},
      async play() {}
    } as unknown as HTMLVideoElement;

    try {
      let resolveFetchStarted!: () => void;
      const fetchStarted = new Promise<void>((r) => {
        resolveFetchStarted = r;
      });
      (globalThis as Record<string, unknown>).fetch = () =>
        new Promise((_res, rej) => {
          rejectFetch = rej;
          resolveFetchStarted();
        });

      const player = new UnifiedVideoPlayer(fakeVideo, {
        onStatus: (s) => statuses.push(s)
      });
      const playPromise = player.play({ protocol: 'webrtc-whep', url: 'http://127.0.0.1:9999/whep' });
      await fetchStarted;
      player.stop();
      rejectFetch(new Error('late network error'));
      await playPromise;

      expect(statuses.some((s) => s.state === 'failed')).toBe(false);
    } finally {
      (globalThis as Record<string, unknown>).window = origWindow;
      (globalThis as Record<string, unknown>).RTCPeerConnection = origPc;
      (globalThis as Record<string, unknown>).fetch = origFetch;
    }
  });
});
