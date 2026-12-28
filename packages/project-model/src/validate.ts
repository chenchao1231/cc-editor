import { err, ok, type Result } from '@cc-editor/core';
import { PROJECT_FORMAT_VERSION, type ProjectDocument } from './types';

export interface ValidationIssue {
  level: 'error' | 'warning';
  path: string;
  message: string;
}

export interface ValidatedProjectResult {
  project: ProjectDocument;
  warnings: ValidationIssue[];
}

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10));
  const pb = b.split('.').map((n) => Number.parseInt(n, 10));
  for (let i = 0; i < 3; i++) {
    const va = Number.isFinite(pa[i]) ? pa[i]! : 0;
    const vb = Number.isFinite(pb[i]) ? pb[i]! : 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

function isFiniteVec3(v: unknown): boolean {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.x === 'number' && Number.isFinite(o.x) &&
    typeof o.y === 'number' && Number.isFinite(o.y) &&
    typeof o.z === 'number' && Number.isFinite(o.z)
  );
}

export function validateProject(doc: unknown): Result<ProjectDocument, ValidationIssue[]> {
  const detailed = validateProjectDetailed(doc);
  if (!detailed.ok) return detailed;
  return ok(detailed.value.project);
}

export function validateProjectDetailed(doc: unknown): Result<ValidatedProjectResult, ValidationIssue[]> {
  const issues: ValidationIssue[] = [];
  if (!doc || typeof doc !== 'object') {
    return err([{ level: 'error', path: '$', message: 'Project document must be an object' }]);
  }

  const p = doc as Partial<ProjectDocument>;
  if (!p.id || typeof p.id !== 'string') {
    issues.push({ level: 'error', path: 'id', message: 'Missing string id' });
  }
  if (!p.name || typeof p.name !== 'string') {
    issues.push({ level: 'error', path: 'name', message: 'Missing string name' });
  }

  if (!p.manifest || typeof p.manifest !== 'object') {
    issues.push({ level: 'error', path: 'manifest', message: 'Missing manifest' });
  } else {
    const fmt = p.manifest.formatVersion;
    if (!fmt || typeof fmt !== 'string') {
      issues.push({ level: 'error', path: 'manifest.formatVersion', message: 'Missing formatVersion' });
    } else if (compareSemver(fmt, PROJECT_FORMAT_VERSION) > 0) {
      issues.push({
        level: 'error',
        path: 'manifest.formatVersion',
        message: `Unsupported newer formatVersion '${fmt}' (current supported: '${PROJECT_FORMAT_VERSION}')`
      });
    } else if (fmt !== PROJECT_FORMAT_VERSION) {
      issues.push({
        level: 'warning',
        path: 'manifest.formatVersion',
        message: `Older formatVersion '${fmt}' differs from current '${PROJECT_FORMAT_VERSION}'`
      });
    }
    if (typeof p.manifest.revision !== 'number' || !Number.isInteger(p.manifest.revision) || p.manifest.revision < 1) {
      issues.push({ level: 'error', path: 'manifest.revision', message: 'manifest.revision must be a positive integer' });
    }
  }

  if (!Array.isArray(p.floors) || p.floors.length === 0) {
    issues.push({ level: 'error', path: 'floors', message: 'Project must define at least one floor' });
  }

  const floorIds = new Set<string>();
  for (const [i, floor] of (Array.isArray(p.floors) ? p.floors : []).entries()) {
    if (!floor || typeof floor.id !== 'string' || !floor.id) {
      issues.push({ level: 'error', path: `floors[${i}].id`, message: 'Missing floor id' });
      continue;
    }
    if (floorIds.has(floor.id)) {
      issues.push({ level: 'error', path: `floors[${i}].id`, message: `Duplicate floor id: ${floor.id}` });
    }
    floorIds.add(floor.id);
    if (typeof floor.elevation !== 'number' || !Number.isFinite(floor.elevation)) {
      issues.push({ level: 'error', path: `floors[${i}].elevation`, message: 'elevation must be a finite number' });
    }
    if (typeof floor.scalePxPerMeter !== 'number' || floor.scalePxPerMeter <= 0) {
      issues.push({ level: 'error', path: `floors[${i}].scalePxPerMeter`, message: 'scalePxPerMeter must be > 0' });
    }
  }

  if (!Array.isArray(p.objects3D)) {
    issues.push({ level: 'error', path: 'objects3D', message: 'objects3D must be an array' });
  }
  const objIds = new Set<string>();
  for (const [i, obj] of (Array.isArray(p.objects3D) ? p.objects3D : []).entries()) {
    if (!obj || typeof obj.id !== 'string' || !obj.id) {
      issues.push({ level: 'error', path: `objects3D[${i}].id`, message: 'Missing object id' });
      continue;
    }
    if (objIds.has(obj.id)) {
      issues.push({ level: 'error', path: `objects3D[${i}].id`, message: `Duplicate object id: ${obj.id}` });
    }
    objIds.add(obj.id);
    if (!floorIds.has(obj.floorId)) {
      issues.push({ level: 'error', path: `objects3D[${i}].floorId`, message: `Unknown floorId: ${obj.floorId}` });
    }
    if (!obj.transform || !isFiniteVec3(obj.transform.position)) {
      issues.push({ level: 'error', path: `objects3D[${i}].transform.position`, message: 'Invalid 3D position vector' });
    }
    if (!obj.material || typeof obj.material.color !== 'string') {
      issues.push({ level: 'error', path: `objects3D[${i}].material`, message: 'Missing material specification' });
    }
  }

  if (!Array.isArray(p.nodes2D)) {
    issues.push({ level: 'error', path: 'nodes2D', message: 'nodes2D must be an array' });
  }
  const nodeIds = new Set<string>();
  for (const [i, node] of (Array.isArray(p.nodes2D) ? p.nodes2D : []).entries()) {
    if (!node || typeof node.id !== 'string' || !node.id) {
      issues.push({ level: 'error', path: `nodes2D[${i}].id`, message: 'Missing node id' });
      continue;
    }
    if (nodeIds.has(node.id)) {
      issues.push({ level: 'error', path: `nodes2D[${i}].id`, message: `Duplicate node id: ${node.id}` });
    }
    nodeIds.add(node.id);
    if (!floorIds.has(node.floorId)) {
      issues.push({ level: 'error', path: `nodes2D[${i}].floorId`, message: `Unknown floorId: ${node.floorId}` });
    }
    if (node.linkedObjectId && !objIds.has(node.linkedObjectId)) {
      issues.push({
        level: 'warning',
        path: `nodes2D[${i}].linkedObjectId`,
        message: `Linked 3D object not found: ${node.linkedObjectId}`
      });
    }
    if (!node.transform || typeof node.transform.x !== 'number' || typeof node.transform.y !== 'number') {
      issues.push({ level: 'error', path: `nodes2D[${i}].transform`, message: 'Invalid 2D transform' });
    }
  }

  if (!Array.isArray(p.effects)) {
    issues.push({ level: 'error', path: 'effects', message: 'effects must be an array' });
  }
  if (!Array.isArray(p.scripts)) {
    issues.push({ level: 'error', path: 'scripts', message: 'scripts must be an array' });
  }
  if (!Array.isArray(p.linkageRules)) {
    issues.push({ level: 'error', path: 'linkageRules', message: 'linkageRules must be an array' });
  }

  // Strict settings check (prevents runtime TypeError on import!)
  if (!p.settings || typeof p.settings !== 'object') {
    issues.push({ level: 'error', path: 'settings', message: 'Missing required settings object' });
  } else {
    if (typeof p.settings.activeFloorId !== 'string' || !floorIds.has(p.settings.activeFloorId)) {
      issues.push({
        level: 'error',
        path: 'settings.activeFloorId',
        message: 'settings.activeFloorId must reference a valid floor id'
      });
    }
    if (typeof p.settings.syncPositionEnabled !== 'boolean') {
      issues.push({
        level: 'error',
        path: 'settings.syncPositionEnabled',
        message: 'settings.syncPositionEnabled must be boolean'
      });
    }
    if (typeof p.settings.positionSyncEpsilon !== 'number' || p.settings.positionSyncEpsilon <= 0) {
      issues.push({
        level: 'error',
        path: 'settings.positionSyncEpsilon',
        message: 'settings.positionSyncEpsilon must be a positive number'
      });
    }
    const cam = p.settings.defaultCamera;
    if (
      !cam ||
      !Array.isArray(cam.position) || cam.position.length !== 3 ||
      !Array.isArray(cam.target) || cam.target.length !== 3
    ) {
      issues.push({
        level: 'error',
        path: 'settings.defaultCamera',
        message: 'settings.defaultCamera must specify position[3] and target[3]'
      });
    }
  }

  const errors = issues.filter((i) => i.level === 'error');
  const warnings = issues.filter((i) => i.level === 'warning');
  if (errors.length > 0) {
    return err(issues);
  }
  return ok({ project: doc as ProjectDocument, warnings });
}

export function serializeProject(doc: ProjectDocument): string {
  return JSON.stringify(doc, null, 2);
}

export function deserializeProject(json: string): Result<ProjectDocument, ValidationIssue[]> {
  try {
    const parsed = JSON.parse(json) as unknown;
    return validateProject(parsed);
  } catch (e) {
    return err([
      {
        level: 'error',
        path: '$',
        message: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}`
      }
    ]);
  }
}

export function deserializeProjectDetailed(json: string): Result<ValidatedProjectResult, ValidationIssue[]> {
  try {
    const parsed = JSON.parse(json) as unknown;
    return validateProjectDetailed(parsed);
  } catch (e) {
    return err([
      {
        level: 'error',
        path: '$',
        message: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}`
      }
    ]);
  }
}
