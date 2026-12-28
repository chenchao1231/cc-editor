import { deepClone, err, ok, type Result } from '@cc-editor/core';
import {
  AddDevicePairCommand,
  BatchCommand,
  CommandStack,
  UpdateObjectMetaCommand,
  validateAddDeviceInput,
  type AddDeviceInput,
  type Command
} from '@cc-editor/editor-core';
import { validateProjectDetailed, type ProjectDocument } from '@cc-editor/project-model';

export interface EditorScriptResult {
  commandCount: number;
  logs: string[];
}

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const value of Object.values(obj as Record<string, unknown>)) {
      deepFreeze(value);
    }
  }
  return obj;
}

/**
 * Executes an Editor Script with 3-layer safety:
 * 1. ctx.project is a deep-cloned, recursively frozen READ-ONLY snapshot.
 * 2. ctx.addDevice validates every required field (no missing x/z, no invalid floorId fallback).
 * 3. Before committing to the real document, the entire batch executes on a working copy and
 *    passes full validateProjectDetailed() — any single invalid result aborts the whole batch!
 */
export function runEditorScript(
  code: string,
  doc: ProjectDocument,
  commandStack: CommandStack,
  scriptName = 'EditorScript'
): Result<EditorScriptResult, string> {
  if (commandStack.isPreviewLocked()) {
    return err(`[${scriptName}] 预览模式下禁止执行编辑器脚本`);
  }

  const readOnlySnapshot = deepFreeze(deepClone(doc));
  const pendingCommands: Command[] = [];
  const logs: string[] = [];

  const ctx = {
    project: readOnlySnapshot,
    addDevice(input: AddDeviceInput) {
      validateAddDeviceInput(readOnlySnapshot, input);
      pendingCommands.push(new AddDevicePairCommand(readOnlySnapshot, input));
    },
    updateDeviceName(objectId: string, name: string) {
      if (!name || typeof name !== 'string' || !name.trim()) {
        throw new Error(`updateDeviceName (${String(objectId)}) 需要非空字符串 name`);
      }
      const target = readOnlySnapshot.objects3D.find((o) => o.id === objectId);
      if (!target) {
        logs.push(`[warn] 未找到设备对象: ${objectId}`);
        return;
      }
      pendingCommands.push(
        new UpdateObjectMetaCommand(
          objectId,
          { name: target.name, floorId: target.floorId, transform: target.transform },
          { name, floorId: target.floorId }
        )
      );
    },
    log(msg: string) {
      logs.push(String(msg));
    }
  };

  try {
    // eslint-disable-next-line no-new-func
    const fn = new Function('ctx', `'use strict';\n${code}\n`);
    fn(ctx);
  } catch (e) {
    return err(`[${scriptName}] 脚本执行异常（已阻止任何写入）: ${e instanceof Error ? e.message : String(e)}`);
  }

  if (pendingCommands.length > 0) {
    const batch = new BatchCommand(`脚本: ${scriptName} (${pendingCommands.length} 项)`, pendingCommands);

    // Pre-flight validation on an isolated working copy BEFORE mutating the real project!
    const workingCopy = deepClone(doc);
    try {
      batch.execute(workingCopy);
    } catch (e) {
      return err(`[${scriptName}] 批量校验执行失败（整批未提交）: ${e instanceof Error ? e.message : String(e)}`);
    }
    const check = validateProjectDetailed(workingCopy);
    if (!check.ok) {
      const detail = check.error.map((i) => `${i.path}: ${i.message}`).join('; ');
      return err(`[${scriptName}] 工程校验未通过（整批未提交）: ${detail}`);
    }

    try {
      commandStack.execute(doc, batch);
    } catch (e) {
      return err(`[${scriptName}] 命令提交失败并已整组回滚: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return ok({ commandCount: pendingCommands.length, logs });
}

export interface RuntimeScriptContext {
  setTemporaryTint(businessId: string, colorHex: string, emissiveIntensity?: number): void;
  clearTemporaryTint(businessId: string): void;
  setEffectParam(effectId: string, key: string, value: string | number | boolean): void;
  getRawObject3D?(businessId: string): unknown;
  log(msg: string): void;
}

export interface RuntimeScriptHooks {
  onInit?: (rt: RuntimeScriptContext) => void;
  onLoaded?: (rt: RuntimeScriptContext) => void;
  onClick?: (
    rt: RuntimeScriptContext,
    event: { businessId: string; objectId: string; floorId: string; source: '2d' | '3d' }
  ) => void;
  onAlarm?: (
    rt: RuntimeScriptContext,
    event: { businessId: string; active: boolean; level: string; message?: string }
  ) => void;
  onFloorChanged?: (rt: RuntimeScriptContext, floorId: string) => void;
  onUpdate?: (rt: RuntimeScriptContext, dt: number) => void;
  onDestroy?: (rt: RuntimeScriptContext) => void;
}

export class RuntimeScriptRunner {
  private hooks: RuntimeScriptHooks | null = null;
  private context: RuntimeScriptContext | null = null;
  private scriptName = '';
  private readonly onError: (msg: string) => void;

  constructor(onError: (msg: string) => void) {
    this.onError = onError;
  }

  public start(code: string, context: RuntimeScriptContext, scriptName = 'RuntimeScript'): Result<void, string> {
    this.stop();
    this.context = context;
    this.scriptName = scriptName;

    const transformed = code.replace(/\bexport\s+default\s+/, 'return ');
    try {
      // eslint-disable-next-line no-new-func
      const factory = new Function(`'use strict';\n${transformed}\n`);
      const exported = factory() as RuntimeScriptHooks | undefined;
      if (!exported || typeof exported !== 'object') {
        return err(`[${scriptName}] 运行时脚本必须导出钩子对象 (export default { ... })`);
      }
      this.hooks = exported;
      this.invoke('onInit', (rt) => this.hooks?.onInit?.(rt));
      this.invoke('onLoaded', (rt) => this.hooks?.onLoaded?.(rt));
      return ok(undefined);
    } catch (e) {
      const msg = `[${scriptName}] 编译/启动异常: ${e instanceof Error ? e.message : String(e)}`;
      this.onError(msg);
      return err(msg);
    }
  }

  public emitClick(event: { businessId: string; objectId: string; floorId: string; source: '2d' | '3d' }): void {
    this.invoke('onClick', (rt) => this.hooks?.onClick?.(rt, event), event.businessId);
  }

  public emitAlarm(event: { businessId: string; active: boolean; level: string; message?: string }): void {
    this.invoke('onAlarm', (rt) => this.hooks?.onAlarm?.(rt, event), event.businessId);
  }

  public emitFloorChanged(floorId: string): void {
    this.invoke('onFloorChanged', (rt) => this.hooks?.onFloorChanged?.(rt, floorId));
  }

  public emitUpdate(dt: number): void {
    if (!this.hooks?.onUpdate || !this.context) return;
    this.invoke('onUpdate', (rt) => this.hooks?.onUpdate?.(rt, dt));
  }

  public stop(): void {
    if (this.hooks && this.context) {
      this.invoke('onDestroy', (rt) => this.hooks?.onDestroy?.(rt));
    }
    this.hooks = null;
    this.context = null;
  }

  public isRunning(): boolean {
    return this.hooks !== null;
  }

  private invoke(hookName: string, fn: (rt: RuntimeScriptContext) => void, targetBusinessId?: string): void {
    if (!this.context) return;
    try {
      fn(this.context);
    } catch (e) {
      const target = targetBusinessId ? ` [设备=${targetBusinessId}]` : '';
      this.onError(
        `[${this.scriptName}] ${hookName}${target} 执行异常: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }
}
