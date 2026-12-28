<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { Canvas2DEngine } from '@cc-editor/engine-2d';
import { useStudioStore } from '../stores/studio';

const containerRef = ref<HTMLDivElement | null>(null);
const store = useStudioStore();

onMounted(() => {
  if (!containerRef.value) return;
  const engine = new Canvas2DEngine(containerRef.value, {
    onSelectNode: (nodeId) => store.handleSelectFrom2D(nodeId),
    onMoveNodeCommit: (nodeId, before, after) => store.handle2DMoveCommit(nodeId, before, after)
  });
  store.mountEngine2D(engine);
});

onBeforeUnmount(() => {
  store.unmountEngine2D();
});
</script>

<template>
  <div class="viewport-pane">
    <div class="viewport-header">
      <span class="viewport-badge">2D 平面图 · Konva.js</span>
      <button
        :class="{ active: store.syncPositionEnabled }"
        @click="store.togglePositionSync()"
        title="开启后拖动 2D 图标或 3D 模型会同步另一侧坐标"
      >
        位置同步: {{ store.syncPositionEnabled ? '开' : '关' }}
      </button>
    </div>
    <div ref="containerRef" class="viewport-canvas" data-testid="viewport-2d"></div>
  </div>
</template>
