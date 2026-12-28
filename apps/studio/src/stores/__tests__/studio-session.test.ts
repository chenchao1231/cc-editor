import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createP0SampleProject, type ProjectDocument } from '@cc-editor/project-model';

const mocks = vi.hoisted(() => ({
  fetchBackendHealth: vi.fn(),
  listProjectsFromServer: vi.fn(),
  loadProjectFromServer: vi.fn(),
  createProjectOnServer: vi.fn(),
  saveProjectToServer: vi.fn()
}));

vi.mock('../../api/backendClient', () => mocks);

import { useStudioStore } from '../studio';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDetail(doc: ProjectDocument, revision: number) {
  return {
    id: doc.id,
    name: doc.name,
    description: doc.description,
    currentRevision: revision,
    formatVersion: doc.manifest.formatVersion,
    updatedAt: new Date().toISOString(),
    snapshot: structuredClone(doc)
  };
}

describe('studio store session isolation (regression: review 2 #1, #3, #4)', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.fetchBackendHealth.mockReset();
    mocks.listProjectsFromServer.mockReset();
    mocks.loadProjectFromServer.mockReset();
    mocks.createProjectOnServer.mockReset();
    mocks.saveProjectToServer.mockReset();
    mocks.fetchBackendHealth.mockResolvedValue({
      status: 'UP',
      mode: 'h2-standalone',
      databaseProduct: 'H2',
      databaseVersion: '2.4.240',
      storageDir: './storage',
      projectCount: 1,
      offlineOnly: true
    });
  });

  it('does NOT hijack new project B when delayed saveAsNew response for project A returns', async () => {
    const store = useStudioStore();
    await store.probeBackend(false);
    store.resetSampleProject();
    const idA = store.projectId;
    const dCreate = deferred<ReturnType<typeof makeDetail>>();
    mocks.createProjectOnServer.mockReturnValueOnce(dCreate.promise);

    // Start save-as-copy for project A
    const copyPromise = store.saveAsNewProjectOnServer();

    // User immediately resets sample to create project B and edits it
    store.resetSampleProject();
    const idB = store.projectId;
    expect(idB).not.toBe(idA);
    store.selectDevice('obj-dev-a', 'ui', false);
    store.updateSelectedPosition('x', 9.9);

    // Delayed response for A's copy resolves
    const copyDoc = createP0SampleProject('proj-copy-of-a');
    dCreate.resolve(makeDetail(copyDoc, 1));
    await copyPromise;

    // Project B MUST retain its own ID and edited coordinate!
    expect(store.projectId).toBe(idB);
    expect(store.selectedObjectSnapshot?.transform.position.x).toBe(9.9);
  });

  it('ignores delayed saveToServer response for project A after switching to project B', async () => {
    const store = useStudioStore();
    await store.probeBackend(false);

    const docA = createP0SampleProject('proj-a');
    mocks.loadProjectFromServer.mockResolvedValueOnce(makeDetail(docA, 1));
    await store.loadProjectById('proj-a');

    const dSave = deferred<{ conflict: boolean; detail?: ReturnType<typeof makeDetail> }>();
    mocks.saveProjectToServer.mockReturnValueOnce(dSave.promise);

    store.selectDevice('obj-dev-a', 'ui', false);
    store.updateSelectedPosition('x', 5.5);
    const savePromise = store.saveToServer();

    // Switch to project B (rev 7) while A's save is still in flight
    const docB = createP0SampleProject('proj-b');
    docB.objects3D[0]!.transform.position.x = 8.8;
    mocks.loadProjectFromServer.mockResolvedValueOnce(makeDetail(docB, 7));
    await store.loadProjectById('proj-b');
    expect(store.projectId).toBe('proj-b');
    expect(store.serverRevision).toBe(7);

    // Delayed save response for A (rev 2) resolves
    dSave.resolve({ conflict: false, detail: makeDetail(docA, 2) });
    await savePromise;

    // Project B MUST remain untouched (still proj-b, rev 7)
    expect(store.projectId).toBe('proj-b');
    expect(store.serverRevision).toBe(7);
  });

  it('aborts startup auto-load if user started editing before server response arrived', async () => {
    const store = useStudioStore();
    const serverDoc = createP0SampleProject('proj-p0-demo');
    serverDoc.objects3D[0]!.transform.position.x = 4.8;

    const dLoad = deferred<ReturnType<typeof makeDetail> | null>();
    mocks.listProjectsFromServer.mockResolvedValueOnce([
      {
        id: 'proj-p0-demo',
        name: serverDoc.name,
        description: '',
        currentRevision: 2,
        formatVersion: '0.1.0',
        updatedAt: new Date().toISOString()
      }
    ]);
    mocks.loadProjectFromServer.mockReturnValueOnce(dLoad.promise);

    const probePromise = store.probeBackend(true);
    await Promise.resolve();
    await Promise.resolve();

    // User modifies X before server responds
    store.selectDevice('obj-dev-a', 'ui', false);
    store.updateSelectedPosition('x', 11.6);

    dLoad.resolve(makeDetail(serverDoc, 2));
    await probePromise;

    expect(store.selectedObjectSnapshot?.transform.position.x).toBe(11.6);
  });

  it('preserves server-committed revision when save completes while inside Preview mode', async () => {
    const store = useStudioStore();
    await store.probeBackend(false);

    const doc = createP0SampleProject('proj-preview-rev');
    mocks.loadProjectFromServer.mockResolvedValueOnce(makeDetail(doc, 3));
    await store.loadProjectById('proj-preview-rev');
    expect(store.serverRevision).toBe(3);

    const dSave = deferred<{ conflict: boolean; detail?: ReturnType<typeof makeDetail> }>();
    mocks.saveProjectToServer.mockReturnValueOnce(dSave.promise);

    store.selectDevice('obj-dev-a', 'ui', false);
    store.updateSelectedPosition('x', 2.2);
    const savePromise = store.saveToServer();

    // Enter preview while save is in flight
    store.togglePreviewMode();
    expect(store.previewMode).toBe(true);

    // Save commits revision 4 while inside preview
    dSave.resolve({ conflict: false, detail: makeDetail(doc, 4) });
    await savePromise;

    // Exiting preview MUST keep revision 4 (NOT roll back to 3!)
    store.exitPreviewMode();
    expect(store.previewMode).toBe(false);
    expect(store.serverRevision).toBe(4);
  });

  it('ignores stale clearAlarm(v9) when v10 alarm is active', () => {
    const store = useStudioStore();
    store.resetSampleProject();

    store.triggerAlarm('DEV-B', 'critical', 10);
    expect(store.deviceSummaries.find((d) => d.businessId === 'DEV-B')?.alarmActive).toBe(true);

    // Out-of-order clearAlarm(v9) MUST NOT clear alarm!
    store.clearAlarm('DEV-B', 9);
    expect(store.deviceSummaries.find((d) => d.businessId === 'DEV-B')?.alarmActive).toBe(true);

    // Valid clearAlarm(v11) clears it
    store.clearAlarm('DEV-B', 11);
    expect(store.deviceSummaries.find((d) => d.businessId === 'DEV-B')?.alarmActive).toBe(false);
  });

  it('calls rebuildFromProject on exitPreviewMode to revert raw Three.js object mutations', async () => {
    const store = useStudioStore();
    const rebuildSpy = vi.fn();
    const fakeEngine3D = {
      preloadGenericGlb: vi.fn().mockResolvedValue(undefined),
      setTransformMode: vi.fn(),
      setTransformEnabled: vi.fn(),
      setOnUpdateHook: vi.fn(),
      syncProject: vi.fn(),
      rebuildFromProject: rebuildSpy,
      applyFloorFilter: vi.fn(),
      setSelectedObject: vi.fn(),
      markSceneReady: vi.fn(),
      clearAllTemporaryState: vi.fn(),
      dispose: vi.fn()
    };

    await store.mountEngine3D(fakeEngine3D as never);
    store.togglePreviewMode();
    store.exitPreviewMode();

    expect(rebuildSpy).toHaveBeenCalledTimes(1);
  });
});
