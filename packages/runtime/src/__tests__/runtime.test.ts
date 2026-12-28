import { describe, expect, it, vi } from 'vitest';
import { createP0SampleProject } from '@cc-editor/project-model';
import { CommandStack } from '@cc-editor/editor-core';
import {
  LinkageDispatcher,
  RuntimeScriptRunner,
  RuntimeStateStore,
  runEditorScript
} from '@cc-editor/runtime';

describe('runtime', () => {
  it('isolates realtime alarm state and ignores out-of-order stale versions', () => {
    const store = new RuntimeStateStore();
    expect(
      store.setAlarm({
        businessId: 'DEV-B',
        level: 'critical',
        message: '过温',
        triggeredAt: '2026-12-28T00:00:02Z',
        sourceVersion: 5
      })
    ).toBe(true);

    expect(
      store.setAlarm({
        businessId: 'DEV-B',
        level: 'warning',
        message: '旧告警',
        triggeredAt: '2026-12-28T00:00:01Z',
        sourceVersion: 4
      })
    ).toBe(false);

    expect(store.getAlarm('DEV-B')?.level).toBe('critical');
    expect(store.getAlarm('DEV-A')).toBeUndefined();
    store.clearAlarm('DEV-B');
    expect(store.getAllAlarms()).toHaveLength(0);
  });

  it('prevents delayed stale alarm from resurrecting after clearAlarm (regression: review tombstone)', () => {
    const store = new RuntimeStateStore();
    expect(
      store.setAlarm({
        businessId: 'DEV-B',
        level: 'critical',
        message: 'alarm v10',
        triggeredAt: '2026-12-28T00:00:10Z',
        sourceVersion: 10
      })
    ).toBe(true);

    store.clearAlarm('DEV-B', 11);
    expect(store.getAlarm('DEV-B')).toBeUndefined();

    // Late message with version 9 OR version 11 must be rejected!
    expect(
      store.setAlarm({
        businessId: 'DEV-B',
        level: 'warning',
        message: 'late stale alarm',
        triggeredAt: '2026-12-28T00:00:09Z',
        sourceVersion: 9
      })
    ).toBe(false);
    expect(store.getAlarm('DEV-B')).toBeUndefined();
  });

  it('rejects stale clearAlarm version and isolates tombstones across project resets (regression: review 2 #4)', () => {
    const store = new RuntimeStateStore();
    expect(
      store.setAlarm({
        businessId: 'DEV-A',
        level: 'critical',
        message: 'v10',
        triggeredAt: '2026-12-28T00:00:10Z',
        sourceVersion: 10
      })
    ).toBe(true);

    // Stale clearAlarm(v9) MUST be rejected and keep alarm active!
    expect(store.clearAlarm('DEV-A', 9)).toBe(false);
    expect(store.getAlarm('DEV-A')?.level).toBe('critical');

    // Switching projects resets tombstones (clearAll(true)) -> new project's v1 alarm is accepted!
    store.clearAll(true);
    expect(
      store.setAlarm({
        businessId: 'DEV-A',
        level: 'warning',
        message: 'projB v1',
        triggeredAt: '2026-12-28T00:00:01Z',
        sourceVersion: 1
      })
    ).toBe(true);
    expect(store.getAlarm('DEV-A')?.message).toBe('projB v1');
  });

  it('rejects editor script batch when x coordinate or floorId is invalid (regression: review 2 #2)', () => {
    const doc = createP0SampleProject();
    const stack = new CommandStack();

    const missingX = `
      ctx.addDevice({ businessId: 'DEV-BAD', name: 'Bad', type: 'sensor', floorId: 'floor-f1', z: 1 });
    `;
    const r1 = runEditorScript(missingX, doc, stack, 'MissingX');
    expect(r1.ok).toBe(false);
    expect(doc.objects3D).toHaveLength(3);
    expect(stack.getSummary().dirty).toBe(false);

    const badFloor = `
      ctx.addDevice({ businessId: 'DEV-BAD2', name: 'Bad2', type: 'sensor', floorId: 'floor-999', x: 1, z: 1 });
    `;
    const r2 = runEditorScript(badFloor, doc, stack, 'BadFloor');
    expect(r2.ok).toBe(false);
    expect(doc.objects3D).toHaveLength(3);
    expect(stack.getSummary().dirty).toBe(false);
  });

  it('deduplicates circular linkage propagation by (propagationId, handlerKey)', () => {
    const dispatcher = new LinkageDispatcher();
    const pid = dispatcher.createPropagationId();
    const fn = vi.fn();

    expect(dispatcher.dispatchOnce(pid, '2d->3d', fn)).toBe(true);
    expect(dispatcher.dispatchOnce(pid, '2d->3d', fn)).toBe(false);
    expect(dispatcher.dispatchOnce(pid, '3d->2d', fn)).toBe(true);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('runs editor script as single undoable BatchCommand and persists cleanly', () => {
    const doc = createP0SampleProject();
    const stack = new CommandStack();
    const res = runEditorScript(doc.scripts[0]!.code, doc, stack, '批量放置');

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.commandCount).toBe(2);
    }
    expect(doc.objects3D).toHaveLength(5);
    expect(doc.nodes2D).toHaveLength(5);
    expect(stack.getSummary().undoCount).toBe(1);

    stack.undo(doc);
    expect(doc.objects3D).toHaveLength(3);
    expect(doc.nodes2D).toHaveLength(3);
  });

  it('blocks direct ctx.project mutation in editor script and keeps doc clean on throw (regression: review #5)', () => {
    const doc = createP0SampleProject();
    const originalName = doc.name;
    const stack = new CommandStack();

    const malicious = `
      ctx.addDevice({ businessId: 'DEV-X', name: 'X', type: 'sensor', floorId: 'floor-f1', x: 1, z: 1 });
      ctx.project.name = 'CORRUPTED';
      throw new Error('boom');
    `;
    const res = runEditorScript(malicious, doc, stack, 'BadScript');

    expect(res.ok).toBe(false);
    expect(doc.name).toBe(originalName);
    expect(doc.objects3D).toHaveLength(3);
    expect(stack.getSummary().dirty).toBe(false);
    expect(stack.getSummary().undoCount).toBe(0);
  });

  it('executes runtime script hooks and cleans up cleanly on stop', () => {
    const doc = createP0SampleProject();
    const errors: string[] = [];
    const logs: string[] = [];
    const tintSpy = vi.fn();
    const clearSpy = vi.fn();
    const paramSpy = vi.fn();

    const runner = new RuntimeScriptRunner((msg) => errors.push(msg));
    const started = runner.start(doc.scripts[1]!.code, {
      setTemporaryTint: tintSpy,
      clearTemporaryTint: clearSpy,
      setEffectParam: paramSpy,
      log: (m) => logs.push(m)
    });

    expect(started.ok).toBe(true);
    expect(errors).toHaveLength(0);

    runner.emitAlarm({ businessId: 'DEV-B', active: true, level: 'critical' });
    expect(tintSpy).toHaveBeenCalledWith('DEV-B', '#ef4444');
    expect(paramSpy).toHaveBeenCalled();

    runner.emitAlarm({ businessId: 'DEV-B', active: false, level: 'critical' });
    expect(clearSpy).toHaveBeenCalledWith('DEV-B');

    runner.stop();
    expect(runner.isRunning()).toBe(false);
    expect(logs.some((l) => l.includes('onDestroy'))).toBe(true);
  });
});
