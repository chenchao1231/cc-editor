<script setup lang="ts">
import { useStudioStore } from '../stores/studio';

const store = useStudioStore();

function onEditorScriptInput(e: Event) {
  store.updateScriptSource('editor', (e.target as HTMLTextAreaElement).value);
}

function onRuntimeScriptInput(e: Event) {
  store.updateScriptSource('runtime', (e.target as HTMLTextAreaElement).value);
}
</script>

<template>
  <div>
    <div class="panel-title">编辑器脚本（源码实时同步 · 可未执行即保存）</div>
    <p style="font-size: 11px; color: #94a3b8; margin: 0 0 6px">
      源码修改会立即写入工程并标记未保存。执行时通过只读快照与命令化 Edit API 批量提交，支持一次撤销。
    </p>
    <textarea
      :value="store.editorScriptCode"
      rows="9"
      class="code-editor"
      :disabled="store.previewMode"
      @input="onEditorScriptInput"
    ></textarea>
    <div class="btn-row" style="margin: 6px 0 12px">
      <button class="primary" :disabled="store.previewMode" @click="store.executeEditorScript()">
        执行编辑器脚本
      </button>
      <button :disabled="store.history.undoCount === 0 || store.previewMode" @click="store.undo()">
        撤销 ({{ store.history.undoCount }})
      </button>
    </div>

    <hr style="border: none; border-top: 1px solid #243249; margin: 12px 0" />

    <div class="panel-title">运行时脚本（源码独立保存 · 仅预览/发布态运行）</div>
    <p style="font-size: 11px; color: #94a3b8; margin: 0 0 6px">
      支持 <code>onInit</code> / <code>onLoaded</code> / <code>onClick</code> / <code>onAlarm</code> /
      <code>onFloorChanged</code> / <code>onUpdate</code> / <code>onDestroy</code>。退出预览后自动清理临时状态。
    </p>
    <textarea
      :value="store.runtimeScriptCode"
      rows="11"
      class="code-editor"
      :disabled="store.previewMode"
      @input="onRuntimeScriptInput"
    ></textarea>
    <div class="btn-row" style="margin-top: 6px">
      <button class="primary" @click="store.previewMode ? store.startRuntimeScript() : store.togglePreviewMode()">
        {{ store.previewMode ? '重载运行时脚本' : '进入预览并运行' }}
      </button>
      <button v-if="store.previewMode" @click="store.exitPreviewMode()">退出预览并恢复</button>
    </div>
  </div>
</template>
