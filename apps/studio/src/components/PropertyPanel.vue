<script setup lang="ts">
import { ref, watch } from 'vue';
import { useStudioStore } from '../stores/studio';

const store = useStudioStore();
const fragDraft = ref('');

watch(
  [() => store.projectId, () => store.primaryEffectSnapshot?.fragmentShader],
  ([_pid, shader]) => {
    if (typeof shader === 'string') {
      fragDraft.value = shader;
    }
  },
  { immediate: true }
);

function onNameChange(e: Event) {
  const val = (e.target as HTMLInputElement).value;
  store.updateSelectedMeta({ name: val });
}

function onFloorChange(e: Event) {
  const val = (e.target as HTMLSelectElement).value;
  store.updateSelectedMeta({ floorId: val });
}

function onPosChange(axis: 'x' | 'y' | 'z', e: Event) {
  const num = Number((e.target as HTMLInputElement).value);
  store.updateSelectedPosition(axis, num);
}

function onColorChange(e: Event) {
  store.updateSelectedColor((e.target as HTMLInputElement).value);
}

function onParamInput(effectId: string, key: string, raw: string | number | boolean, type: string) {
  const value = type === 'number' ? Number(raw) : raw;
  store.updateEffectParam(effectId, key, value);
}

function compileShader() {
  if (!store.primaryEffectSnapshot) return;
  store.applyShaderSource(store.primaryEffectSnapshot.id, fragDraft.value);
}

function injectBrokenGlsl() {
  fragDraft.value = `precision mediump float;\nvoid main() {\n  gl_FragColor = vec4(undefinedSymbol, 0.0, 0.0, 1.0);\n}`;
  compileShader();
}

function restoreGoodGlsl() {
  if (!store.primaryEffectSnapshot) return;
  fragDraft.value = store.primaryEffectSnapshot.fragmentShader;
  compileShader();
}
</script>

<template>
  <div>
    <div class="panel-title">选中设备属性</div>
    <template v-if="store.selectedObjectSnapshot">
      <div class="field-row">
        <span class="field-label">业务编号</span>
        <span><code>{{ store.selectedObjectSnapshot.businessId }}</code></span>
      </div>
      <div class="field-row">
        <span class="field-label">内部 ID</span>
        <span style="color: #94a3b8; font-size: 11px">{{ store.selectedObjectSnapshot.id }}</span>
      </div>
      <div class="field-row">
        <span class="field-label">显示名称</span>
        <input
          type="text"
          :value="store.selectedObjectSnapshot.name"
          :disabled="store.previewMode"
          @change="onNameChange"
        />
      </div>
      <div class="field-row">
        <span class="field-label">所属楼层</span>
        <select
          :value="store.selectedObjectSnapshot.floorId"
          :disabled="store.previewMode"
          @change="onFloorChange"
        >
          <option v-for="f in store.floors" :key="f.id" :value="f.id">{{ f.name }}</option>
        </select>
      </div>
      <div class="field-row">
        <span class="field-label">位置 (m)</span>
        <div class="vec3-row">
          <input
            type="number"
            step="0.2"
            :value="store.selectedObjectSnapshot.transform.position.x"
            :disabled="store.previewMode"
            @change="(e) => onPosChange('x', e)"
          />
          <input
            type="number"
            step="0.2"
            :value="store.selectedObjectSnapshot.transform.position.y"
            :disabled="store.previewMode"
            @change="(e) => onPosChange('y', e)"
          />
          <input
            type="number"
            step="0.2"
            :value="store.selectedObjectSnapshot.transform.position.z"
            :disabled="store.previewMode"
            @change="(e) => onPosChange('z', e)"
          />
        </div>
      </div>
      <div class="field-row">
        <span class="field-label">设计颜色</span>
        <input
          type="color"
          :value="store.selectedObjectSnapshot.material.color"
          :disabled="store.previewMode"
          @change="onColorChange"
        />
      </div>
      <div class="btn-row" style="margin-top: 8px">
        <button
          class="danger"
          @click="store.triggerAlarm(store.selectedObjectSnapshot.businessId, 'critical')"
        >
          触发严重告警
        </button>
        <button @click="store.clearAlarm(store.selectedObjectSnapshot.businessId)">
          解除告警
        </button>
      </div>
    </template>
    <div v-else style="color: #64748b; font-size: 12px; margin-bottom: 12px">
      点击左侧列表、3D 模型或 2D 图标以查看与编辑设备属性。
    </div>

    <hr style="border: none; border-top: 1px solid #243249; margin: 14px 0" />

    <div class="panel-title">
      自定义 GLSL 特效参数
      <span v-if="store.previewMode" class="pill warn" style="margin-left: 6px">临时覆盖</span>
    </div>
    <template v-if="store.primaryEffectSnapshot">
      <div
        v-for="param in store.primaryEffectSnapshot.params"
        :key="param.key"
        class="field-row"
      >
        <span class="field-label">{{ param.label }}</span>
        <div v-if="param.type === 'color'">
          <input
            type="color"
            :value="String(param.value)"
            @input="(e) => onParamInput(store.primaryEffectSnapshot!.id, param.key, (e.target as HTMLInputElement).value, 'color')"
          />
        </div>
        <div v-else-if="param.type === 'number'" style="display: flex; align-items: center; gap: 6px">
          <input
            type="range"
            :min="param.min ?? 0"
            :max="param.max ?? 1"
            :step="param.step ?? 0.1"
            :value="Number(param.value)"
            style="flex: 1"
            @input="(e) => onParamInput(store.primaryEffectSnapshot!.id, param.key, (e.target as HTMLInputElement).value, 'number')"
          />
          <span style="width: 34px; text-align: right; font-family: Consolas">{{ param.value }}</span>
        </div>
      </div>

      <div class="panel-title" style="margin-top: 10px">
        Fragment Shader (GLSL)
        <span v-if="store.previewMode" class="pill warn" style="margin-left: 6px">仅临时预览</span>
      </div>
      <textarea v-model="fragDraft" rows="8" class="code-editor"></textarea>
      <div class="btn-row" style="margin-top: 6px">
        <button class="primary" @click="compileShader">
          {{ store.previewMode ? '临时编译预览' : '编译并应用' }}
        </button>
        <button @click="injectBrokenGlsl">测试编译报错</button>
        <button @click="restoreGoodGlsl">恢复默认</button>
      </div>
      <div v-if="store.shaderError" class="error-box">{{ store.shaderError }}</div>
    </template>
  </div>
</template>
