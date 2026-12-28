import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import {
  deepClone,
  detectWebGLCapability,
  type Transform3D,
  type WebGLCapabilityReport
} from '@cc-editor/core';
import type {
  FloorDefinition,
  ProjectDocument,
  SceneObject3D,
  ShaderEffectSpec
} from '@cc-editor/project-model';
import {
  createRippleMaterial,
  updateRippleUniform,
  validateGlslProgram
} from './shaders/alarm-ripple';

export interface RenderStats3D {
  fps: number;
  avgFrameTimeMs: number;
  p95FrameTimeMs: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  programs: number;
  deviceCount: number;
  activeRippleCount: number;
  glbStatus: 'idle' | 'loaded' | 'fallback';
  glbLoadTimeMs: number | null;
  glbError: string | null;
  lastShaderError: string | null;
  capability: WebGLCapabilityReport;
  firstFrameMs: number | null;
  sceneReadyMs: number | null;
  dracoDecoderPath: string;
}

export interface Scene3DEngineCallbacks {
  onSelectObject?: (objectId: string | null) => void;
  onTransformCommit?: (objectId: string, before: Transform3D, after: Transform3D) => void;
  onShaderError?: (effectId: string, error: string | null) => void;
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

interface DeviceVisualEntry {
  objectId: string;
  businessId: string;
  floorId: string;
  group: THREE.Group;
  modelMeshes: THREE.Mesh[];
  designMaterial: THREE.MeshStandardMaterial;
  tempOverrideMaterial: THREE.MeshStandardMaterial | null;
  selectionRing: THREE.Mesh;
  rippleMesh: THREE.Mesh | null;
  baseColor: THREE.Color;
}

export class Scene3DEngine {
  private readonly container: HTMLElement;
  private readonly callbacks: Scene3DEngineCallbacks;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly orbit: OrbitControls;
  private readonly transform: TransformControls;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly capability: WebGLCapabilityReport;

  private readonly floorGroups = new Map<string, THREE.Group>();
  private readonly deviceEntries = new Map<string, DeviceVisualEntry>();
  private readonly businessIdToObjectId = new Map<string, string>();

  private activeEffectSpec: ShaderEffectSpec | null = null;
  private effectRuntimeOverrides = new Map<string, string | number | boolean>();
  private rippleGeometry: THREE.PlaneGeometry;
  private selectionRingGeometry: THREE.RingGeometry;
  private cachedGlbTemplate: THREE.Group | null = null;
  private glbStatus: 'idle' | 'loaded' | 'fallback' = 'idle';
  private glbLoadTimeMs: number | null = null;
  private glbError: string | null = null;
  private lastShaderError: string | null = null;

  private selectedObjectId: string | null = null;
  private activeFloorFilter: string = 'all';
  private transformMode: 'translate' | 'rotate' | 'scale' = 'translate';
  private draggingTransform = false;
  private dragStartTransform: Transform3D | null = null;
  private pointerDownPos = { x: 0, y: 0 };

  private cameraLerp: {
    startPos: THREE.Vector3;
    endPos: THREE.Vector3;
    startTarget: THREE.Vector3;
    endTarget: THREE.Vector3;
    elapsed: number;
    duration: number;
  } | null = null;

  private rafId: number | null = null;
  private disposed = false;
  private readonly startTime = performance.now();
  private lastFrameTime = performance.now();
  private firstFrameMs: number | null = null;
  private sceneReadyMs: number | null = null;
  private dracoDecoderPath = './decoders/draco/gltf/';
  private dracoLoader: DRACOLoader | null = null;
  private frameSamples: number[] = [];
  private resizeObserver: ResizeObserver;
  private clockElapsed = 0;
  private onUpdateHook: ((dt: number) => void) | null = null;
  private transformEnabled = true;

  private readonly handlePointerDownBound = (e: PointerEvent) => this.onPointerDown(e);
  private readonly handlePointerUpBound = (e: PointerEvent) => this.onPointerUp(e);

  constructor(container: HTMLElement, callbacks: Scene3DEngineCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
    this.capability = detectWebGLCapability();

    if (!this.capability.webgl2Supported && !this.capability.webgl1Supported) {
      throw new Error(`无法初始化 3D 视口：当前环境不支持 WebGL (${this.capability.error ?? 'unknown'})`);
    }

    const width = Math.max(container.clientWidth, 320);
    const height = Math.max(container.clientHeight, 240);

    this.scene.background = new THREE.Color('#0b1120');
    this.scene.fog = new THREE.Fog('#0b1120', 32, 72);

    this.camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 200);
    this.camera.position.set(13, 12, 15);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'default' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;

    container.appendChild(this.renderer.domElement);

    // Lighting rig (environment + key + rim)
    const hemi = new THREE.HemisphereLight('#dbeafe', '#0f172a', 0.95);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight('#f8fafc', 1.45);
    dir.position.set(12, 22, 10);
    dir.castShadow = true;
    dir.shadow.mapSize.set(1024, 1024);
    dir.shadow.camera.near = 2;
    dir.shadow.camera.far = 60;
    const s = 14;
    dir.shadow.camera.left = -s;
    dir.shadow.camera.right = s;
    dir.shadow.camera.top = s;
    dir.shadow.camera.bottom = -s;
    this.scene.add(dir);

    const rim = new THREE.DirectionalLight('#38bdf8', 0.55);
    rim.position.set(-14, 8, -12);
    this.scene.add(rim);

    // Shared helper geometries
    this.rippleGeometry = new THREE.PlaneGeometry(3.2, 3.2);
    this.rippleGeometry.rotateX(-Math.PI / 2);
    this.selectionRingGeometry = new THREE.RingGeometry(0.85, 1.05, 32);
    this.selectionRingGeometry.rotateX(-Math.PI / 2);

    // Controls
    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.target.set(0, 2.2, 0);
    this.orbit.update();

    this.transform = new TransformControls(this.camera, this.renderer.domElement);
    this.transform.setMode(this.transformMode);
    this.transform.setSize(0.75);
    this.scene.add(this.transform.getHelper());

    this.transform.addEventListener('dragging-changed', (event) => {
      const dragging = Boolean(event.value);
      this.orbit.enabled = !dragging;
      this.draggingTransform = dragging;
      const attached = this.transform.object;
      if (dragging && attached) {
        const objId = attached.userData.objectId as string | undefined;
        if (objId) {
          this.dragStartTransform = this.readGroupTransform(attached);
        }
      } else if (!dragging && attached && this.dragStartTransform) {
        const objId = attached.userData.objectId as string | undefined;
        if (objId) {
          const after = this.readGroupTransform(attached);
          this.callbacks.onTransformCommit?.(objId, this.dragStartTransform, after);
        }
        this.dragStartTransform = null;
      }
    });

    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDownBound);
    this.renderer.domElement.addEventListener('pointerup', this.handlePointerUpBound);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);

    this.startLoop();
  }

  public setOnUpdateHook(hook: ((dt: number) => void) | null): void {
    this.onUpdateHook = hook;
  }

  public setTransformEnabled(enabled: boolean): void {
    this.transformEnabled = enabled;
    if (!enabled) {
      this.transform.detach();
    } else if (this.selectedObjectId) {
      const entry = this.deviceEntries.get(this.selectedObjectId);
      if (entry && entry.group.visible) {
        this.transform.attach(entry.group);
      }
    }
  }

  public setTransformMode(mode: 'translate' | 'rotate' | 'scale'): void {
    this.transformMode = mode;
    this.transform.setMode(mode);
  }

  public async preloadGenericGlb(url = './assets/models/device-generic.glb'): Promise<void> {
    if (this.cachedGlbTemplate || this.glbStatus === 'loaded') return;
    const t0 = performance.now();
    const loader = new GLTFLoader();
    if (!this.dracoLoader) {
      this.dracoLoader = new DRACOLoader();
      this.dracoLoader.setDecoderPath(this.dracoDecoderPath);
    }
    loader.setDRACOLoader(this.dracoLoader);
    try {
      const gltf = await loader.loadAsync(url);
      this.cachedGlbTemplate = gltf.scene;
      this.glbStatus = 'loaded';
      this.glbLoadTimeMs = Number((performance.now() - t0).toFixed(2));
      this.glbError = null;
      this.callbacks.onLog?.('info', `本地 GLB 模型加载成功: ${url} (${this.glbLoadTimeMs}ms, Draco 解码器已注册)`);
    } catch (e) {
      this.glbStatus = 'fallback';
      this.glbLoadTimeMs = Number((performance.now() - t0).toFixed(2));
      this.glbError = e instanceof Error ? e.message : String(e);
      this.callbacks.onLog?.('warn', `GLB 加载回退为程序化几何体 (${url}): ${this.glbError}`);
    }
  }

  public markSceneReady(): void {
    if (this.sceneReadyMs === null) {
      this.sceneReadyMs = Number((performance.now() - this.startTime).toFixed(2));
    }
  }

  /**
   * Fully tears down and recreates all floor & device Three.js objects from the clean design snapshot.
   * Guarantees even direct raw Object3D mutations made by runtime scripts (e.g. child.visible = false,
   * ad-hoc meshes, userData tweaks) are completely reverted when exiting Preview mode!
   */
  public rebuildFromProject(doc: ProjectDocument): void {
    this.transform.detach();
    this.clearAllTemporaryState();
    for (const entry of this.deviceEntries.values()) {
      entry.group.parent?.remove(entry.group);
      this.disposeDeviceEntry(entry);
    }
    this.deviceEntries.clear();
    this.businessIdToObjectId.clear();

    for (const grp of this.floorGroups.values()) {
      this.scene.remove(grp);
      this.disposeObject3D(grp);
    }
    this.floorGroups.clear();

    this.syncProject(doc);
  }

  public syncProject(doc: ProjectDocument): void {
    // Store primary GLSL effect spec
    const shaderEffect = doc.effects.find((e) => e.type === 'custom-glsl') ?? null;
    if (shaderEffect) {
      this.applyEffectSpec(shaderEffect);
    }

    // 1. Sync floor groups
    const activeFloorIds = new Set(doc.floors.map((f) => f.id));
    for (const [fid, grp] of this.floorGroups.entries()) {
      if (!activeFloorIds.has(fid)) {
        this.scene.remove(grp);
        this.disposeObject3D(grp);
        this.floorGroups.delete(fid);
      }
    }

    for (const floor of doc.floors) {
      if (!this.floorGroups.has(floor.id)) {
        const grp = this.createFloorVisual(floor);
        this.floorGroups.set(floor.id, grp);
        this.scene.add(grp);
      }
    }

    // 2. Sync devices
    const nextIds = new Set(doc.objects3D.map((o) => o.id));
    for (const [objId, entry] of this.deviceEntries.entries()) {
      if (!nextIds.has(objId)) {
        if (this.transform.object === entry.group) {
          this.transform.detach();
        }
        entry.group.parent?.remove(entry.group);
        this.disposeDeviceEntry(entry);
        this.deviceEntries.delete(objId);
      }
    }

    this.businessIdToObjectId.clear();
    for (const obj of doc.objects3D) {
      this.businessIdToObjectId.set(obj.businessId, obj.id);
      const existing = this.deviceEntries.get(obj.id);
      if (!existing) {
        const created = this.createDeviceEntry(obj);
        this.deviceEntries.set(obj.id, created);
        const fGroup = this.floorGroups.get(obj.floorId) ?? this.scene;
        fGroup.add(created.group);
      } else {
        // Re-parent if floor changed
        const targetParent = this.floorGroups.get(obj.floorId) ?? this.scene;
        if (existing.floorId !== obj.floorId) {
          existing.group.parent?.remove(existing.group);
          targetParent.add(existing.group);
          existing.floorId = obj.floorId;
        }
        this.updateDeviceEntry(existing, obj);
      }
    }

    this.applyFloorFilter(this.activeFloorFilter);
    this.updateSelectionVisual();
  }

  public applyFloorFilter(floorFilter: string): void {
    this.activeFloorFilter = floorFilter;
    for (const [fid, grp] of this.floorGroups.entries()) {
      const visible = floorFilter === 'all' || fid === floorFilter;
      grp.visible = visible;
    }

    // Detach transform if selected object became hidden
    if (this.selectedObjectId) {
      const entry = this.deviceEntries.get(this.selectedObjectId);
      if (entry && (floorFilter === 'all' || entry.floorId === floorFilter) && this.transformEnabled) {
        this.transform.attach(entry.group);
      } else {
        this.transform.detach();
      }
    }
  }

  public setSelectedObject(objectId: string | null): void {
    this.selectedObjectId = objectId;
    this.updateSelectionVisual();
  }

  public focusObject(objectId: string, duration = 0.45): void {
    const entry = this.deviceEntries.get(objectId);
    if (!entry) return;
    const worldPos = new THREE.Vector3();
    entry.group.getWorldPosition(worldPos);
    const offset = new THREE.Vector3(5.8, 5.2, 6.8);
    this.cameraLerp = {
      startPos: this.camera.position.clone(),
      endPos: worldPos.clone().add(offset),
      startTarget: this.orbit.target.clone(),
      endTarget: worldPos.clone(),
      elapsed: 0,
      duration
    };
  }

  public resetCamera(pos: [number, number, number] = [13, 12, 15], target: [number, number, number] = [0, 2.2, 0]): void {
    this.cameraLerp = {
      startPos: this.camera.position.clone(),
      endPos: new THREE.Vector3(...pos),
      startTarget: this.orbit.target.clone(),
      endTarget: new THREE.Vector3(...target),
      elapsed: 0,
      duration: 0.4
    };
  }

  /**
   * Temporary runtime tint (isolated cloned material).
   * NEVER mutates the design material saved in ProjectDocument.
   */
  public setTemporaryTint(businessId: string, colorHex: string, emissiveIntensity = 0.65): void {
    const objId = this.businessIdToObjectId.get(businessId);
    if (!objId) return;
    const entry = this.deviceEntries.get(objId);
    if (!entry) return;

    if (!entry.tempOverrideMaterial) {
      entry.tempOverrideMaterial = entry.designMaterial.clone();
      for (const mesh of entry.modelMeshes) {
        mesh.material = entry.tempOverrideMaterial;
      }
    }
    entry.tempOverrideMaterial.color.set(colorHex);
    entry.tempOverrideMaterial.emissive.set(colorHex);
    entry.tempOverrideMaterial.emissiveIntensity = emissiveIntensity;
  }

  public clearTemporaryTint(businessId: string): void {
    const objId = this.businessIdToObjectId.get(businessId);
    if (!objId) return;
    const entry = this.deviceEntries.get(objId);
    if (!entry || !entry.tempOverrideMaterial) return;

    for (const mesh of entry.modelMeshes) {
      mesh.material = entry.designMaterial;
    }
    entry.tempOverrideMaterial.dispose();
    entry.tempOverrideMaterial = null;
  }

  /**
   * Attaches/removes a custom GLSL ripple ring on a specific device (temporary runtime visual).
   */
  public setAlarmRipple(businessId: string, active: boolean, colorOverride?: string): void {
    const objId = this.businessIdToObjectId.get(businessId);
    if (!objId) return;
    const entry = this.deviceEntries.get(objId);
    if (!entry) return;

    if (active && this.activeEffectSpec && this.activeEffectSpec.enabled && !this.lastShaderError) {
      if (!entry.rippleMesh) {
        const mat = createRippleMaterial(this.activeEffectSpec);
        // Re-apply runtime overrides
        for (const [k, v] of this.effectRuntimeOverrides.entries()) {
          updateRippleUniform(mat, k, v);
        }
        const mesh = new THREE.Mesh(this.rippleGeometry, mat);
        mesh.position.set(0, -0.54, 0);
        mesh.userData.isTempEffect = true;
        entry.group.add(mesh);
        entry.rippleMesh = mesh;
      }
      if (colorOverride && entry.rippleMesh.material instanceof THREE.ShaderMaterial) {
        updateRippleUniform(entry.rippleMesh.material, 'uColor', colorOverride);
      }
    } else if (!active && entry.rippleMesh) {
      entry.group.remove(entry.rippleMesh);
      if (entry.rippleMesh.material instanceof THREE.Material) {
        entry.rippleMesh.material.dispose();
      }
      entry.rippleMesh = null;
    }
  }

  /**
   * Clears ALL temporary runtime overrides (tints + GLSL ripples + runtime uniform overrides).
   * Called on alarm clear or when exiting Preview mode.
   */
  public clearAllTemporaryState(): void {
    this.effectRuntimeOverrides.clear();
    for (const entry of this.deviceEntries.values()) {
      if (entry.tempOverrideMaterial) {
        for (const mesh of entry.modelMeshes) {
          mesh.material = entry.designMaterial;
        }
        entry.tempOverrideMaterial.dispose();
        entry.tempOverrideMaterial = null;
      }
      if (entry.rippleMesh) {
        entry.group.remove(entry.rippleMesh);
        if (entry.rippleMesh.material instanceof THREE.Material) {
          entry.rippleMesh.material.dispose();
        }
        entry.rippleMesh = null;
      }
    }
  }

  public setEffectParamRuntime(effectId: string, key: string, value: string | number | boolean): void {
    if (!this.activeEffectSpec || this.activeEffectSpec.id !== effectId) return;
    this.effectRuntimeOverrides.set(key, value);
    for (const entry of this.deviceEntries.values()) {
      if (entry.rippleMesh && entry.rippleMesh.material instanceof THREE.ShaderMaterial) {
        updateRippleUniform(entry.rippleMesh.material, key, value);
      }
    }
  }

  public applyEffectSpec(effect: ShaderEffectSpec): { ok: boolean; error?: string } {
    const gl = this.renderer.getContext();
    const check = validateGlslProgram(gl, effect.vertexShader, effect.fragmentShader);
    if (!check.ok) {
      this.lastShaderError = check.error ?? 'GLSL compile error';
      this.callbacks.onShaderError?.(effect.id, this.lastShaderError);
      this.callbacks.onLog?.('error', `GLSL 编译失败 (${effect.name}): ${this.lastShaderError}`);
      return check;
    }

    this.lastShaderError = null;
    this.activeEffectSpec = deepClone(effect);
    this.callbacks.onShaderError?.(effect.id, null);

    // Hot-update any active ripple meshes cleanly
    for (const entry of this.deviceEntries.values()) {
      if (entry.rippleMesh) {
        const oldMat = entry.rippleMesh.material;
        const newMat = createRippleMaterial(this.activeEffectSpec);
        for (const [k, v] of this.effectRuntimeOverrides.entries()) {
          updateRippleUniform(newMat, k, v);
        }
        entry.rippleMesh.material = newMat;
        if (oldMat instanceof THREE.Material) oldMat.dispose();
      }
    }
    return { ok: true };
  }

  /**
   * Exposes raw Three.js object for power-user runtime scripts (documented non-undoable escape hatch).
   */
  public getRawObjectByBusinessId(businessId: string): THREE.Object3D | null {
    const objId = this.businessIdToObjectId.get(businessId);
    if (!objId) return null;
    return this.deviceEntries.get(objId)?.group ?? null;
  }

  public getRenderStats(): RenderStats3D {
    const sorted = [...this.frameSamples].sort((a, b) => a - b);
    const avg = sorted.length > 0 ? sorted.reduce((s, v) => s + v, 0) / sorted.length : 0;
    const p95 = sorted.length > 0 ? sorted[Math.floor(sorted.length * 0.95)] ?? sorted[sorted.length - 1]! : 0;
    let activeRipples = 0;
    for (const entry of this.deviceEntries.values()) {
      if (entry.rippleMesh) activeRipples += 1;
    }

    return {
      fps: avg > 0 ? Number((1000 / avg).toFixed(1)) : 0,
      avgFrameTimeMs: Number(avg.toFixed(2)),
      p95FrameTimeMs: Number(p95.toFixed(2)),
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      programs: this.renderer.info.programs?.length ?? 0,
      deviceCount: this.deviceEntries.size,
      activeRippleCount: activeRipples,
      glbStatus: this.glbStatus,
      glbLoadTimeMs: this.glbLoadTimeMs,
      glbError: this.glbError,
      lastShaderError: this.lastShaderError,
      capability: this.capability,
      firstFrameMs: this.firstFrameMs,
      sceneReadyMs: this.sceneReadyMs,
      dracoDecoderPath: this.dracoDecoderPath
    };
  }

  public resize(): void {
    if (this.disposed) return;
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  public dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.clearAllTemporaryState();
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDownBound);
    this.renderer.domElement.removeEventListener('pointerup', this.handlePointerUpBound);
    this.transform.dispose();
    this.orbit.dispose();

    for (const entry of this.deviceEntries.values()) {
      this.disposeDeviceEntry(entry);
    }
    this.deviceEntries.clear();

    for (const grp of this.floorGroups.values()) {
      this.disposeObject3D(grp);
    }
    this.floorGroups.clear();

    this.rippleGeometry.dispose();
    this.selectionRingGeometry.dispose();
    this.dracoLoader?.dispose();
    this.dracoLoader = null;
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private createFloorVisual(floor: FloorDefinition): THREE.Group {
    const grp = new THREE.Group();
    grp.name = `floor:${floor.id}`;
    grp.userData.floorId = floor.id;

    // Translucent floor slab
    const slabGeo = new THREE.BoxGeometry(floor.widthMeters, 0.16, floor.depthMeters);
    const slabMat = new THREE.MeshStandardMaterial({
      color: floor.color,
      roughness: 0.85,
      metalness: 0.1,
      transparent: true,
      opacity: 0.78
    });
    const slab = new THREE.Mesh(slabGeo, slabMat);
    slab.position.set(0, floor.elevation - 0.08, 0);
    slab.receiveShadow = true;
    grp.add(slab);

    // Subtle perimeter border
    const edges = new THREE.EdgesGeometry(slabGeo);
    const edgeMat = new THREE.LineBasicMaterial({ color: floor.code === 'F2' ? '#60a5fa' : '#475569' });
    const wire = new THREE.LineSegments(edges, edgeMat);
    wire.position.copy(slab.position);
    grp.add(wire);

    // Floor grid
    const grid = new THREE.GridHelper(
      Math.max(floor.widthMeters, floor.depthMeters),
      16,
      floor.code === 'F2' ? '#3b82f6' : '#334155',
      '#1e293b'
    );
    grid.position.set(0, floor.elevation + 0.005, 0);
    grp.add(grid);

    // Floor label sprite using offline CanvasTexture
    const labelSprite = this.createTextSprite(`${floor.code} · y=${floor.elevation}m`, '#e2e8f0', '#0f172a');
    labelSprite.position.set(-floor.widthMeters / 2 + 1.8, floor.elevation + 0.65, -floor.depthMeters / 2 + 0.9);
    grp.add(labelSprite);

    return grp;
  }

  private createDeviceEntry(obj: SceneObject3D): DeviceVisualEntry {
    const group = new THREE.Group();
    group.name = `device:${obj.businessId}`;
    group.userData.objectId = obj.id;
    group.userData.businessId = obj.businessId;
    group.userData.floorId = obj.floorId;

    const designMaterial = new THREE.MeshStandardMaterial({
      color: obj.material.color,
      metalness: obj.material.metalness,
      roughness: obj.material.roughness,
      emissive: obj.material.emissive,
      emissiveIntensity: obj.material.emissiveIntensity,
      transparent: obj.material.opacity < 1,
      opacity: obj.material.opacity
    });

    const modelMeshes: THREE.Mesh[] = [];
    if (this.cachedGlbTemplate && obj.modelPath) {
      const cloned = this.cachedGlbTemplate.clone(true);
      cloned.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.material = designMaterial;
          child.castShadow = true;
          child.receiveShadow = true;
          child.userData.objectId = obj.id;
          modelMeshes.push(child);
        }
      });
      group.add(cloned);
    } else {
      const geo = this.createFallbackGeometry(obj.type);
      const mesh = new THREE.Mesh(geo, designMaterial);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.objectId = obj.id;
      modelMeshes.push(mesh);
      group.add(mesh);
    }

    // Tag sprite floating above device
    const tag = this.createTextSprite(obj.businessId, '#f8fafc', '#1e293b');
    tag.position.set(0, 1.35, 0);
    tag.scale.set(2.0, 0.5, 1);
    tag.userData.objectId = obj.id;
    group.add(tag);

    // Selection ring (never saved in ProjectDocument!)
    const ringMat = new THREE.MeshBasicMaterial({
      color: '#facc15',
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9
    });
    const selectionRing = new THREE.Mesh(this.selectionRingGeometry, ringMat);
    selectionRing.position.set(0, -0.52, 0);
    selectionRing.visible = false;
    group.add(selectionRing);

    const entry: DeviceVisualEntry = {
      objectId: obj.id,
      businessId: obj.businessId,
      floorId: obj.floorId,
      group,
      modelMeshes,
      designMaterial,
      tempOverrideMaterial: null,
      selectionRing,
      rippleMesh: null,
      baseColor: new THREE.Color(obj.material.color)
    };

    this.updateDeviceEntry(entry, obj);
    return entry;
  }

  private createFallbackGeometry(type: SceneObject3D['type']): THREE.BufferGeometry {
    switch (type) {
      case 'camera':
        return new THREE.ConeGeometry(0.55, 1.15, 6);
      case 'gate':
        return new THREE.BoxGeometry(1.1, 1.2, 0.6);
      case 'sensor':
        return new THREE.OctahedronGeometry(0.55, 0);
      default:
        return new THREE.CylinderGeometry(0.45, 0.55, 1.1, 16);
    }
  }

  private updateDeviceEntry(entry: DeviceVisualEntry, obj: SceneObject3D): void {
    entry.group.visible = obj.visible;
    entry.group.position.set(obj.transform.position.x, obj.transform.position.y, obj.transform.position.z);
    entry.group.rotation.set(obj.transform.rotation.x, obj.transform.rotation.y, obj.transform.rotation.z);
    entry.group.scale.set(obj.transform.scale.x, obj.transform.scale.y, obj.transform.scale.z);

    entry.designMaterial.color.set(obj.material.color);
    entry.designMaterial.metalness = obj.material.metalness;
    entry.designMaterial.roughness = obj.material.roughness;
    entry.designMaterial.emissive.set(obj.material.emissive);
    entry.designMaterial.emissiveIntensity = obj.material.emissiveIntensity;
    entry.designMaterial.opacity = obj.material.opacity;
    entry.designMaterial.transparent = obj.material.opacity < 1;
    entry.baseColor.set(obj.material.color);
  }

  private updateSelectionVisual(): void {
    for (const [id, entry] of this.deviceEntries.entries()) {
      entry.selectionRing.visible = id === this.selectedObjectId;
    }

    if (this.selectedObjectId && this.transformEnabled) {
      const entry = this.deviceEntries.get(this.selectedObjectId);
      if (entry && (this.activeFloorFilter === 'all' || entry.floorId === this.activeFloorFilter)) {
        this.transform.attach(entry.group);
      } else {
        this.transform.detach();
      }
    } else {
      this.transform.detach();
    }
  }

  private createTextSprite(text: string, fg: string, bg: string): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = bg;
    ctx.globalAlpha = 0.86;
    ctx.beginPath();
    ctx.roundRect(4, 8, 248, 48, 12);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.font = 'bold 26px system-ui, "Segoe UI", sans-serif';
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 128, 33);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(2.8, 0.7, 1);
    sprite.renderOrder = 10;
    return sprite;
  }

  private onPointerDown(event: PointerEvent): void {
    this.pointerDownPos = { x: event.clientX, y: event.clientY };
  }

  private onPointerUp(event: PointerEvent): void {
    if (this.draggingTransform) return;
    const dist = Math.hypot(event.clientX - this.pointerDownPos.x, event.clientY - this.pointerDownPos.y);
    if (dist > 5) return; // Ignore orbit drag releases

    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointer, this.camera);

    const pickables: THREE.Object3D[] = [];
    for (const entry of this.deviceEntries.values()) {
      const fGroup = this.floorGroups.get(entry.floorId);
      if (fGroup && !fGroup.visible) continue;
      if (!entry.group.visible) continue;
      pickables.push(...entry.modelMeshes);
    }

    const hits = this.raycaster.intersectObjects(pickables, false);
    const hitObjId = (hits[0]?.object.userData.objectId as string | undefined) ?? null;
    this.callbacks.onSelectObject?.(hitObjId);
  }

  private readGroupTransform(obj: THREE.Object3D): Transform3D {
    return {
      position: {
        x: Number(obj.position.x.toFixed(3)),
        y: Number(obj.position.y.toFixed(3)),
        z: Number(obj.position.z.toFixed(3))
      },
      rotation: {
        x: Number(obj.rotation.x.toFixed(4)),
        y: Number(obj.rotation.y.toFixed(4)),
        z: Number(obj.rotation.z.toFixed(4))
      },
      scale: {
        x: Number(obj.scale.x.toFixed(3)),
        y: Number(obj.scale.y.toFixed(3)),
        z: Number(obj.scale.z.toFixed(3))
      }
    };
  }

  private startLoop(): void {
    const tick = () => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(tick);

      const now = performance.now();
      const dtMs = now - this.lastFrameTime;
      const dt = Math.min(dtMs / 1000, 0.1);
      this.lastFrameTime = now;
      this.clockElapsed += dt;

      if (this.frameSamples.length >= 120) this.frameSamples.shift();
      if (dtMs > 0 && dtMs < 500) this.frameSamples.push(dtMs);

      // Update camera lerp
      if (this.cameraLerp) {
        this.cameraLerp.elapsed += dt;
        const t = Math.min(this.cameraLerp.elapsed / this.cameraLerp.duration, 1);
        const eased = 1 - Math.pow(1 - t, 3);
        this.camera.position.lerpVectors(this.cameraLerp.startPos, this.cameraLerp.endPos, eased);
        this.orbit.target.lerpVectors(this.cameraLerp.startTarget, this.cameraLerp.endTarget, eased);
        if (t >= 1) this.cameraLerp = null;
      }

      // Advance GLSL uniforms
      for (const entry of this.deviceEntries.values()) {
        if (entry.rippleMesh && entry.rippleMesh.material instanceof THREE.ShaderMaterial) {
          entry.rippleMesh.material.uniforms.uTime!.value = this.clockElapsed;
        }
      }

      this.onUpdateHook?.(dt);
      this.orbit.update();
      this.renderer.render(this.scene, this.camera);

      if (this.firstFrameMs === null) {
        this.firstFrameMs = Number((performance.now() - this.startTime).toFixed(2));
      }
    };
    tick();
  }

  private disposeDeviceEntry(entry: DeviceVisualEntry): void {
    if (entry.tempOverrideMaterial) {
      entry.tempOverrideMaterial.dispose();
      entry.tempOverrideMaterial = null;
    }
    if (entry.rippleMesh && entry.rippleMesh.material instanceof THREE.Material) {
      entry.rippleMesh.material.dispose();
      entry.rippleMesh = null;
    }
    for (const mesh of entry.modelMeshes) {
      mesh.geometry.dispose();
    }
    entry.designMaterial.dispose();
    if (entry.selectionRing.material instanceof THREE.Material) {
      entry.selectionRing.material.dispose();
    }
    entry.group.traverse((child) => {
      if (child instanceof THREE.Sprite) {
        child.material.map?.dispose();
        child.material.dispose();
      }
    });
  }

  private disposeObject3D(root: THREE.Object3D): void {
    root.traverse((child) => {
      if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose());
        } else {
          child.material.dispose();
        }
      } else if (child instanceof THREE.Sprite) {
        child.material.map?.dispose();
        child.material.dispose();
      }
    });
  }
}
