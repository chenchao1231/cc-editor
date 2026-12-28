<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import Viewport3D from './components/Viewport3D.vue';
import Viewport2D from './components/Viewport2D.vue';
import PropertyPanel from './components/PropertyPanel.vue';
import ScriptPanel from './components/ScriptPanel.vue';
import VideoLabPanel from './components/VideoLabPanel.vue';
import DiagnosticsPanel from './components/DiagnosticsPanel.vue';
import { getExportPackageUrl } from './api/backendClient';
import { useStudioStore } from './stores/studio';

const store = useStudioStore();
const activeTab = ref<'props' | 'scripts' | 'video' | 'bench'>('props');
const fileInputRef = ref<HTMLInputElement | null>(null);

const filteredDevices = computed(() => {
  const q = store.searchQuery.trim().toLowerCase();
  return store.deviceSummaries.filter((d) => {
    const matchFloor = store.activeFloorFilter === 'all' || d.floorId === store.activeFloorFilter;
    const matchQuery =
      !q ||
      d.businessId.toLowerCase().includes(q) ||
      d.name.toLowerCase().includes(q) ||
      d.floorCode.toLowerCase().includes(q);
    return matchFloor && matchQuery;
  });
});

function triggerImport() {
  fileInputRef.value?.click();
}

async function onFileSelected(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) {
    await store.importJsonOffline(file);
  }
  input.value = '';
}

function downloadZipPackage() {
  if (!store.backendOnline) {
    store.addLog('warn', '后端离线，请使用“导出 JSON”进行本地离线备份');
    return;
  }
  window.open(getExportPackageUrl(store.getProjectId()), '_blank');
}

onMounted(() => {
  void store.probeBackend(true);
});
</script>

<template>
  <div class="studio-shell">
    <!-- Top Toolbar -->
    <header class="toolbar">
      <span class="brand">CC 3D+2D Studio · P0</span>
      <span class="pill" :class="store.previewMode ? 'warn' : 'ok'">
        {{ store.previewMode ? '预览模式（隔离）' : '编辑模式' }}
      </span>
      <span class="toolbar-sep"></span>

      <button class="primary" :disabled="store.previewMode" @click="store.saveToServer()">
        保存 (rev {{ store.serverRevision }})
      </button>
      <button :disabled="store.previewMode || !store.backendOnline" @click="store.saveAsNewProjectOnServer()">
        另存副本
      </button>
      <button @click="store.reloadFromServer()">重开</button>
      <button @click="store.exportJsonOffline()">导出 JSON</button>
      <button @click="downloadZipPackage()">导出 .ccproject</button>
      <button @click="triggerImport()">导入 JSON</button>
      <input
        ref="fileInputRef"
        type="file"
        accept=".json"
        style="display: none"
        @change="onFileSelected"
      />

      <span class="toolbar-sep"></span>
      <button :disabled="store.history.undoCount === 0 || store.previewMode" @click="store.undo()">
        撤销 ({{ store.history.undoCount }})
      </button>
      <button :disabled="store.history.redoCount === 0 || store.previewMode" @click="store.redo()">
        重做 ({{ store.history.redoCount }})
      </button>

      <span class="toolbar-sep"></span>
      <button :class="store.previewMode ? 'active' : 'primary'" @click="store.togglePreviewMode()">
        {{ store.previewMode ? '退出预览' : '进入预览' }}
      </button>
      <button class="danger" @click="store.triggerAlarm('DEV-B', 'critical')">告警 DEV-B</button>
      <button @click="store.clearAllAlarms()">清除告警</button>
      <button @click="store.resetSampleProject()">重置样例</button>

      <span class="spacer"></span>
      <span class="pill" :class="store.backendOnline ? 'ok' : 'warn'">
        {{
          store.backendOnline
            ? `${store.backendHealth?.mode?.toUpperCase()} 在线`
            : '纯离线前端'
        }}
      </span>
    </header>

    <!-- Main 3-Column Body -->
    <div class="workspace-body">
      <!-- Left Sidebar: Floors + Device Tree -->
      <aside class="sidebar-left">
        <div class="panel-section">
          <div class="panel-title">逻辑楼层</div>
          <div class="floor-tabs">
            <button
              :class="{ active: store.activeFloorFilter === 'all' }"
              @click="store.setFloorFilter('all')"
            >
              全部
            </button>
            <button
              v-for="floor in store.floors"
              :key="floor.id"
              :class="{ active: store.activeFloorFilter === floor.id }"
              @click="store.setFloorFilter(floor.id)"
            >
              {{ floor.code }}
            </button>
          </div>
        </div>

        <div class="panel-section">
          <div class="panel-title">设备列表 ({{ filteredDevices.length }})</div>
          <input v-model="store.searchQuery" type="text" placeholder="搜索 DEV-A / B / C..." />
        </div>

        <div class="device-list">
          <div
            v-for="dev in filteredDevices"
            :key="dev.id"
            class="device-item"
            :class="{ selected: store.selectedObjectId === dev.id }"
            :data-testid="`device-item-${dev.businessId}`"
            @click="store.selectDevice(dev.id, 'ui', true)"
          >
            <span
              class="device-dot"
              :class="{ alarm: dev.alarmActive }"
              :style="{ background: dev.color }"
            ></span>
            <div class="device-meta">
              <div class="device-name">{{ dev.businessId }} · {{ dev.floorCode }}</div>
              <div class="device-sub">{{ dev.name }}</div>
            </div>
            <span v-if="dev.alarmActive" class="pill err">告警</span>
          </div>
        </div>
      </aside>

      <!-- Center Split Viewports -->
      <main class="viewports-grid">
        <Viewport3D />
        <Viewport2D />
      </main>

      <!-- Right Inspector -->
      <aside class="sidebar-right">
        <div class="inspector-tabs">
          <button :class="{ active: activeTab === 'props' }" @click="activeTab = 'props'">属性</button>
          <button :class="{ active: activeTab === 'scripts' }" @click="activeTab = 'scripts'">脚本</button>
          <button :class="{ active: activeTab === 'video' }" @click="activeTab = 'video'">视频</button>
          <button :class="{ active: activeTab === 'bench' }" @click="activeTab = 'bench'">基准</button>
        </div>
        <div class="inspector-body">
          <PropertyPanel v-show="activeTab === 'props'" />
          <ScriptPanel v-show="activeTab === 'scripts'" />
          <VideoLabPanel v-show="activeTab === 'video'" />
          <DiagnosticsPanel v-show="activeTab === 'bench'" />
        </div>
      </aside>
    </div>

    <!-- Bottom Console -->
    <footer class="console-panel">
      <div class="console-header">
        <strong>事件与诊断日志</strong>
        <span style="color: #64748b">
          未保存变更: {{ store.history.dirty ? '是' : '否' }} ·
          最近操作: {{ store.history.lastAction ?? '无' }}
        </span>
      </div>
      <div class="console-logs">
        <div v-for="entry in store.logs" :key="entry.id" class="log-line">
          <span class="log-time">{{ entry.time }}</span>
          <span class="log-lvl" :class="entry.level">[{{ entry.level }}]</span>
          <span>{{ entry.message }}</span>
        </div>
      </div>
    </footer>
  </div>
</template>
