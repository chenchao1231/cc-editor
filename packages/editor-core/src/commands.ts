import { createId, deepClone, type Transform2D, type Transform3D } from '@cc-editor/core';
import {
  worldXZToCanvas2D,
  type DeviceKind,
  type DisplayNode2D,
  type MaterialDesignSpec,
  type ProjectDocument,
  type SceneObject3D,
  type ScriptKind
} from '@cc-editor/project-model';

export interface Command {
  readonly id: string;
  readonly label: string;
  execute(doc: ProjectDocument): void;
  undo(doc: ProjectDocument): void;
}

export class BatchCommand implements Command {
  public readonly id: string;
  public readonly label: string;
  private readonly commands: Command[];

  constructor(label: string, commands: Command[]) {
    this.id = createId('cmd-batch');
    this.label = label;
    this.commands = commands;
  }

  execute(doc: ProjectDocument): void {
    const executed: Command[] = [];
    try {
      for (const cmd of this.commands) {
        cmd.execute(doc);
        executed.push(cmd);
      }
    } catch (e) {
      for (let i = executed.length - 1; i >= 0; i--) {
        executed[i]!.undo(doc);
      }
      throw e;
    }
  }

  undo(doc: ProjectDocument): void {
    for (let i = this.commands.length - 1; i >= 0; i--) {
      this.commands[i]!.undo(doc);
    }
  }
}

export class Transform3DCommand implements Command {
  public readonly id = createId('cmd-t3d');
  public readonly label: string;
  private readonly objectId: string;
  private readonly before: Transform3D;
  private readonly after: Transform3D;

  constructor(objectId: string, before: Transform3D, after: Transform3D, label = '变换 3D 对象') {
    this.objectId = objectId;
    this.before = deepClone(before);
    this.after = deepClone(after);
    this.label = label;
  }

  execute(doc: ProjectDocument): void {
    const obj = doc.objects3D.find((o) => o.id === this.objectId);
    if (obj) obj.transform = deepClone(this.after);
  }

  undo(doc: ProjectDocument): void {
    const obj = doc.objects3D.find((o) => o.id === this.objectId);
    if (obj) obj.transform = deepClone(this.before);
  }
}

export class Transform2DCommand implements Command {
  public readonly id = createId('cmd-t2d');
  public readonly label: string;
  private readonly nodeId: string;
  private readonly before: Transform2D;
  private readonly after: Transform2D;

  constructor(nodeId: string, before: Transform2D, after: Transform2D, label = '移动 2D 图元') {
    this.nodeId = nodeId;
    this.before = deepClone(before);
    this.after = deepClone(after);
    this.label = label;
  }

  execute(doc: ProjectDocument): void {
    const node = doc.nodes2D.find((n) => n.id === this.nodeId);
    if (node) node.transform = deepClone(this.after);
  }

  undo(doc: ProjectDocument): void {
    const node = doc.nodes2D.find((n) => n.id === this.nodeId);
    if (node) node.transform = deepClone(this.before);
  }
}

export class UpdateMaterialCommand implements Command {
  public readonly id = createId('cmd-mat');
  public readonly label: string;
  private readonly objectId: string;
  private readonly before: MaterialDesignSpec;
  private readonly after: MaterialDesignSpec;

  constructor(objectId: string, before: MaterialDesignSpec, after: MaterialDesignSpec, label = '修改材质') {
    this.objectId = objectId;
    this.before = deepClone(before);
    this.after = deepClone(after);
    this.label = label;
  }

  execute(doc: ProjectDocument): void {
    const obj = doc.objects3D.find((o) => o.id === this.objectId);
    if (obj) obj.material = deepClone(this.after);
  }

  undo(doc: ProjectDocument): void {
    const obj = doc.objects3D.find((o) => o.id === this.objectId);
    if (obj) obj.material = deepClone(this.before);
  }
}

/**
 * Updates object name and/or floor while preserving relative installation height above the floor.
 * Stores full original Transform3D so Undo restores exact position even after floor changes.
 */
export class UpdateObjectMetaCommand implements Command {
  public readonly id = createId('cmd-meta');
  public readonly label: string;
  private readonly objectId: string;
  private readonly before: { name: string; floorId: string; transform?: Transform3D };
  private readonly after: { name: string; floorId: string };
  private capturedBeforeTransform: Transform3D | null = null;
  private capturedBeforeNodeLabel: string | null = null;

  constructor(
    objectId: string,
    before: { name: string; floorId: string; transform?: Transform3D },
    after: { name: string; floorId: string },
    label = '修改设备属性'
  ) {
    this.objectId = objectId;
    this.before = {
      name: before.name,
      floorId: before.floorId,
      transform: before.transform ? deepClone(before.transform) : undefined
    };
    this.after = { ...after };
    this.label = label;
  }

  execute(doc: ProjectDocument): void {
    const obj = doc.objects3D.find((o) => o.id === this.objectId);
    if (obj) {
      if (!this.capturedBeforeTransform) {
        this.capturedBeforeTransform = deepClone(this.before.transform ?? obj.transform);
      }
      const floorChanged = obj.floorId !== this.after.floorId;
      const oldFloor = doc.floors.find((f) => f.id === obj.floorId);
      const newFloor = doc.floors.find((f) => f.id === this.after.floorId);

      obj.name = this.after.name;
      obj.floorId = this.after.floorId;

      // Only shift elevation when floor actually changes; preserve relative mounting height!
      if (floorChanged && oldFloor && newFloor) {
        const relativeHeight = obj.transform.position.y - oldFloor.elevation;
        obj.transform.position.y = Number((newFloor.elevation + relativeHeight).toFixed(3));
      }
    }

    const node = doc.nodes2D.find((n) => n.linkedObjectId === this.objectId);
    if (node) {
      if (this.capturedBeforeNodeLabel === null) {
        this.capturedBeforeNodeLabel = node.label;
      }
      const floorChanged = node.floorId !== this.after.floorId;
      node.floorId = this.after.floorId;
      if (floorChanged) {
        const floor = doc.floors.find((f) => f.id === this.after.floorId);
        node.label = `${node.businessId.replace('DEV-', '')} (${floor?.code ?? node.floorId})`;
      }
    }
  }

  undo(doc: ProjectDocument): void {
    const obj = doc.objects3D.find((o) => o.id === this.objectId);
    if (obj) {
      obj.name = this.before.name;
      obj.floorId = this.before.floorId;
      if (this.capturedBeforeTransform) {
        obj.transform = deepClone(this.capturedBeforeTransform);
      }
    }
    const node = doc.nodes2D.find((n) => n.linkedObjectId === this.objectId);
    if (node) {
      node.floorId = this.before.floorId;
      if (this.capturedBeforeNodeLabel !== null) {
        node.label = this.capturedBeforeNodeLabel;
      }
    }
  }
}

export class UpdateScriptSourceCommand implements Command {
  public readonly id = createId('cmd-script-src');
  public readonly label: string;
  private readonly kind: ScriptKind;
  private readonly before: string;
  private readonly after: string;

  constructor(kind: ScriptKind, before: string, after: string) {
    this.kind = kind;
    this.before = before;
    this.after = after;
    this.label = `修改${kind === 'editor' ? '编辑器' : '运行时'}脚本源码`;
  }

  execute(doc: ProjectDocument): void {
    const asset = doc.scripts.find((s) => s.kind === this.kind);
    if (asset) asset.code = this.after;
  }

  undo(doc: ProjectDocument): void {
    const asset = doc.scripts.find((s) => s.kind === this.kind);
    if (asset) asset.code = this.before;
  }
}

export class UpdateShaderSourceCommand implements Command {
  public readonly id = createId('cmd-shader-src');
  public readonly label: string;
  private readonly effectId: string;
  private readonly before: string;
  private readonly after: string;

  constructor(effectId: string, before: string, after: string) {
    this.effectId = effectId;
    this.before = before;
    this.after = after;
    this.label = '更新 GLSL 着色器源码';
  }

  execute(doc: ProjectDocument): void {
    const eff = doc.effects.find((e) => e.id === this.effectId);
    if (eff) eff.fragmentShader = this.after;
  }

  undo(doc: ProjectDocument): void {
    const eff = doc.effects.find((e) => e.id === this.effectId);
    if (eff) eff.fragmentShader = this.before;
  }
}

export class UpdateSyncPositionCommand implements Command {
  public readonly id = createId('cmd-sync-pos');
  public readonly label: string;
  private readonly before: boolean;
  private readonly after: boolean;

  constructor(before: boolean, after: boolean) {
    this.before = before;
    this.after = after;
    this.label = after ? '开启位置同步' : '关闭位置同步';
  }

  execute(doc: ProjectDocument): void {
    doc.settings.syncPositionEnabled = this.after;
  }

  undo(doc: ProjectDocument): void {
    doc.settings.syncPositionEnabled = this.before;
  }
}

const VALID_DEVICE_KINDS = new Set<DeviceKind>(['camera', 'gate', 'sensor', 'generic']);

export interface AddDeviceInput {
  businessId: string;
  name: string;
  type: DeviceKind;
  floorId: string;
  x: number;
  z: number;
  color?: string;
}

export function validateAddDeviceInput(doc: ProjectDocument, input: AddDeviceInput): void {
  if (!input || typeof input !== 'object') {
    throw new Error('addDevice 参数必须为对象');
  }
  if (!input.businessId || typeof input.businessId !== 'string' || !input.businessId.trim()) {
    throw new Error('addDevice 需要非空字符串 businessId');
  }
  if (!input.name || typeof input.name !== 'string' || !input.name.trim()) {
    throw new Error(`addDevice (${input.businessId}) 需要非空字符串 name`);
  }
  if (!VALID_DEVICE_KINDS.has(input.type)) {
    throw new Error(`addDevice (${input.businessId}) 无效的设备类型: ${String(input.type)}`);
  }
  const floor = doc.floors.find((f) => f.id === input.floorId);
  if (!floor) {
    throw new Error(`addDevice (${input.businessId}) 引用了不存在的楼层: ${String(input.floorId)}`);
  }
  if (typeof input.x !== 'number' || !Number.isFinite(input.x)) {
    throw new Error(`addDevice (${input.businessId}) 缺少有效的有限数值坐标 x`);
  }
  if (typeof input.z !== 'number' || !Number.isFinite(input.z)) {
    throw new Error(`addDevice (${input.businessId}) 缺少有效的有限数值坐标 z`);
  }
}

export class AddDevicePairCommand implements Command {
  public readonly id = createId('cmd-add-dev');
  public readonly label: string;
  private readonly obj3D: SceneObject3D;
  private readonly node2D: DisplayNode2D;

  constructor(doc: ProjectDocument, input: AddDeviceInput) {
    validateAddDeviceInput(doc, input);
    const floor = doc.floors.find((f) => f.id === input.floorId)!;
    const objId = createId('obj');
    const nodeId = createId('node');
    const color = input.color ?? '#38bdf8';
    const pos2D = worldXZToCanvas2D(floor, input.x, input.z);

    this.label = `添加设备 ${input.businessId}`;
    this.obj3D = {
      id: objId,
      name: input.name,
      type: input.type,
      businessId: input.businessId,
      floorId: floor.id,
      parentId: null,
      assetId: 'asset-device-generic',
      assetVersion: '1.0.0',
      modelPath: './assets/models/device-generic.glb',
      transform: {
        position: { x: input.x, y: floor.elevation + 0.6, z: input.z },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 }
      },
      material: {
        color,
        metalness: 0.3,
        roughness: 0.45,
        emissive: '#000000',
        emissiveIntensity: 0,
        opacity: 1
      },
      properties: { createdBy: 'editor-script' },
      visible: true
    };
    this.node2D = {
      id: nodeId,
      name: `图标 ${input.businessId}`,
      type: input.type,
      businessId: input.businessId,
      floorId: floor.id,
      linkedObjectId: objId,
      transform: {
        x: pos2D.x,
        y: pos2D.y,
        rotation: 0,
        width: 44,
        height: 44
      },
      iconColor: color,
      label: `${input.businessId.replace('DEV-', '')} (${floor.code})`,
      visible: true
    };
  }

  execute(doc: ProjectDocument): void {
    doc.objects3D.push(deepClone(this.obj3D));
    doc.nodes2D.push(deepClone(this.node2D));
  }

  undo(doc: ProjectDocument): void {
    doc.objects3D = doc.objects3D.filter((o) => o.id !== this.obj3D.id);
    doc.nodes2D = doc.nodes2D.filter((n) => n.id !== this.node2D.id);
  }
}

export class UpdateShaderParamCommand implements Command {
  public readonly id = createId('cmd-shader-param');
  public readonly label: string;
  private readonly effectId: string;
  private readonly key: string;
  private readonly before: string | number | boolean;
  private readonly after: string | number | boolean;

  constructor(
    effectId: string,
    key: string,
    before: string | number | boolean,
    after: string | number | boolean
  ) {
    this.effectId = effectId;
    this.key = key;
    this.before = before;
    this.after = after;
    this.label = `调整着色器参数 ${key}`;
  }

  execute(doc: ProjectDocument): void {
    const effect = doc.effects.find((e) => e.id === this.effectId);
    const param = effect?.params.find((p) => p.key === this.key);
    if (param) param.value = this.after;
  }

  undo(doc: ProjectDocument): void {
    const effect = doc.effects.find((e) => e.id === this.effectId);
    const param = effect?.params.find((p) => p.key === this.key);
    if (param) param.value = this.before;
  }
}
