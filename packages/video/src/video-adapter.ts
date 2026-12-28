import Hls from 'hls.js';
import mpegts from 'mpegts.js';

export type VideoProtocol = 'mp4' | 'hls' | 'http-flv' | 'webrtc-whep';

export type VideoPlayState =
  | 'idle'
  | 'loading'
  | 'playing'
  | 'failed'
  | 'no-sample'
  | 'external-takeover';

export interface VideoSourceSpec {
  protocol: VideoProtocol;
  url: string;
  businessId?: string;
}

export interface VideoStatusReport {
  protocol: VideoProtocol;
  state: VideoPlayState;
  url: string;
  supported: boolean;
  firstFrameMs: number | null;
  error: string | null;
  note?: string;
}

export interface VideoPlayerCallbacks {
  onStatus?: (status: VideoStatusReport) => void;
  /** If provided and returns true, built-in playback is skipped (external SDK takeover). */
  onExternalTakeover?: (spec: VideoSourceSpec) => boolean;
}

export class UnifiedVideoPlayer {
  private readonly videoEl: HTMLVideoElement;
  private readonly callbacks: VideoPlayerCallbacks;
  private hlsInstance: Hls | null = null;
  private flvPlayer: mpegts.Player | null = null;
  private peerConnection: RTCPeerConnection | null = null;
  private whepAbortController: AbortController | null = null;
  private activeSessionId = 0;
  private startTime = 0;
  private firstFrameReported = false;

  constructor(videoEl: HTMLVideoElement, callbacks: VideoPlayerCallbacks = {}) {
    this.videoEl = videoEl;
    this.callbacks = callbacks;
  }

  public static checkProtocolSupport(protocol: VideoProtocol): { supported: boolean; detail: string } {
    if (typeof window === 'undefined') {
      return { supported: false, detail: '无浏览器运行环境' };
    }
    switch (protocol) {
      case 'mp4':
        return { supported: true, detail: 'HTML5 Video 原生支持' };
      case 'hls': {
        const native = Boolean(document.createElement('video').canPlayType('application/vnd.apple.mpegurl'));
        const hlsJs = Hls.isSupported();
        return {
          supported: native || hlsJs,
          detail: hlsJs ? 'hls.js 可用 (MSE)' : native ? '浏览器原生 HLS' : '当前浏览器不支持 HLS'
        };
      }
      case 'http-flv': {
        const supported = mpegts.isSupported();
        return {
          supported,
          detail: supported ? 'mpegts.js 可用 (MSE)' : '当前浏览器不支持 MSE / HTTP-FLV'
        };
      }
      case 'webrtc-whep': {
        const supported = typeof RTCPeerConnection !== 'undefined';
        return {
          supported,
          detail: supported ? 'RTCPeerConnection + WHEP HTTP 信令可用' : '当前浏览器不支持 WebRTC'
        };
      }
    }
  }

  public async play(spec: VideoSourceSpec): Promise<void> {
    this.stop();
    const sessionId = this.activeSessionId;
    this.firstFrameReported = false;
    this.startTime = performance.now();

    const support = UnifiedVideoPlayer.checkProtocolSupport(spec.protocol);

    if (this.callbacks.onExternalTakeover?.(spec)) {
      this.emitIfCurrent(sessionId, {
        protocol: spec.protocol,
        state: 'external-takeover',
        url: spec.url,
        supported: support.supported,
        firstFrameMs: null,
        error: null,
        note: '已由外部业务系统接管播放，内置播放器未重复拉流'
      });
      return;
    }

    if (!spec.url.trim()) {
      this.emitIfCurrent(sessionId, {
        protocol: spec.protocol,
        state: 'no-sample',
        url: '',
        supported: support.supported,
        firstFrameMs: null,
        error: null,
        note: '未提供测试流地址或本地样片，状态标记为待测（不计为通过）'
      });
      return;
    }

    if (!support.supported) {
      this.emitIfCurrent(sessionId, {
        protocol: spec.protocol,
        state: 'failed',
        url: spec.url,
        supported: false,
        firstFrameMs: null,
        error: support.detail
      });
      return;
    }

    this.emitIfCurrent(sessionId, {
      protocol: spec.protocol,
      state: 'loading',
      url: spec.url,
      supported: true,
      firstFrameMs: null,
      error: null
    });

    const markPlaying = () => {
      if (this.firstFrameReported || sessionId !== this.activeSessionId) return;
      this.firstFrameReported = true;
      this.emitIfCurrent(sessionId, {
        protocol: spec.protocol,
        state: 'playing',
        url: spec.url,
        supported: true,
        firstFrameMs: Number((performance.now() - this.startTime).toFixed(1)),
        error: null
      });
    };

    const onVideoError = () => {
      if (sessionId !== this.activeSessionId) return;
      this.emitIfCurrent(sessionId, {
        protocol: spec.protocol,
        state: 'failed',
        url: spec.url,
        supported: true,
        firstFrameMs: null,
        error: this.videoEl.error?.message || `视频元素错误 (code=${this.videoEl.error?.code ?? 'unknown'})`
      });
    };

    this.videoEl.onloadeddata = markPlaying;
    this.videoEl.onplaying = markPlaying;
    this.videoEl.onerror = onVideoError;

    try {
      if (spec.protocol === 'mp4') {
        this.videoEl.src = spec.url;
        await this.videoEl.play();
      } else if (spec.protocol === 'hls') {
        if (Hls.isSupported()) {
          const hls = new Hls({ enableWorker: false, lowLatencyMode: true });
          this.hlsInstance = hls;
          hls.on(Hls.Events.ERROR, (_evt, data) => {
            if (data.fatal) {
              this.emitIfCurrent(sessionId, {
                protocol: 'hls',
                state: 'failed',
                url: spec.url,
                supported: true,
                firstFrameMs: null,
                error: `HLS 致命错误: ${data.type} / ${data.details}`
              });
            }
          });
          hls.loadSource(spec.url);
          hls.attachMedia(this.videoEl);
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (sessionId !== this.activeSessionId) return;
            void this.videoEl.play().catch(() => {});
          });
        } else {
          this.videoEl.src = spec.url;
          await this.videoEl.play();
        }
      } else if (spec.protocol === 'http-flv') {
        const player = mpegts.createPlayer({
          type: 'flv',
          isLive: true,
          url: spec.url
        });
        this.flvPlayer = player;
        player.on(mpegts.Events.ERROR, (errType, errDetail) => {
          this.emitIfCurrent(sessionId, {
            protocol: 'http-flv',
            state: 'failed',
            url: spec.url,
            supported: true,
            firstFrameMs: null,
            error: `HTTP-FLV 错误: ${String(errType)} / ${String(errDetail)}`
          });
        });
        player.attachMediaElement(this.videoEl);
        player.load();
        await this.videoEl.play();
      } else if (spec.protocol === 'webrtc-whep') {
        await this.playWhep(spec.url, sessionId);
      }
    } catch (e) {
      // Stale or aborted async rejections after stop() must NOT overwrite idle/new state!
      if (sessionId !== this.activeSessionId) return;
      this.emitIfCurrent(sessionId, {
        protocol: spec.protocol,
        state: 'failed',
        url: spec.url,
        supported: true,
        firstFrameMs: null,
        error: e instanceof Error ? e.message : String(e)
      });
    }
  }

  private async playWhep(whepUrl: string, sessionId: number): Promise<void> {
    const pc = new RTCPeerConnection({ iceServers: [] });
    const abortCtrl = new AbortController();
    this.peerConnection = pc;
    this.whepAbortController = abortCtrl;

    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.addTransceiver('audio', { direction: 'recvonly' });

    pc.ontrack = (event) => {
      if (sessionId !== this.activeSessionId) return;
      if (event.streams[0]) {
        this.videoEl.srcObject = event.streams[0];
        void this.videoEl.play().catch(() => {});
      }
    };

    pc.onconnectionstatechange = () => {
      if (sessionId !== this.activeSessionId) return;
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        this.emitIfCurrent(sessionId, {
          protocol: 'webrtc-whep',
          state: 'failed',
          url: whepUrl,
          supported: true,
          firstFrameMs: null,
          error: `WebRTC 连接状态: ${pc.connectionState}`
        });
      }
    };

    const offer = await pc.createOffer();
    if (sessionId !== this.activeSessionId) return;
    await pc.setLocalDescription(offer);
    if (sessionId !== this.activeSessionId) return;

    const res = await fetch(whepUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/sdp' },
      body: offer.sdp ?? '',
      signal: abortCtrl.signal
    });
    if (sessionId !== this.activeSessionId) return;

    if (!res.ok) {
      throw new Error(`WHEP 信令失败: HTTP ${res.status} ${res.statusText}`);
    }
    const answerSdp = await res.text();
    if (sessionId !== this.activeSessionId) return;
    await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
  }

  public stop(): void {
    // Advance sessionId FIRST so any in-flight promises/callbacks immediately become stale
    this.activeSessionId += 1;

    if (this.whepAbortController) {
      this.whepAbortController.abort();
      this.whepAbortController = null;
    }

    this.videoEl.onloadeddata = null;
    this.videoEl.onplaying = null;
    this.videoEl.onerror = null;

    if (this.hlsInstance) {
      this.hlsInstance.destroy();
      this.hlsInstance = null;
    }
    if (this.flvPlayer) {
      try {
        this.flvPlayer.pause();
        this.flvPlayer.unload();
        this.flvPlayer.detachMediaElement();
        this.flvPlayer.destroy();
      } catch {
        // Ignore teardown errors on broken streams
      }
      this.flvPlayer = null;
    }
    if (this.peerConnection) {
      this.peerConnection.ontrack = null;
      this.peerConnection.onconnectionstatechange = null;
      this.peerConnection.close();
      this.peerConnection = null;
    }
    this.videoEl.pause();
    this.videoEl.removeAttribute('src');
    this.videoEl.srcObject = null;
    this.videoEl.load();
  }

  public hasActiveResources(): boolean {
    return Boolean(this.hlsInstance || this.flvPlayer || this.peerConnection || this.whepAbortController);
  }

  public dispose(): void {
    this.stop();
  }

  private emitIfCurrent(sessionId: number, status: VideoStatusReport): void {
    if (sessionId !== this.activeSessionId) return;
    this.callbacks.onStatus?.(status);
  }
}
