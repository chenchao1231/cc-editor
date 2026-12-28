<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue';
import { useStudioStore } from '../stores/studio';

const store = useStudioStore();
let timer: number | null = null;

onMounted(() => {
  store.pollRenderStats();
  timer = window.setInterval(() => store.pollRenderStats(), 600);
});

onBeforeUnmount(() => {
  if (timer !== null) clearInterval(timer);
});
</script>

<template>
  <div>
    <div class="panel-title">渲染性能基准与能力诊断</div>
    <table v-if="store.renderStats" class="kv-table">
      <tr>
        <td>WebGL 2</td>
        <td>{{ store.renderStats.capability.webgl2Supported ? '支持' : '不支持' }}</td>
      </tr>
      <tr>
        <td>GPU 渲染器</td>
        <td style="max-width: 185px; overflow: hidden; text-overflow: ellipsis">
          {{ store.renderStats.capability.renderer ?? '未知' }}
        </td>
      </tr>
      <tr>
        <td>首次空帧 / 场景就绪</td>
        <td>{{ store.renderStats.firstFrameMs ?? '—' }} / {{ store.renderStats.sceneReadyMs ?? '—' }} ms</td>
      </tr>
      <tr>
        <td>FPS</td>
        <td>{{ store.renderStats.fps }}</td>
      </tr>
      <tr>
        <td>帧耗时 (Avg / P95)</td>
        <td>{{ store.renderStats.avgFrameTimeMs }} / {{ store.renderStats.p95FrameTimeMs }} ms</td>
      </tr>
      <tr>
        <td>Draw Calls</td>
        <td>{{ store.renderStats.drawCalls }}</td>
      </tr>
      <tr>
        <td>Triangles</td>
        <td>{{ store.renderStats.triangles }}</td>
      </tr>
      <tr>
        <td>Geometries / Textures</td>
        <td>{{ store.renderStats.geometries }} / {{ store.renderStats.textures }}</td>
      </tr>
      <tr>
        <td>Shader Programs</td>
        <td>{{ store.renderStats.programs }}</td>
      </tr>
      <tr>
        <td>设备数 / 活跃波纹</td>
        <td>{{ store.renderStats.deviceCount }} / {{ store.renderStats.activeRippleCount }}</td>
      </tr>
      <tr>
        <td>本地 GLB / Draco</td>
        <td>{{ store.renderStats.glbStatus }} ({{ store.renderStats.glbLoadTimeMs ?? '—' }} ms)</td>
      </tr>
    </table>

    <hr style="border: none; border-top: 1px solid #243249; margin: 12px 0" />

    <div class="panel-title">后端服务与数据库</div>
    <table v-if="store.backendHealth" class="kv-table">
      <tr>
        <td>状态</td>
        <td><span class="pill ok">{{ store.backendHealth.status }}</span></td>
      </tr>
      <tr>
        <td>运行模式</td>
        <td>{{ store.backendHealth.mode }}</td>
      </tr>
      <tr>
        <td>数据库</td>
        <td>{{ store.backendHealth.databaseProduct }} {{ store.backendHealth.databaseVersion }}</td>
      </tr>
      <tr>
        <td>仅本机访问</td>
        <td>{{ store.backendHealth.offlineOnly ? '是' : '否' }}</td>
      </tr>
      <tr>
        <td>工程数量</td>
        <td>{{ store.backendHealth.projectCount }}</td>
      </tr>
    </table>
    <div v-else style="font-size: 11px; color: #fde68a">
      当前未连接 Java 后端（纯离线前端模式）。
    </div>
    <button style="margin-top: 8px; width: 100%" @click="store.probeBackend()">重新探测后端</button>
  </div>
</template>
