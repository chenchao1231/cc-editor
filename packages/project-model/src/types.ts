import type { Transform2D, Transform3D, Vec2 } from '@cc-editor/core';

export const PROJECT_FORMAT_VERSION = '0.1.0';
export const RUNTIME_API_VERSION = '0.1.0';
export const SCRIPT_API_VERSION = '0.1.0';

export type DeviceKind = 'camera' | 'gate' | 'sensor' | 'generic';

/**
 * Floor calibration maps 3D XZ (meters, Y up) <-> 2D canvas coordinates (pixels).
 */
export interface FloorDefinition {
  id: string;
  name: string;
  code: string;
  /** World Y elevation in meters */
  elevation: number;
  /** Floor slab dimensions in meters (width along X, depth along Z) */
  widthMeters: number;
  depthMeters: number;
  /** 2D canvas center origin in pixels */
  origin2D: Vec2;
  /** Pixels per meter for 2D floor plan projection */
  scalePxPerMeter: number;
  /** Rotation offset in degrees between 3D XZ and 2D XY */
  rotationDeg: number;
  color: string;
}

export interface MaterialDesignSpec {
  color: string;
  metalness: number;
  roughness: number;
  emissive: string;
  emissiveIntensity: number;
  opacity: number;
}

export interface SceneObject3D {
  id: string;
  name: string;
  type: DeviceKind;
  /** External business identifier (e.g., DEV-A) decoupled from internal project ID */
  businessId: string;
  floorId: string;
  parentId: string | null;
  assetId: string | null;
  assetVersion: string | null;
  /** Optional relative GLB/model path inside local static assets or .ccproject */
  modelPath: string | null;
  transform: Transform3D;
  material: MaterialDesignSpec;
  properties: Record<string, string | number | boolean>;
  visible: boolean;
}

export interface DisplayNode2D {
  id: string;
  name: string;
  type: DeviceKind;
  /** External business identifier matching SceneObject3D.businessId when linked */
  businessId: string;
  floorId: string;
  /** Direct reference to a 3D object ID if linked */
  linkedObjectId: string | null;
  transform: Transform2D;
  iconColor: string;
  label: string;
  visible: boolean;
}

export type ShaderParamType = 'color' | 'number' | 'boolean';

export interface ShaderParamDescriptor {
  key: string;
  label: string;
  type: ShaderParamType;
  value: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
}

export interface ShaderEffectSpec {
  id: string;
  name: string;
  type: 'custom-glsl';
  enabled: boolean;
  vertexShader: string;
  fragmentShader: string;
  params: ShaderParamDescriptor[];
}

export type ScriptKind = 'editor' | 'runtime';

export interface ScriptAsset {
  id: string;
  name: string;
  kind: ScriptKind;
  code: string;
  enabled: boolean;
  description?: string;
}

export interface LinkageRule {
  id: string;
  name: string;
  enabled: boolean;
  source: '2d' | '3d' | 'data';
  trigger: 'click' | 'move' | 'alarm';
  action: 'focus-3d' | 'focus-2d' | 'sync-position' | 'apply-alarm-effect';
  /** Whether moving 2D device syncs 3D position (and vice versa) */
  syncPosition: boolean;
}

export interface ProjectManifest {
  formatVersion: string;
  runtimeApiVersion: string;
  scriptApiVersion: string;
  /** Monotonically increasing revision assigned by persistence layer */
  revision: number;
  updatedAt: string;
  createdAt: string;
  author: string;
  /** Locked asset version map: assetId -> assetVersion */
  lockedAssets: Record<string, string>;
}

/**
 * Pure design-time project document.
 * NEVER store transient selection outlines, alarm highlights, or playback cursors here.
 */
export interface ProjectDocument {
  id: string;
  name: string;
  description: string;
  manifest: ProjectManifest;
  floors: FloorDefinition[];
  objects3D: SceneObject3D[];
  nodes2D: DisplayNode2D[];
  effects: ShaderEffectSpec[];
  scripts: ScriptAsset[];
  linkageRules: LinkageRule[];
  settings: {
    activeFloorId: string;
    syncPositionEnabled: boolean;
    positionSyncEpsilon: number;
    defaultCamera: {
      position: [number, number, number];
      target: [number, number, number];
    };
  };
}

/**
 * Converts 3D floor-local XZ coordinate (meters) to 2D canvas coordinate (pixels).
 */
export function worldXZToCanvas2D(floor: FloorDefinition, x: number, z: number): Vec2 {
  const rad = (floor.rotationDeg * Math.PI) / 180;
  const rx = x * Math.cos(rad) - z * Math.sin(rad);
  const ry = x * Math.sin(rad) + z * Math.cos(rad);
  return {
    x: floor.origin2D.x + rx * floor.scalePxPerMeter,
    y: floor.origin2D.y + ry * floor.scalePxPerMeter
  };
}

/**
 * Converts 2D canvas coordinate (pixels) back to 3D floor-local XZ coordinate (meters).
 */
export function canvas2DToWorldXZ(floor: FloorDefinition, px: number, py: number): { x: number; z: number } {
  const dx = (px - floor.origin2D.x) / floor.scalePxPerMeter;
  const dy = (py - floor.origin2D.y) / floor.scalePxPerMeter;
  const rad = (-floor.rotationDeg * Math.PI) / 180;
  return {
    x: dx * Math.cos(rad) - dy * Math.sin(rad),
    z: dx * Math.sin(rad) + dy * Math.cos(rad)
  };
}
