<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { Scene3DEngine } from '@cc-editor/engine-3d';
import { useStudioStore } from '../stores/studio';

const containerRef = ref<HTMLDivElement | null>(null);
const initError = ref<string | null>(null);
const store = useStudioStore();

onMounted(async () => {
  if (!containerRef.value) return;
  try {
    const engine = new Scene3DEngine(containerRef.value, {
      onSelectObject: (objectId) => store.handleSelectFrom3D(objectId),
      onTransformCommit: (objectId, before, after) =>
        store.handle3DTransformCommit(objectId, before, after),
      onShaderError: (_eid, err) => {
        store.shaderError = err;
      },
      onLog: (level, msg) => store.addLog(level, msg)
    });
    await store.mountEngine3D(engine);
  } catch (e) {
    initError.value = e instanceof Error ? e.message : String(e);
    store.addLog('error', initError.value);
  }
});

onBeforeUnmount(() => {
  store.unmountEngine3D();
});
</script>

<template>
  <div class="viewport-pane">
    <div class="viewport-header">
      <span class="viewport-badge">3D 视口 · Three.js WebGL 2</span>
      <button
        :class="{ active: store.transformMode === 'translate' }"
        :disabled="store.previewMode"
        @click="store.setTransformMode('translate')"
      >
        移动
      </button>
      <button
        :class="{ active: store.transformMode === 'rotate' }"
        :disabled="store.previewMode"
        @click="store.setTransformMode('rotate')"
      >
        旋转
      </button>
      <button
        :class="{ active: store.transformMode === 'scale' }"
        :disabled="store.previewMode"
        @click="store.setTransformMode('scale')"
      >
        缩放
      </button>
      <button @click="store.resetCamera()">重置视角</button>
    </div>
    <div v-if="initError" class="error-box" style="margin: 48px 12px 12px">
      {{ initError }}
    </div>
    <div ref="containerRef" class="viewport-canvas" data-testid="viewport-3d"></div>
  </div>
</template>
