<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import {
  UnifiedVideoPlayer,
  type VideoProtocol,
  type VideoStatusReport
} from '@cc-editor/video';
import { useStudioStore } from '../stores/studio';

const store = useStudioStore();
const videoRef = ref<HTMLVideoElement | null>(null);
const protocol = ref<VideoProtocol>('mp4');
const url = ref('');
const externalTakeover = ref(false);
const status = ref<VideoStatusReport | null>(null);
const supportMatrix = ref<{ protocol: VideoProtocol; supported: boolean; detail: string }[]>([]);
let player: UnifiedVideoPlayer | null = null;

onMounted(() => {
  const protocols: VideoProtocol[] = ['mp4', 'hls', 'http-flv', 'webrtc-whep'];
  supportMatrix.value = protocols.map((p) => ({
    protocol: p,
    ...UnifiedVideoPlayer.checkProtocolSupport(p)
  }));
  if (videoRef.value) {
    player = new UnifiedVideoPlayer(videoRef.value, {
      onStatus: (rep) => {
        status.value = rep;
        store.addLog(
          rep.state === 'failed' ? 'error' : 'info',
          `[Video:${rep.protocol}] state=${rep.state}${rep.firstFrameMs ? ` 首帧=${rep.firstFrameMs}ms` : ''}${rep.error ? ` err=${rep.error}` : ''}${rep.note ? ` (${rep.note})` : ''}`
        );
      },
      onExternalTakeover: (spec) => {
        if (externalTakeover.value) {
          store.addLog('info', `[Video] 外部 SDK 已接管 ${spec.protocol} 播放`);
          return true;
        }
        return false;
      }
    });
  }
});

onBeforeUnmount(() => {
  player?.dispose();
  player = null;
});

async function testPlay() {
  if (!player) return;
  await player.play({ protocol: protocol.value, url: url.value, businessId: 'DEV-B' });
}

function stopPlay() {
  player?.stop();
  status.value = {
    protocol: protocol.value,
    state: 'idle',
    url: url.value,
    supported: true,
    firstFrameMs: null,
    error: null,
    note: '已停止并释放播放器连接'
  };
}
</script>

<template>
  <div>
    <div class="panel-title">四种视频协议最小播放验证</div>
    <table class="kv-table" style="margin-bottom: 10px">
      <tr v-for="item in supportMatrix" :key="item.protocol">
        <td>{{ item.protocol }}</td>
        <td>
          <span :class="item.supported ? 'pill ok' : 'pill err'">
            {{ item.supported ? '能力可用' : '不支持' }}
          </span>
        </td>
      </tr>
    </table>

    <div class="field-row">
      <span class="field-label">协议</span>
      <select v-model="protocol">
        <option value="mp4">MP4 (HTML5 Video)</option>
        <option value="hls">HLS (hls.js)</option>
        <option value="http-flv">HTTP-FLV (mpegts.js)</option>
        <option value="webrtc-whep">WebRTC (WHEP)</option>
      </select>
    </div>
    <div class="field-row">
      <span class="field-label">流地址</span>
      <input
        v-model="url"
        type="text"
        placeholder="留空则标记为待测 (no-sample)"
      />
    </div>
    <label style="display: flex; align-items: center; gap: 6px; margin-bottom: 8px; font-size: 11px; color: #94a3b8">
      <input v-model="externalTakeover" type="checkbox" />
      模拟外部 SDK 接管（跳过内置播放器防止重复拉流）
    </label>

    <div class="btn-row" style="margin-bottom: 8px">
      <button class="primary" @click="testPlay">测试播放</button>
      <button @click="stopPlay">停止并释放资源</button>
    </div>

    <video
      ref="videoRef"
      controls
      muted
      playsinline
      style="width: 100%; height: 150px; background: #000; border-radius: 4px; border: 1px solid #243249"
    ></video>

    <div v-if="status" style="margin-top: 8px; font-size: 11px; color: #cbd5e1">
      <div>状态: <strong>{{ status.state }}</strong> · 首帧: {{ status.firstFrameMs ?? '—' }} ms</div>
      <div v-if="status.note" style="color: #94a3b8">{{ status.note }}</div>
      <div v-if="status.error" class="error-box">{{ status.error }}</div>
    </div>
  </div>
</template>
