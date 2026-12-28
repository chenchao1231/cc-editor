import { describe, expect, it } from 'vitest';
import {
  canvas2DToWorldXZ,
  createP0SampleProject,
  deserializeProject,
  serializeProject,
  validateProject,
  validateProjectDetailed,
  worldXZToCanvas2D
} from '@cc-editor/project-model';

describe('project-model', () => {
  it('creates valid P0 sample project with A and B sharing XZ across different floors', () => {
    const project = createP0SampleProject();
    const res = validateProject(project);
    expect(res.ok).toBe(true);

    const devA = project.objects3D.find((o) => o.businessId === 'DEV-A')!;
    const devB = project.objects3D.find((o) => o.businessId === 'DEV-B')!;
    const devC = project.objects3D.find((o) => o.businessId === 'DEV-C')!;

    expect(devA).toBeDefined();
    expect(devB).toBeDefined();
    expect(devC).toBeDefined();

    expect(devA.transform.position.x).toBe(devB.transform.position.x);
    expect(devA.transform.position.z).toBe(devB.transform.position.z);
    expect(devA.floorId).not.toBe(devB.floorId);
    expect(devA.transform.position.y).not.toBe(devB.transform.position.y);
  });

  it('round-trips serialization and deserialization faithfully', () => {
    const original = createP0SampleProject();
    const json = serializeProject(original);
    const restored = deserializeProject(json);

    expect(restored.ok).toBe(true);
    if (restored.ok) {
      expect(restored.value).toEqual(original);
    }
  });

  it('round-trips 3D XZ <-> 2D Canvas coordinate calibration within epsilon', () => {
    const project = createP0SampleProject();
    const f1 = project.floors[0]!;
    const p2 = worldXZToCanvas2D(f1, 3.25, -1.75);
    const back = canvas2DToWorldXZ(f1, p2.x, p2.y);

    expect(Math.abs(back.x - 3.25)).toBeLessThan(1e-6);
    expect(Math.abs(back.z - -1.75)).toBeLessThan(1e-6);
  });

  it('rejects duplicate object IDs and unknown floor references', () => {
    const project = createP0SampleProject();
    project.objects3D[1]!.id = project.objects3D[0]!.id;
    project.objects3D[2]!.floorId = 'floor-missing';

    const res = validateProject(project);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('rejects missing settings object (regression: review #9)', () => {
    const project = createP0SampleProject() as unknown as Record<string, unknown>;
    delete project.settings;

    const res = validateProject(project);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.some((i) => i.path === 'settings')).toBe(true);
    }
  });

  it('rejects newer unsupported formatVersion 0.2.0 and warns on older 0.0.9 (regression: review #9)', () => {
    const newer = createP0SampleProject();
    newer.manifest.formatVersion = '0.2.0';
    const resNew = validateProject(newer);
    expect(resNew.ok).toBe(false);
    if (!resNew.ok) {
      expect(resNew.error.some((i) => i.path === 'manifest.formatVersion')).toBe(true);
    }

    const older = createP0SampleProject();
    older.manifest.formatVersion = '0.0.9';
    const resOld = validateProjectDetailed(older);
    expect(resOld.ok).toBe(true);
    if (resOld.ok) {
      expect(resOld.value.warnings.some((i) => i.path === 'manifest.formatVersion')).toBe(true);
    }
  });

  it('validates nested rotation, scale, 2D size, scripts and shader params (regression: review 2)', () => {
    const p1 = createP0SampleProject();
    p1.objects3D[0]!.transform.scale.x = 0;
    expect(validateProject(p1).ok).toBe(false);

    const p2 = createP0SampleProject();
    p2.nodes2D[0]!.transform.width = -10;
    expect(validateProject(p2).ok).toBe(false);

    const p3 = createP0SampleProject();
    p3.effects[0]!.params[1]!.value = Number.NaN;
    expect(validateProject(p3).ok).toBe(false);
  });
});
