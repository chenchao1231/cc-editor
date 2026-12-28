import { describe, expect, it } from 'vitest';
import { createP0SampleProject } from '@cc-editor/project-model';
import {
  AddDevicePairCommand,
  BatchCommand,
  CommandStack,
  Transform3DCommand,
  UpdateMaterialCommand,
  UpdateObjectMetaCommand,
  UpdateScriptSourceCommand,
  UpdateSyncPositionCommand
} from '@cc-editor/editor-core';

describe('editor-core CommandStack', () => {
  it('supports undo, redo, and dirty state tracking', () => {
    const doc = createP0SampleProject();
    const stack = new CommandStack();
    const objA = doc.objects3D[0]!;
    const before = structuredClone(objA.transform);
    const after = structuredClone(objA.transform);
    after.position.x = 2.5;

    expect(stack.getSummary().dirty).toBe(false);
    stack.execute(doc, new Transform3DCommand(objA.id, before, after));
    expect(objA.transform.position.x).toBe(2.5);
    expect(stack.getSummary().dirty).toBe(true);

    stack.undo(doc);
    expect(objA.transform.position.x).toBe(before.position.x);
    expect(stack.getSummary().dirty).toBe(false);

    stack.redo(doc);
    expect(objA.transform.position.x).toBe(2.5);
    stack.markSaved();
    expect(stack.getSummary().dirty).toBe(false);
  });

  it('commits BatchCommand atomically and rolls back on failure', () => {
    const doc = createP0SampleProject();
    const stack = new CommandStack();
    const initialCount = doc.objects3D.length;

    const addD = new AddDevicePairCommand(doc, {
      businessId: 'DEV-D',
      name: 'D',
      type: 'sensor',
      floorId: 'floor-f1',
      x: 1,
      z: 1
    });
    const boom = {
      id: 'cmd-boom',
      label: 'fail',
      execute() {
        throw new Error('simulated failure');
      },
      undo() {}
    };

    expect(() => stack.execute(doc, new BatchCommand('bad batch', [addD, boom]))).toThrow(
      'simulated failure'
    );
    expect(doc.objects3D.length).toBe(initialCount);
    expect(doc.nodes2D.length).toBe(initialCount);
  });

  it('keeps design material snapshot separate from undo history mutations', () => {
    const doc = createP0SampleProject();
    const stack = new CommandStack();
    const objB = doc.objects3D[1]!;
    const origColor = objB.material.color;
    const snapBefore = stack.createDesignSnapshot(doc);

    stack.execute(
      doc,
      new UpdateMaterialCommand(objB.id, objB.material, { ...objB.material, color: '#00ff00' })
    );
    expect(objB.material.color).toBe('#00ff00');
    expect(snapBefore.objects3D[1]!.material.color).toBe(origColor);
  });

  it('preserves mounting height Y when renaming and restores full transform on undo (regression: review #6)', () => {
    const doc = createP0SampleProject();
    const stack = new CommandStack();
    const objA = doc.objects3D[0]!; // F1 elevation=0

    // Manually raise device to 3.2m
    objA.transform.position.y = 3.2;
    const beforeMeta = {
      name: objA.name,
      floorId: objA.floorId,
      transform: structuredClone(objA.transform)
    };

    // Rename only — Y must remain 3.2!
    stack.execute(doc, new UpdateObjectMetaCommand(objA.id, beforeMeta, { name: '新闸机名称', floorId: objA.floorId }));
    expect(objA.name).toBe('新闸机名称');
    expect(objA.transform.position.y).toBe(3.2);

    // Move to F2 (elevation=4.5) — relative height 3.2 preserved => 7.7
    stack.execute(
      doc,
      new UpdateObjectMetaCommand(
        objA.id,
        { name: objA.name, floorId: objA.floorId, transform: structuredClone(objA.transform) },
        { name: objA.name, floorId: 'floor-f2' }
      )
    );
    expect(objA.transform.position.y).toBe(7.7);

    // Undo floor change — exact Y=3.2 restored
    stack.undo(doc);
    expect(objA.floorId).toBe('floor-f1');
    expect(objA.transform.position.y).toBe(3.2);
  });

  it('tracks dirty accurately after undo + new branch AND during in-flight save (regression: review #8)', () => {
    const doc = createP0SampleProject();
    const stack = new CommandStack();
    const objA = doc.objects3D[0]!;

    // Scenario 1: Save -> Undo -> New branch edit => MUST be dirty!
    stack.execute(
      doc,
      new UpdateMaterialCommand(objA.id, objA.material, { ...objA.material, color: '#111111' })
    );
    stack.markSaved();
    expect(stack.getSummary().dirty).toBe(false);

    stack.undo(doc);
    expect(stack.getSummary().dirty).toBe(true);

    stack.execute(
      doc,
      new UpdateMaterialCommand(objA.id, objA.material, { ...objA.material, color: '#222222' })
    );
    expect(stack.getSummary().dirty).toBe(true);

    // Scenario 2: In-flight save with concurrent edit before markSaved(token)
    const savingToken = stack.getCurrentToken(); // snapshot at save start
    stack.execute(
      doc,
      new UpdateMaterialCommand(objA.id, objA.material, { ...objA.material, color: '#333333' })
    );
    // Save completes for OLD token — dirty MUST remain true!
    stack.markSaved(savingToken);
    expect(stack.getSummary().dirty).toBe(true);

    // Scenario 3: After clear() (e.g. reload from server), execute -> undo returns to clean!
    stack.clear();
    expect(stack.getSummary().dirty).toBe(false);
    stack.execute(
      doc,
      new UpdateMaterialCommand(objA.id, objA.material, { ...objA.material, color: '#444444' })
    );
    expect(stack.getSummary().dirty).toBe(true);
    stack.undo(doc);
    expect(stack.getSummary().dirty).toBe(false);
  });

  it('strictly blocks execute/undo/redo/markDirty when previewLocked is enabled (regression: review #4)', () => {
    const doc = createP0SampleProject();
    const stack = new CommandStack();
    const objA = doc.objects3D[0]!;

    stack.execute(
      doc,
      new UpdateMaterialCommand(objA.id, objA.material, { ...objA.material, color: '#abcdef' })
    );
    stack.setPreviewLocked(true);

    expect(() =>
      stack.execute(
        doc,
        new UpdateMaterialCommand(objA.id, objA.material, { ...objA.material, color: '#ff0000' })
      )
    ).toThrow();
    expect(() => stack.undo(doc)).toThrow();
    expect(() => stack.redo(doc)).toThrow();
    expect(() => stack.markDirty()).toThrow();
    expect(objA.material.color).toBe('#abcdef');
  });

  it('persists unexecuted script edits through UpdateScriptSourceCommand (regression: review #7)', () => {
    const doc = createP0SampleProject();
    const stack = new CommandStack();
    const before = doc.scripts.find((s) => s.kind === 'editor')!.code;
    const after = '// draft incomplete script...';

    stack.execute(doc, new UpdateScriptSourceCommand('editor', before, after));
    expect(doc.scripts.find((s) => s.kind === 'editor')!.code).toBe(after);
    expect(stack.getSummary().dirty).toBe(true);

    stack.undo(doc);
    expect(doc.scripts.find((s) => s.kind === 'editor')!.code).toBe(before);
  });

  it('keeps dirty=true when undo stack evicts commands past capacity (regression: review 2 #5)', () => {
    const doc = createP0SampleProject();
    const stack = new CommandStack(2);
    const objA = doc.objects3D[0]!;

    stack.execute(doc, new UpdateObjectMetaCommand(objA.id, { name: objA.name, floorId: objA.floorId }, { name: 'one', floorId: objA.floorId }));
    stack.execute(doc, new UpdateObjectMetaCommand(objA.id, { name: 'one', floorId: objA.floorId }, { name: 'two', floorId: objA.floorId }));
    stack.execute(doc, new UpdateObjectMetaCommand(objA.id, { name: 'two', floorId: objA.floorId }, { name: 'three', floorId: objA.floorId }));

    // Undo all 2 remaining entries -> object still has name 'one' != initial saved state!
    stack.undo(doc);
    stack.undo(doc);
    expect(objA.name).toBe('one');
    expect(stack.getSummary().dirty).toBe(true);
  });

  it('tracks syncPositionEnabled via UpdateSyncPositionCommand cleanly (regression: review 2 #5)', () => {
    const doc = createP0SampleProject();
    const stack = new CommandStack();
    const objA = doc.objects3D[0]!;

    expect(doc.settings.syncPositionEnabled).toBe(false);
    stack.execute(doc, new UpdateSyncPositionCommand(false, true));
    expect(doc.settings.syncPositionEnabled).toBe(true);

    stack.execute(doc, new UpdateObjectMetaCommand(objA.id, { name: objA.name, floorId: objA.floorId }, { name: 'moved', floorId: objA.floorId }));
    stack.undo(doc); // Undo ONLY the rename; syncPositionEnabled is STILL true -> MUST stay dirty!
    expect(doc.settings.syncPositionEnabled).toBe(true);
    expect(stack.getSummary().dirty).toBe(true);

    stack.undo(doc); // Now undo syncPositionEnabled -> back to clean!
    expect(doc.settings.syncPositionEnabled).toBe(false);
    expect(stack.getSummary().dirty).toBe(false);
  });
});
