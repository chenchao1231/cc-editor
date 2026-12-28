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

const VALID_DEVICE_KINDS = new Set(['camera', 'gate', 'sensor', 'generic']);
const VALID_SCRIPT_KINDS = new Set(['editor', 'runtime']);
const VALID_LINKAGE_SOURCES = new Set(['2d', '3d', 'data']);
const VALID_LINKAGE_TRIGGERS = new Set(['click', 'move', 'alarm']);
const VALID_LINKAGE_ACTIONS = new Set(['focus-3d', 'focus-2d', 'sync-position', 'apply-alarm-effect']);
const VALID_PARAM_TYPES = new Set(['color', 'number', 'boolean']);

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

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isFiniteVec3(v: unknown, requireNonZero = false): boolean {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  if (!isFiniteNumber(o.x) || !isFiniteNumber(o.y) || !isFiniteNumber(o.z)) return false;
  if (requireNonZero && (o.x === 0 || o.y === 0 || o.z === 0)) return false;
  return true;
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
    } else if (!/^\d+\.\d+\.\d+$/.test(fmt)) {
      issues.push({ level: 'error', path: 'manifest.formatVersion', message: `Invalid semver formatVersion '${fmt}'` });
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
    if (!Number.isInteger(p.manifest.revision) || (p.manifest.revision as number) < 1) {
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
    if (!isFiniteNumber(floor.elevation)) {
      issues.push({ level: 'error', path: `floors[${i}].elevation`, message: 'elevation must be a finite number' });
    }
    if (!isFiniteNumber(floor.widthMeters) || floor.widthMeters <= 0) {
      issues.push({ level: 'error', path: `floors[${i}].widthMeters`, message: 'widthMeters must be > 0' });
    }
    if (!isFiniteNumber(floor.depthMeters) || floor.depthMeters <= 0) {
      issues.push({ level: 'error', path: `floors[${i}].depthMeters`, message: 'depthMeters must be > 0' });
    }
    if (!floor.origin2D || !isFiniteNumber(floor.origin2D.x) || !isFiniteNumber(floor.origin2D.y)) {
      issues.push({ level: 'error', path: `floors[${i}].origin2D`, message: 'origin2D must have finite x/y' });
    }
    if (!isFiniteNumber(floor.scalePxPerMeter) || floor.scalePxPerMeter <= 0) {
      issues.push({ level: 'error', path: `floors[${i}].scalePxPerMeter`, message: 'scalePxPerMeter must be > 0' });
    }
    if (!isFiniteNumber(floor.rotationDeg)) {
      issues.push({ level: 'error', path: `floors[${i}].rotationDeg`, message: 'rotationDeg must be a finite number' });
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
    if (!obj.businessId || typeof obj.businessId !== 'string') {
      issues.push({ level: 'error', path: `objects3D[${i}].businessId`, message: 'Missing businessId' });
    }
    if (!VALID_DEVICE_KINDS.has(obj.type)) {
      issues.push({ level: 'error', path: `objects3D[${i}].type`, message: `Invalid device type: ${String(obj.type)}` });
    }
    if (!floorIds.has(obj.floorId)) {
      issues.push({ level: 'error', path: `objects3D[${i}].floorId`, message: `Unknown floorId: ${obj.floorId}` });
    }
    if (!obj.transform) {
      issues.push({ level: 'error', path: `objects3D[${i}].transform`, message: 'Missing 3D transform' });
    } else {
      if (!isFiniteVec3(obj.transform.position)) {
        issues.push({ level: 'error', path: `objects3D[${i}].transform.position`, message: 'Invalid 3D position vector' });
      }
      if (!isFiniteVec3(obj.transform.rotation)) {
        issues.push({ level: 'error', path: `objects3D[${i}].transform.rotation`, message: 'Invalid 3D rotation vector' });
      }
      if (!isFiniteVec3(obj.transform.scale, true)) {
        issues.push({ level: 'error', path: `objects3D[${i}].transform.scale`, message: 'Invalid 3D scale vector (must be finite non-zero)' });
      }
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
    if (!node.businessId || typeof node.businessId !== 'string') {
      issues.push({ level: 'error', path: `nodes2D[${i}].businessId`, message: 'Missing businessId' });
    }
    if (!VALID_DEVICE_KINDS.has(node.type)) {
      issues.push({ level: 'error', path: `nodes2D[${i}].type`, message: `Invalid node type: ${String(node.type)}` });
    }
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
    if (
      !node.transform ||
      !isFiniteNumber(node.transform.x) ||
      !isFiniteNumber(node.transform.y) ||
      !isFiniteNumber(node.transform.rotation) ||
      !isFiniteNumber(node.transform.width) || node.transform.width <= 0 ||
      !isFiniteNumber(node.transform.height) || node.transform.height <= 0
    ) {
      issues.push({ level: 'error', path: `nodes2D[${i}].transform`, message: 'Invalid 2D transform' });
    }
  }

  if (!Array.isArray(p.effects)) {
    issues.push({ level: 'error', path: 'effects', message: 'effects must be an array' });
  } else {
    for (const [i, eff] of p.effects.entries()) {
      if (!eff || typeof eff.id !== 'string' || !eff.id) {
        issues.push({ level: 'error', path: `effects[${i}].id`, message: 'Missing effect id' });
      }
      if (!eff || typeof eff.vertexShader !== 'string' || typeof eff.fragmentShader !== 'string') {
        issues.push({ level: 'error', path: `effects[${i}]`, message: 'Effect must include vertexShader and fragmentShader strings' });
      }
      if (!eff || !Array.isArray(eff.params)) {
        issues.push({ level: 'error', path: `effects[${i}].params`, message: 'Effect params must be an array' });
      } else {
        for (const [j, param] of eff.params.entries()) {
          if (!param || typeof param.key !== 'string' || !param.key || !VALID_PARAM_TYPES.has(param.type)) {
            issues.push({ level: 'error', path: `effects[${i}].params[${j}]`, message: 'Invalid shader param descriptor' });
          } else if (param.type === 'number' && !isFiniteNumber(param.value)) {
            issues.push({ level: 'error', path: `effects[${i}].params[${j}].value`, message: 'Number param value must be finite' });
          }
        }
      }
    }
  }

  if (!Array.isArray(p.scripts)) {
    issues.push({ level: 'error', path: 'scripts', message: 'scripts must be an array' });
  } else {
    for (const [i, sc] of p.scripts.entries()) {
      if (!sc || typeof sc.id !== 'string' || !sc.id) {
        issues.push({ level: 'error', path: `scripts[${i}].id`, message: 'Missing script id' });
      }
      if (!sc || !VALID_SCRIPT_KINDS.has(sc.kind)) {
        issues.push({ level: 'error', path: `scripts[${i}].kind`, message: `Invalid script kind: ${String(sc?.kind)}` });
      }
      if (!sc || typeof sc.code !== 'string') {
        issues.push({ level: 'error', path: `scripts[${i}].code`, message: 'Script code must be a string' });
      }
      if (!sc || typeof sc.enabled !== 'boolean') {
        issues.push({ level: 'error', path: `scripts[${i}].enabled`, message: 'Script enabled must be boolean' });
      }
    }
  }

  if (!Array.isArray(p.linkageRules)) {
    issues.push({ level: 'error', path: 'linkageRules', message: 'linkageRules must be an array' });
  } else {
    for (const [i, rule] of p.linkageRules.entries()) {
      if (!rule || typeof rule.id !== 'string' || !rule.id) {
        issues.push({ level: 'error', path: `linkageRules[${i}].id`, message: 'Missing linkage rule id' });
      }
      if (
        !rule ||
        !VALID_LINKAGE_SOURCES.has(rule.source) ||
        !VALID_LINKAGE_TRIGGERS.has(rule.trigger) ||
        !VALID_LINKAGE_ACTIONS.has(rule.action) ||
        typeof rule.enabled !== 'boolean' ||
        typeof rule.syncPosition !== 'boolean'
      ) {
        issues.push({ level: 'error', path: `linkageRules[${i}]`, message: 'Invalid linkage rule fields' });
      }
    }
  }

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
    if (!isFiniteNumber(p.settings.positionSyncEpsilon) || p.settings.positionSyncEpsilon <= 0) {
      issues.push({
        level: 'error',
        path: 'settings.positionSyncEpsilon',
        message: 'settings.positionSyncEpsilon must be a positive finite number'
      });
    }
    const cam = p.settings.defaultCamera;
    if (
      !cam ||
      !Array.isArray(cam.position) || cam.position.length !== 3 || !cam.position.every(isFiniteNumber) ||
      !Array.isArray(cam.target) || cam.target.length !== 3 || !cam.target.every(isFiniteNumber)
    ) {
      issues.push({
        level: 'error',
        path: 'settings.defaultCamera',
        message: 'settings.defaultCamera must specify finite position[3] and target[3]'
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
