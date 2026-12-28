import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';
import { createId, deepClone, type Transform2D, type Transform3D } from '@cc-editor/core';
import {
  canvas2DToWorldXZ,
  createP0SampleProject,
  deserializeProjectDetailed,
  serializeProject,
  worldXZToCanvas2D,
  type FloorDefinition,
  type ProjectDocument,
  type SceneObject3D,
  type ShaderEffectSpec,
  type ShaderParamDescriptor
} from '@cc-editor/project-model';
import {
  BatchCommand,
  CommandStack,
  Transform2DCommand,
  Transform3DCommand,
  UpdateMaterialCommand,
  UpdateObjectMetaCommand,
  UpdateScriptSourceCommand,
  UpdateShaderParamCommand,
  UpdateShaderSourceCommand,
  UpdateSyncPositionCommand,
  type Command,
  type HistorySummary
} from '@cc-editor/editor-core';
import type { RenderStats3D, Scene3DEngine } from '@cc-editor/engine-3d';
import type { Canvas2DEngine } from '@cc-editor/engine-2d';
import {
  LinkageDispatcher,
  RuntimeScriptRunner,
  RuntimeStateStore,
  runEditorScript,
  type AlarmLevel
} from '@cc-editor/runtime';
import {
  createProjectOnServer,
  fetchBackendHealth,
  listProjectsFromServer,
  loadProjectFromServer,
  saveProjectToServer,
  type BackendHealth
} from '../api/backendClient';

export interface LogEntry {
  id: number;
  time: string;
  level: 'info' | 'warn' | 'error' | 'linkage' | 'script';
  message: string;
}

export interface DeviceSummary {
  id: string;
  businessId: string;
  name: string;
  type: SceneObject3D['type'];
  floorId: string;
  floorCode: string;
  color: string;
  alarmActive: boolean;
  alarmLevel?: AlarmLevel;
}

export type ProjectOrigin = 'server-loaded' | 'sample-unsaved' | 'local-imported';

const LAST_PROJECT_STORAGE_KEY = 'cc-editor:last-project-id';

function readLastProjectId(): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(LAST_PROJECT_STORAGE_KEY) : null;
  } catch {
    return null;
  }
}

function writeLastProjectId(id: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LAST_PROJECT_STORAGE_KEY, id);
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

// Non-reactive engine handles: explicitly kept outside Vue reactive proxies
let engine3D: Scene3DEngine | null = null;
let engine2D: Canvas2DEngine | null = null;
let projectDoc: ProjectDocument = createP0SampleProject();
let previewBackupDoc: ProjectDocument | null = null;
let activeSessionId = 1;
const commandStack = new CommandStack();
const runtimeState = new RuntimeStateStore();
const linkage = new LinkageDispatcher();
let scriptRunner: RuntimeScriptRunner | null = null;
let logSeq = 0;

export const useStudioStore = defineStore('studio', () => {
  const projectId = ref(projectDoc.id);
  const projectName = ref(projectDoc.name);
  const projectOrigin = ref<ProjectOrigin>('sample-unsaved');
  const serverRevision = ref(projectDoc.manifest.revision);
  const activeFloorFilter = ref<string>('all');
  const activeFloor2D = ref<string>('floor-f1');
  const selectedObjectId = ref<string | null>(null);
  const searchQuery = ref('');
  const transformMode = ref<'translate' | 'rotate' | 'scale'>('translate');
  const syncPositionEnabled = ref(projectDoc.settings.syncPositionEnabled);
  const previewMode = ref(false);
  const shaderError = ref<string | null>(null);
  const backendHealth = ref<BackendHealth | null>(null);
  const backendOnline = ref(false);
  const renderStats = shallowRef<RenderStats3D | null>(null);

  const history = ref<HistorySummary>(commandStack.getSummary());
  const floors = ref<FloorDefinition[]>(deepClone(projectDoc.floors));
  const deviceSummaries = ref<DeviceSummary[]>([]);
  const selectedObjectSnapshot = shallowRef<SceneObject3D | null>(null);
  const primaryEffectSnapshot = shallowRef<ShaderEffectSpec | null>(null);
  const editorScriptCode = ref(projectDoc.scripts.find((s) => s.kind === 'editor')?.code ?? '');
  const runtimeScriptCode = ref(projectDoc.scripts.find((s) => s.kind === 'runtime')?.code ?? '');
  const logs = ref<LogEntry[]>([]);

  function addLog(level: LogEntry['level'], message: string): void {
    const now = new Date();
    const time = now.toTimeString().slice(0, 8);
    logSeq += 1;
    logs.value.push({ id: logSeq, time, level, message });
    if (logs.value.length > 250) logs.value.shift();
  }

  function refreshSnapshots(): void {
    projectId.value = projectDoc.id;
    projectName.value = projectDoc.name;
    serverRevision.value = projectDoc.manifest.revision;
    floors.value = deepClone(projectDoc.floors);
    history.value = commandStack.getSummary();

    const floorMap = new Map(projectDoc.floors.map((f) => [f.id, f]));
    deviceSummaries.value = projectDoc.objects3D.map((obj) => {
      const alarm = runtimeState.getAlarm(obj.businessId);
      return {
        id: obj.id,
        businessId: obj.businessId,
        name: obj.name,
        type: obj.type,
        floorId: obj.floorId,
        floorCode: floorMap.get(obj.floorId)?.code ?? obj.floorId,
        color: obj.material.color,
        alarmActive: Boolean(alarm),
        alarmLevel: alarm?.level
      };
    });

    const selected = selectedObjectId.value
      ? projectDoc.objects3D.find((o) => o.id === selectedObjectId.value) ?? null
      : null;
    selectedObjectSnapshot.value = selected ? deepClone(selected) : null;

    const eff = projectDoc.effects.find((e) => e.type === 'custom-glsl') ?? null;
    primaryEffectSnapshot.value = eff ? deepClone(eff) : null;
  }

  function syncScriptInputsFromDoc(): void {
    editorScriptCode.value = projectDoc.scripts.find((s) => s.kind === 'editor')?.code ?? '';
    runtimeScriptCode.value = projectDoc.scripts.find((s) => s.kind === 'runtime')?.code ?? '';
  }

  function syncEngines(): void {
    engine3D?.syncProject(projectDoc);
    engine3D?.applyFloorFilter(activeFloorFilter.value);
    engine3D?.setSelectedObject(selectedObjectId.value);

    const nodeId = selectedObjectId.value
      ? projectDoc.nodes2D.find((n) => n.linkedObjectId === selectedObjectId.value)?.id ?? null
      : null;
    engine2D?.syncProject(projectDoc, activeFloor2D.value);
    engine2D?.setSelectedNode(nodeId);
    refreshSnapshots();
  }

  async function mountEngine3D(instance: Scene3DEngine): Promise<void> {
    await instance.preloadGenericGlb('./assets/models/device-generic.glb');
    engine3D = instance;
    engine3D.setTransformMode(transformMode.value);
    engine3D.setTransformEnabled(!previewMode.value);
    engine3D.setOnUpdateHook((dt) => {
      if (previewMode.value) {
        scriptRunner?.emitUpdate(dt);
      }
    });
    syncEngines();
    engine3D.markSceneReady();
    addLog('info', 'Three.js 3D 视口已就绪（非响应式对象持有）');
  }

  function unmountEngine3D(): void {
    engine3D?.dispose();
    engine3D = null;
  }

  function mountEngine2D(instance: Canvas2DEngine): void {
    engine2D = instance;
    engine2D.setEditable(!previewMode.value);
    syncEngines();
    addLog('info', 'Konva.js 2D 平面图视口已就绪');
  }

  function unmountEngine2D(): void {
    engine2D?.dispose();
    engine2D = null;
  }

  function setFloorFilter(filter: string): void {
    activeFloorFilter.value = filter;
    if (filter !== 'all') {
      activeFloor2D.value = filter;
      engine2D?.setActiveFloor(filter);
      if (previewMode.value) {
        scriptRunner?.emitFloorChanged(filter);
      }
    }
    engine3D?.applyFloorFilter(filter);
  }

  function setTransformMode(mode: 'translate' | 'rotate' | 'scale'): void {
    transformMode.value = mode;
    engine3D?.setTransformMode(mode);
  }

  function resetCamera(): void {
    const cam = projectDoc.settings.defaultCamera;
    engine3D?.resetCamera(cam.position, cam.target);
  }

  function selectDevice(objectId: string | null, source: '2d' | '3d' | 'ui', focusBoth = true): void {
    const pid = linkage.createPropagationId(`sel-${source}`);
    linkage.dispatchOnce(pid, 'state', () => {
      selectedObjectId.value = objectId;
      refreshSnapshots();
    });

    if (!objectId) {
      engine3D?.setSelectedObject(null);
      engine2D?.setSelectedNode(null);
      return;
    }

    const obj = projectDoc.objects3D.find((o) => o.id === objectId);
    if (!obj) return;

    const node = projectDoc.nodes2D.find((n) => n.linkedObjectId === obj.id);

    if (activeFloorFilter.value !== 'all' && activeFloorFilter.value !== obj.floorId) {
      setFloorFilter(obj.floorId);
      addLog('linkage', `[${pid}] 自动切换至 ${obj.floorId} 以定位 ${obj.businessId}`);
    } else if (activeFloor2D.value !== obj.floorId) {
      activeFloor2D.value = obj.floorId;
      engine2D?.setActiveFloor(obj.floorId);
    }

    linkage.dispatchOnce(pid, '3d', () => {
      engine3D?.setSelectedObject(obj.id);
      if (focusBoth && source !== '3d') {
        engine3D?.focusObject(obj.id);
      }
    });

    linkage.dispatchOnce(pid, '2d', () => {
      engine2D?.setSelectedNode(node?.id ?? null);
    });

    addLog('linkage', `[${source}→联动] 选中 ${obj.businessId} (${obj.name}, 楼层=${obj.floorId})`);

    if (previewMode.value) {
      scriptRunner?.emitClick({
        businessId: obj.businessId,
        objectId: obj.id,
        floorId: obj.floorId,
        source: source === '2d' ? '2d' : '3d'
      });
    }
  }

  function handleSelectFrom2D(nodeId: string | null): void {
    if (!nodeId) {
      selectDevice(null, '2d', false);
      return;
    }
    const node = projectDoc.nodes2D.find((n) => n.id === nodeId);
    if (node?.linkedObjectId) {
      selectDevice(node.linkedObjectId, '2d', true);
    }
  }

  function handleSelectFrom3D(objectId: string | null): void {
    selectDevice(objectId, '3d', true);
  }

  function handle3DTransformCommit(objectId: string, before: Transform3D, after: Transform3D): void {
    if (previewMode.value || commandStack.isPreviewLocked()) {
      addLog('warn', '预览模式下已阻止 3D 设计变换写入');
      syncEngines();
      return;
    }
    const obj = projectDoc.objects3D.find((o) => o.id === objectId);
    if (!obj) return;
    const cmds: Command[] = [new Transform3DCommand(objectId, before, after, `移动 3D ${obj.businessId}`)];

    if (syncPositionEnabled.value) {
      const node = projectDoc.nodes2D.find((n) => n.linkedObjectId === objectId);
      const floor = projectDoc.floors.find((f) => f.id === obj.floorId);
      if (node && floor) {
        const mapped = worldXZToCanvas2D(floor, after.position.x, after.position.z);
        cmds.push(
          new Transform2DCommand(
            node.id,
            node.transform,
            { ...node.transform, x: Math.round(mapped.x * 100) / 100, y: Math.round(mapped.y * 100) / 100 },
            `同步 2D ${obj.businessId}`
          )
        );
      }
    }

    const cmd = cmds.length === 1 ? cmds[0]! : new BatchCommand(`变换并同步 ${obj.businessId}`, cmds);
    commandStack.execute(projectDoc, cmd);
    syncEngines();
    addLog('info', `已提交变换命令: ${cmd.label}`);
  }

  function handle2DMoveCommit(nodeId: string, before: Transform2D, after: Transform2D): void {
    if (previewMode.value || commandStack.isPreviewLocked()) {
      addLog('warn', '预览模式下已阻止 2D 图元拖动写入设计态');
      syncEngines();
      return;
    }
    const node = projectDoc.nodes2D.find((n) => n.id === nodeId);
    if (!node) return;

    const cmds: Command[] = [new Transform2DCommand(nodeId, before, after, `移动 2D ${node.businessId}`)];

    if (syncPositionEnabled.value && node.linkedObjectId) {
      const obj = projectDoc.objects3D.find((o) => o.id === node.linkedObjectId);
      const floor = projectDoc.floors.find((f) => f.id === node.floorId);
      if (obj && floor) {
        const mapped = canvas2DToWorldXZ(floor, after.x, after.y);
        const dx = Math.abs(mapped.x - obj.transform.position.x);
        const dz = Math.abs(mapped.z - obj.transform.position.z);
        if (dx > projectDoc.settings.positionSyncEpsilon || dz > projectDoc.settings.positionSyncEpsilon) {
          cmds.push(
            new Transform3DCommand(
              obj.id,
              obj.transform,
              {
                ...obj.transform,
                position: {
                  x: Number(mapped.x.toFixed(3)),
                  y: obj.transform.position.y,
                  z: Number(mapped.z.toFixed(3))
                }
              },
              `同步 3D ${obj.businessId}`
            )
          );
        }
      }
    }

    const cmd = cmds.length === 1 ? cmds[0]! : new BatchCommand(`2D 拖动并同步 ${node.businessId}`, cmds);
    commandStack.execute(projectDoc, cmd);
    syncEngines();
    addLog('info', `已提交 2D 拖动命令: ${cmd.label}`);
  }

  function togglePositionSync(): void {
    if (previewMode.value || commandStack.isPreviewLocked()) {
      addLog('warn', '预览模式下不可更改工程同步设置');
      return;
    }
    const next = !projectDoc.settings.syncPositionEnabled;
    commandStack.execute(projectDoc, new UpdateSyncPositionCommand(projectDoc.settings.syncPositionEnabled, next));
    syncPositionEnabled.value = next;
    refreshSnapshots();
    addLog('info', `位置同步已${next ? '开启' : '关闭'}`);
  }

  function undo(): void {
    if (previewMode.value || commandStack.isPreviewLocked()) {
      addLog('warn', '预览模式下禁止撤销设计变更');
      return;
    }
    const cmd = commandStack.undo(projectDoc);
    if (cmd) {
      syncPositionEnabled.value = projectDoc.settings.syncPositionEnabled;
      syncScriptInputsFromDoc();
      syncEngines();
      addLog('info', `撤销: ${cmd.label}`);
    }
  }

  function redo(): void {
    if (previewMode.value || commandStack.isPreviewLocked()) {
      addLog('warn', '预览模式下禁止重做设计变更');
      return;
    }
    const cmd = commandStack.redo(projectDoc);
    if (cmd) {
      syncPositionEnabled.value = projectDoc.settings.syncPositionEnabled;
      syncScriptInputsFromDoc();
      syncEngines();
      addLog('info', `重做: ${cmd.label}`);
    }
  }

  function updateSelectedMeta(patch: { name?: string; floorId?: string }): void {
    if (previewMode.value || !selectedObjectId.value) return;
    const obj = projectDoc.objects3D.find((o) => o.id === selectedObjectId.value);
    if (!obj) return;
    const before = { name: obj.name, floorId: obj.floorId, transform: deepClone(obj.transform) };
    const after = {
      name: patch.name ?? obj.name,
      floorId: patch.floorId ?? obj.floorId
    };
    if (before.name === after.name && before.floorId === after.floorId) return;
    commandStack.execute(projectDoc, new UpdateObjectMetaCommand(obj.id, before, after));
    syncEngines();
  }

  function updateSelectedPosition(axis: 'x' | 'y' | 'z', value: number): void {
    if (previewMode.value || !selectedObjectId.value || Number.isNaN(value)) return;
    const obj = projectDoc.objects3D.find((o) => o.id === selectedObjectId.value);
    if (!obj) return;
    const after = deepClone(obj.transform);
    after.position[axis] = value;
    handle3DTransformCommit(obj.id, obj.transform, after);
  }

  function updateSelectedColor(color: string): void {
    if (previewMode.value || !selectedObjectId.value) return;
    const obj = projectDoc.objects3D.find((o) => o.id === selectedObjectId.value);
    if (!obj) return;
    commandStack.execute(
      projectDoc,
      new UpdateMaterialCommand(obj.id, obj.material, { ...obj.material, color })
    );
    syncEngines();
  }

  function updateScriptSource(kind: 'editor' | 'runtime', code: string): void {
    if (kind === 'editor') {
      editorScriptCode.value = code;
    } else {
      runtimeScriptCode.value = code;
    }
    if (previewMode.value || commandStack.isPreviewLocked()) return;
    const asset = projectDoc.scripts.find((s) => s.kind === kind);
    if (!asset || asset.code === code) return;
    commandStack.execute(projectDoc, new UpdateScriptSourceCommand(kind, asset.code, code));
    refreshSnapshots();
  }

  function updateEffectParam(effectId: string, key: string, value: string | number | boolean): void {
    const effect = projectDoc.effects.find((e) => e.id === effectId);
    const param = effect?.params.find((p: ShaderParamDescriptor) => p.key === key);
    if (!effect || !param) return;

    if (previewMode.value) {
      // Preview tweak stays strictly inside runtime override map
      engine3D?.setEffectParamRuntime(effectId, key, value);
      addLog('info', `[预览临时调参] ${key} = ${String(value)}`);
      return;
    }

    if (param.value === value) return;
    commandStack.execute(projectDoc, new UpdateShaderParamCommand(effectId, key, param.value, value));
    engine3D?.applyEffectSpec(effect);
    refreshSnapshots();
  }

  function applyShaderSource(effectId: string, fragmentShader: string): void {
    if (previewMode.value || commandStack.isPreviewLocked()) {
      // Allow testing temporary shader compilation in preview WITHOUT modifying projectDoc!
      const eff = projectDoc.effects.find((e) => e.id === effectId);
      if (!eff) return;
      const previewSpec: ShaderEffectSpec = { ...deepClone(eff), fragmentShader };
      const res = engine3D?.applyEffectSpec(previewSpec);
      if (res && !res.ok) {
        shaderError.value = res.error ?? 'GLSL 编译失败';
      } else {
        shaderError.value = null;
        addLog('info', `[预览临时着色器] 编译通过（未写入设计工程）`);
      }
      return;
    }

    const effect = projectDoc.effects.find((e) => e.id === effectId);
    if (!effect) return;
    const testSpec: ShaderEffectSpec = { ...deepClone(effect), fragmentShader };
    const res = engine3D?.applyEffectSpec(testSpec);
    if (res && !res.ok) {
      shaderError.value = res.error ?? 'GLSL 编译失败';
      return;
    }
    shaderError.value = null;
    if (effect.fragmentShader !== fragmentShader) {
      commandStack.execute(projectDoc, new UpdateShaderSourceCommand(effectId, effect.fragmentShader, fragmentShader));
    }
    addLog('info', `GLSL 着色器编译通过并已写入设计工程 (${effect.name})`);
    refreshSnapshots();
  }

  function executeEditorScript(): void {
    if (previewMode.value || commandStack.isPreviewLocked()) {
      addLog('warn', '预览模式下禁止执行编辑器脚本');
      return;
    }
    const res = runEditorScript(editorScriptCode.value, projectDoc, commandStack, 'EditorScript');
    if (!res.ok) {
      addLog('error', res.error);
      return;
    }
    for (const line of res.value.logs) addLog('script', line);
    syncEngines();
  }

  function togglePreviewMode(): void {
    if (!previewMode.value) {
      previewBackupDoc = deepClone(projectDoc);
      previewMode.value = true;
      commandStack.setPreviewLocked(true);
      engine3D?.setTransformEnabled(false);
      engine2D?.setEditable(false);
      refreshSnapshots();
      startRuntimeScript();
      addLog('info', '进入预览模式（命令栈、2D 拖动、3D 变换与设计态已锁定隔离）');
    } else {
      exitPreviewMode();
    }
  }

  function startRuntimeScript(): void {
    if (!scriptRunner) {
      scriptRunner = new RuntimeScriptRunner((msg) => addLog('error', msg));
    }
    const res = scriptRunner.start(runtimeScriptCode.value, {
      setTemporaryTint: (bid, color, intensity) => engine3D?.setTemporaryTint(bid, color, intensity),
      clearTemporaryTint: (bid) => engine3D?.clearTemporaryTint(bid),
      setEffectParam: (eid, key, val) => engine3D?.setEffectParamRuntime(eid, key, val),
      getRawObject3D: (bid) => engine3D?.getRawObjectByBusinessId(bid),
      log: (msg) => addLog('script', msg)
    });
    if (!res.ok) {
      addLog('error', res.error);
    }
  }

  function exitPreviewMode(): void {
    scriptRunner?.stop();
    runtimeState.clearAll(false);
    engine2D?.clearAllAlarms();
    if (previewBackupDoc) {
      projectDoc = previewBackupDoc;
      previewBackupDoc = null;
    }
    previewMode.value = false;
    commandStack.setPreviewLocked(false);
    engine3D?.setTransformEnabled(true);
    engine2D?.setEditable(true);
    syncScriptInputsFromDoc();
    syncPositionEnabled.value = projectDoc.settings.syncPositionEnabled;
    // Full rebuild ensures direct raw Three.js object mutations (e.g. child.visible=false) are reverted!
    if (engine3D) {
      engine3D.rebuildFromProject(projectDoc);
      engine3D.applyFloorFilter(activeFloorFilter.value);
      engine3D.setSelectedObject(selectedObjectId.value);
    }
    const nodeId = selectedObjectId.value
      ? projectDoc.nodes2D.find((n) => n.linkedObjectId === selectedObjectId.value)?.id ?? null
      : null;
    engine2D?.syncProject(projectDoc, activeFloor2D.value);
    engine2D?.setSelectedNode(nodeId);
    refreshSnapshots();
    addLog('info', '退出预览模式：已重建并恢复 3D/2D 渲染对象及设计态，临时效果全部清理');
  }

  function triggerAlarm(businessId: string, level: AlarmLevel = 'critical', sourceVersion?: number): void {
    const accepted = runtimeState.setAlarm({
      businessId,
      level,
      message: `${businessId} 模拟${level === 'critical' ? '严重' : '一般'}告警`,
      triggeredAt: new Date().toISOString(),
      sourceVersion
    });
    if (!accepted) {
      addLog('warn', `已忽略过期乱序告警: ${businessId} (version=${String(sourceVersion)})`);
      return;
    }

    const color = level === 'critical' ? '#ef4444' : '#f59e0b';
    engine3D?.setAlarmRipple(businessId, true, color);
    engine3D?.setTemporaryTint(businessId, color, 0.72);
    engine2D?.setAlarmState(businessId, true);

    if (previewMode.value && scriptRunner?.isRunning()) {
      scriptRunner.emitAlarm({ businessId, active: true, level });
    }

    const obj = projectDoc.objects3D.find((o) => o.businessId === businessId);
    if (obj) {
      setFloorFilter(obj.floorId);
      engine3D?.focusObject(obj.id);
    }

    refreshSnapshots();
    addLog('warn', `触发告警: ${businessId} (${level}) — 仅目标设备响应，未污染设计材质`);
  }

  function clearAlarm(businessId: string, sourceVersion?: number): void {
    const cleared = runtimeState.clearAlarm(businessId, sourceVersion);
    if (!cleared) {
      if (sourceVersion !== undefined) {
        addLog('warn', `已忽略过期乱序解除告警指令: ${businessId} (version=${String(sourceVersion)})`);
      }
      return;
    }
    engine3D?.setAlarmRipple(businessId, false);
    engine3D?.clearTemporaryTint(businessId);
    engine2D?.setAlarmState(businessId, false);

    if (previewMode.value && scriptRunner?.isRunning()) {
      scriptRunner.emitAlarm({ businessId, active: false, level: 'critical' });
    }

    refreshSnapshots();
    addLog('info', `解除告警: ${businessId} — 已恢复原始设计外观`);
  }

  function clearAllAlarms(): void {
    for (const alarm of runtimeState.getAllAlarms()) {
      clearAlarm(alarm.businessId);
    }
  }

  async function probeBackend(autoLoadExisting = false): Promise<void> {
    const initialSessionId = activeSessionId;
    const initialToken = commandStack.getCurrentToken();
    const health = await fetchBackendHealth();
    backendHealth.value = health;
    backendOnline.value = Boolean(health);
    if (!health) {
      addLog('warn', '后端服务不可达，当前以纯离线前端模式运行（支持本地导出/导入 JSON）');
      return;
    }
    addLog('info', `已连接后端服务 (${health.mode} / ${health.databaseProduct} ${health.databaseVersion})`);

    // Prevent browser refresh from silently resetting to sample rev=1 and overwriting server data,
    // AND abort auto-load if the user already started editing or switched projects during fetch!
    if (autoLoadExisting && !commandStack.getSummary().dirty) {
      try {
        const list = await listProjectsFromServer();
        if (
          activeSessionId !== initialSessionId ||
          commandStack.getCurrentToken() !== initialToken ||
          commandStack.getSummary().dirty
        ) {
          addLog('info', '检测到启动加载期间已产生本地编辑或切换工程，跳过自动覆盖加载');
          return;
        }
        if (list.length > 0) {
          const lastId = readLastProjectId();
          const preferred =
            (lastId ? list.find((p) => p.id === lastId) : undefined) ??
            list.find((p) => p.id === 'proj-p0-demo') ??
            list[0]!;
          await loadProjectById(preferred.id, { abortIfDirtyOrSessionChanged: { initialSessionId, initialToken } });
        }
      } catch (e) {
        addLog('warn', `自动加载服务端工程失败: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  async function loadProjectById(
    id: string,
    opts?: { abortIfDirtyOrSessionChanged?: { initialSessionId: number; initialToken: number } }
  ): Promise<void> {
    const requestSessionId = activeSessionId;
    const detail = await loadProjectFromServer(id);
    if (!detail) {
      if (activeSessionId === requestSessionId) {
        addLog('warn', `服务器不存在工程: ${id}`);
      }
      return;
    }
    if (opts?.abortIfDirtyOrSessionChanged) {
      const { initialSessionId, initialToken } = opts.abortIfDirtyOrSessionChanged;
      if (
        activeSessionId !== initialSessionId ||
        commandStack.getCurrentToken() !== initialToken ||
        commandStack.getSummary().dirty
      ) {
        addLog('info', `已放弃迟到的自动加载响应 (${detail.id})，保留当前本地编辑`);
        return;
      }
    } else if (activeSessionId !== requestSessionId) {
      addLog('info', `已忽略过期加载响应 (${detail.id})`);
      return;
    }

    const validation = deserializeProjectDetailed(JSON.stringify(detail.snapshot));
    if (!validation.ok) {
      addLog('error', `服务端工程校验失败: ${validation.error.map((e) => `${e.path}: ${e.message}`).join('; ')}`);
      return;
    }
    for (const w of validation.value.warnings) {
      addLog('warn', `[工程加载警告] ${w.path}: ${w.message}`);
    }

    // Advance sessionId & wipe previous project's alarm version tombstones!
    activeSessionId += 1;
    exitPreviewIfActive();
    runtimeState.clearAll(true);
    engine2D?.clearAllAlarms();
    engine3D?.clearAllTemporaryState();

    projectDoc = validation.value.project;
    projectDoc.manifest.revision = detail.currentRevision;
    projectOrigin.value = 'server-loaded';
    writeLastProjectId(projectDoc.id);
    syncPositionEnabled.value = projectDoc.settings.syncPositionEnabled;
    activeFloorFilter.value = 'all';
    activeFloor2D.value = projectDoc.settings.activeFloorId;
    selectedObjectId.value = null;
    syncScriptInputsFromDoc();
    commandStack.clear();
    if (engine3D) {
      engine3D.rebuildFromProject(projectDoc);
      engine3D.applyFloorFilter(activeFloorFilter.value);
      engine3D.setSelectedObject(null);
    }
    engine2D?.syncProject(projectDoc, activeFloor2D.value);
    engine2D?.setSelectedNode(null);
    refreshSnapshots();
    addLog('info', `已从服务器打开工程 ${detail.id} (rev=${detail.currentRevision}, 设备=${projectDoc.objects3D.length})`);
  }

  async function saveToServer(): Promise<void> {
    if (previewMode.value || commandStack.isPreviewLocked()) {
      addLog('warn', '请先退出预览模式再保存工程');
      return;
    }
    if (!backendOnline.value) {
      addLog('warn', '后端离线，请先启动 Spring Boot 服务或使用“导出 JSON”本地保存');
      return;
    }

    const reqSessionId = activeSessionId;
    const reqProjectId = projectDoc.id;
    const savingToken = commandStack.getCurrentToken();
    const snapshot = commandStack.createDesignSnapshot(projectDoc);
    snapshot.manifest.updatedAt = new Date().toISOString();

    try {
      if (projectOrigin.value !== 'server-loaded') {
        const existing = await loadProjectFromServer(snapshot.id);
        if (reqSessionId !== activeSessionId || reqProjectId !== projectDoc.id) {
          addLog('warn', `工程已切换，忽略过期保存检查结果 (${reqProjectId})`);
          return;
        }
        if (existing) {
          addLog(
            'error',
            `阻止覆盖：服务器已存在同名工程 ${snapshot.id} (rev=${existing.currentRevision})。请先点击“重开”加载服务器版本，或使用“另存副本”。`
          );
          return;
        }
        const created = await createProjectOnServer(snapshot);
        if (reqSessionId !== activeSessionId || reqProjectId !== projectDoc.id) {
          addLog('warn', `工程 ${created.id} 已在后台创建 (rev=${created.currentRevision})，未修改当前打开的工程`);
          return;
        }
        projectDoc.manifest.revision = created.currentRevision;
        if (previewBackupDoc && previewBackupDoc.id === created.id) {
          previewBackupDoc.manifest.revision = created.currentRevision;
        }
        projectOrigin.value = 'server-loaded';
        writeLastProjectId(created.id);
        commandStack.markSaved(savingToken);
        refreshSnapshots();
        addLog('info', `已在服务器创建工程 ${created.id} (rev=${created.currentRevision})`);
        return;
      }

      const res = await saveProjectToServer(snapshot.id, projectDoc.manifest.revision, snapshot);
      if (reqSessionId !== activeSessionId || reqProjectId !== projectDoc.id) {
        addLog('warn', `工程已切换，后台保存结果 (${reqProjectId}) 未写入当前工程`);
        return;
      }
      if (res.conflict) {
        addLog('error', `保存冲突 (409): ${res.message}。请先重新加载工程或另存副本`);
        return;
      }
      if (res.detail) {
        // Update BOTH live doc and preview backup so exiting preview never rolls back server revision!
        projectDoc.manifest.revision = res.detail.currentRevision;
        if (previewBackupDoc && previewBackupDoc.id === res.detail.id) {
          previewBackupDoc.manifest.revision = res.detail.currentRevision;
        }
        writeLastProjectId(res.detail.id);
        commandStack.markSaved(savingToken);
        refreshSnapshots();
        const stillDirty = commandStack.getSummary().dirty;
        addLog(
          stillDirty ? 'warn' : 'info',
          `工程已保存至服务器 (rev=${res.detail.currentRevision})${stillDirty ? '；保存期间产生的新修改尚未保存' : ''}`
        );
      }
    } catch (e) {
      if (reqSessionId === activeSessionId) {
        addLog('error', e instanceof Error ? e.message : String(e));
      }
    }
  }

  async function saveAsNewProjectOnServer(): Promise<void> {
    if (previewMode.value || !backendOnline.value) {
      addLog('warn', '请在编辑模式且后端在线时执行另存为');
      return;
    }
    const reqSessionId = activeSessionId;
    const reqProjectId = projectDoc.id;
    const savingToken = commandStack.getCurrentToken();
    const newId = createId('proj');
    const snapshot = commandStack.createDesignSnapshot(projectDoc);
    snapshot.id = newId;
    snapshot.name = `${projectDoc.name} (副本)`;
    snapshot.manifest.revision = 1;
    snapshot.manifest.updatedAt = new Date().toISOString();

    try {
      const created = await createProjectOnServer(snapshot);
      // Session guard: if user switched or reset project while request was in flight, DO NOT hijack new session!
      if (reqSessionId !== activeSessionId || reqProjectId !== projectDoc.id) {
        addLog('warn', `副本 ${created.id} 已在后台创建，当前打开的工程 (${projectDoc.id}) 未受影响`);
        return;
      }
      projectDoc.id = created.id;
      projectDoc.name = created.name;
      projectDoc.manifest.revision = created.currentRevision;
      if (previewBackupDoc) {
        previewBackupDoc.id = created.id;
        previewBackupDoc.name = created.name;
        previewBackupDoc.manifest.revision = created.currentRevision;
      }
      projectOrigin.value = 'server-loaded';
      writeLastProjectId(created.id);
      commandStack.markSaved(savingToken);
      refreshSnapshots();
      addLog('info', `已另存为新工程 ${created.id} (rev=${created.currentRevision})`);
    } catch (e) {
      if (reqSessionId === activeSessionId) {
        addLog('error', e instanceof Error ? e.message : String(e));
      }
    }
  }

  async function reloadFromServer(): Promise<void> {
    if (!backendOnline.value) {
      addLog('warn', '后端离线，无法从服务器加载');
      return;
    }
    try {
      await loadProjectById(projectDoc.id);
    } catch (e) {
      addLog('error', e instanceof Error ? e.message : String(e));
    }
  }

  function exportJsonOffline(): void {
    const snapshot = commandStack.createDesignSnapshot(projectDoc);
    const blob = new Blob([serializeProject(snapshot)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${projectDoc.id}-rev${projectDoc.manifest.revision}.ccproject.json`;
    a.click();
    URL.revokeObjectURL(url);
    addLog('info', '已导出离线工程 JSON（不含临时告警/选中状态）');
  }

  async function importJsonOffline(file: File): Promise<void> {
    const text = await file.text();
    const res = deserializeProjectDetailed(text);
    if (!res.ok) {
      addLog('error', `工程导入校验失败（当前工程未受影响）: ${res.error.map((e) => `${e.path}: ${e.message}`).join('; ')}`);
      return;
    }
    for (const w of res.value.warnings) {
      addLog('warn', `[导入警告] ${w.path}: ${w.message}`);
    }

    const prevDoc = projectDoc;
    const prevOrigin = projectOrigin.value;
    try {
      activeSessionId += 1;
      exitPreviewIfActive();
      runtimeState.clearAll(true);
      engine2D?.clearAllAlarms();
      const candidate = res.value.project;
      engine3D?.rebuildFromProject(candidate);
      engine2D?.syncProject(candidate, candidate.settings.activeFloorId);

      projectDoc = candidate;
      projectOrigin.value = 'local-imported';
      syncPositionEnabled.value = projectDoc.settings.syncPositionEnabled;
      activeFloorFilter.value = 'all';
      activeFloor2D.value = projectDoc.settings.activeFloorId;
      selectedObjectId.value = null;
      syncScriptInputsFromDoc();
      commandStack.clear();
      syncEngines();
      addLog('info', `已导入离线工程: ${projectDoc.name} (设备=${projectDoc.objects3D.length})`);
    } catch (e) {
      projectDoc = prevDoc;
      projectOrigin.value = prevOrigin;
      engine3D?.rebuildFromProject(prevDoc);
      syncEngines();
      addLog('error', `导入渲染失败，已回滚保留原工程: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function resetSampleProject(): void {
    activeSessionId += 1;
    exitPreviewIfActive();
    runtimeState.clearAll(true);
    engine2D?.clearAllAlarms();
    // Always generate a fresh ID so resetting sample can NEVER overwrite a saved server project!
    projectDoc = createP0SampleProject(createId('proj-sample'));
    projectOrigin.value = 'sample-unsaved';
    syncPositionEnabled.value = false;
    activeFloorFilter.value = 'all';
    activeFloor2D.value = projectDoc.settings.activeFloorId;
    selectedObjectId.value = null;
    syncScriptInputsFromDoc();
    commandStack.clear();
    if (engine3D) {
      engine3D.rebuildFromProject(projectDoc);
      engine3D.applyFloorFilter(activeFloorFilter.value);
      engine3D.setSelectedObject(null);
    }
    engine2D?.syncProject(projectDoc, activeFloor2D.value);
    engine2D?.setSelectedNode(null);
    refreshSnapshots();
    addLog('info', `已新建默认 P0 双层三设备样例 (${projectDoc.id}，未保存)`);
  }

  function pollRenderStats(): void {
    if (engine3D) {
      renderStats.value = engine3D.getRenderStats();
    }
  }

  function exitPreviewIfActive(): void {
    if (previewMode.value) {
      exitPreviewMode();
    } else {
      runtimeState.clearAll(false);
      engine3D?.clearAllTemporaryState();
      engine2D?.clearAllAlarms();
    }
  }

  function getProjectId(): string {
    return projectDoc.id;
  }

  return {
    projectId,
    projectName,
    projectOrigin,
    serverRevision,
    activeFloorFilter,
    activeFloor2D,
    selectedObjectId,
    searchQuery,
    transformMode,
    syncPositionEnabled,
    previewMode,
    shaderError,
    backendHealth,
    backendOnline,
    renderStats,
    history,
    floors,
    deviceSummaries,
    selectedObjectSnapshot,
    primaryEffectSnapshot,
    editorScriptCode,
    runtimeScriptCode,
    logs,
    addLog,
    mountEngine3D,
    unmountEngine3D,
    mountEngine2D,
    unmountEngine2D,
    setFloorFilter,
    setTransformMode,
    resetCamera,
    selectDevice,
    handleSelectFrom2D,
    handleSelectFrom3D,
    handle3DTransformCommit,
    handle2DMoveCommit,
    togglePositionSync,
    undo,
    redo,
    updateSelectedMeta,
    updateSelectedPosition,
    updateSelectedColor,
    updateScriptSource,
    updateEffectParam,
    applyShaderSource,
    executeEditorScript,
    togglePreviewMode,
    startRuntimeScript,
    exitPreviewMode,
    triggerAlarm,
    clearAlarm,
    clearAllAlarms,
    probeBackend,
    loadProjectById,
    saveToServer,
    saveAsNewProjectOnServer,
    reloadFromServer,
    exportJsonOffline,
    importJsonOffline,
    resetSampleProject,
    pollRenderStats,
    getProjectId
  };
});
