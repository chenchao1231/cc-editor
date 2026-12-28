import type { ProjectDocument } from '@cc-editor/project-model';

export interface BackendHealth {
  status: string;
  mode: string;
  databaseProduct: string;
  databaseVersion: string;
  storageDir: string;
  projectCount: number;
  offlineOnly: boolean;
}

export interface ProjectSummaryDto {
  id: string;
  name: string;
  description: string;
  currentRevision: number;
  formatVersion: string;
  updatedAt: string;
}

export interface ProjectDetailDto {
  id: string;
  name: string;
  description: string;
  currentRevision: number;
  formatVersion: string;
  updatedAt: string;
  snapshot: ProjectDocument;
}

const API_BASE = './api';

export async function fetchBackendHealth(): Promise<BackendHealth | null> {
  try {
    const res = await fetch(`${API_BASE}/health`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    return (await res.json()) as BackendHealth;
  } catch {
    return null;
  }
}

export async function listProjectsFromServer(): Promise<ProjectSummaryDto[]> {
  const res = await fetch(`${API_BASE}/projects`, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) {
    throw new Error(`获取工程列表失败: HTTP ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as ProjectSummaryDto[];
}

export async function loadProjectFromServer(projectId: string): Promise<ProjectDetailDto | null> {
  const res = await fetch(`${API_BASE}/projects/${encodeURIComponent(projectId)}`);
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`加载工程失败: HTTP ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as ProjectDetailDto;
}

export async function createProjectOnServer(snapshot: ProjectDocument): Promise<ProjectDetailDto> {
  const res = await fetch(`${API_BASE}/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: snapshot.id,
      name: snapshot.name,
      description: snapshot.description,
      snapshot
    })
  });
  if (!res.ok) {
    throw new Error(`创建工程失败: HTTP ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as ProjectDetailDto;
}

export async function saveProjectToServer(
  projectId: string,
  expectedRevision: number,
  snapshot: ProjectDocument
): Promise<{ conflict: boolean; detail?: ProjectDetailDto; message?: string }> {
  const res = await fetch(`${API_BASE}/projects/${encodeURIComponent(projectId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: snapshot.name,
      description: snapshot.description,
      expectedRevision,
      snapshot
    })
  });

  if (res.status === 409) {
    const msg = await res.text();
    return { conflict: true, message: msg || '修订号冲突' };
  }
  if (!res.ok) {
    throw new Error(`保存工程失败: HTTP ${res.status} ${await res.text()}`);
  }
  return { conflict: false, detail: (await res.json()) as ProjectDetailDto };
}

export function getExportPackageUrl(projectId: string): string {
  return `${API_BASE}/projects/${encodeURIComponent(projectId)}/export`;
}
