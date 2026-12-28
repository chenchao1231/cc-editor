export type Result<T, E = string> =
  | { ok: true; value: T }
  | { ok: false; error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E = string>(error: E): Result<never, E> {
  return { ok: false, error };
}

let idCounter = 0;

/**
 * Generates a collision-resistant local ID suitable for offline usage.
 * Prefers crypto.randomUUID when available.
 */
export function createId(prefix: string): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string } };
  if (g.crypto?.randomUUID) {
    return `${prefix}-${g.crypto.randomUUID().slice(0, 8)}`;
  }
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

export interface Vec2 {
  x: number;
  y: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Transform3D {
  position: Vec3;
  rotation: Vec3; // radians (XYZ Euler)
  scale: Vec3;
}

export interface Transform2D {
  x: number;
  y: number;
  rotation: number; // degrees for Konva compatibility
  width: number;
  height: number;
}

export interface WebGLCapabilityReport {
  webgl2Supported: boolean;
  webgl1Supported: boolean;
  renderer?: string;
  vendor?: string;
  maxTextureSize?: number;
  maxVertexUniformVectors?: number;
  error?: string;
}

export function detectWebGLCapability(): WebGLCapabilityReport {
  if (typeof document === 'undefined') {
    return {
      webgl2Supported: false,
      webgl1Supported: false,
      error: 'No DOM document available in current environment'
    };
  }

  try {
    const canvas = document.createElement('canvas');
    const gl2 = canvas.getContext('webgl2');
    if (gl2) {
      const debugInfo = gl2.getExtension('WEBGL_debug_renderer_info');
      const report: WebGLCapabilityReport = {
        webgl2Supported: true,
        webgl1Supported: true,
        maxTextureSize: gl2.getParameter(gl2.MAX_TEXTURE_SIZE) as number,
        maxVertexUniformVectors: gl2.getParameter(gl2.MAX_VERTEX_UNIFORM_VECTORS) as number
      };
      if (debugInfo) {
        report.renderer = gl2.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) as string;
        report.vendor = gl2.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) as string;
      }
      gl2.getExtension('WEBGL_lose_context')?.loseContext();
      return report;
    }

    const gl1 = canvas.getContext('webgl');
    if (gl1) {
      gl1.getExtension('WEBGL_lose_context')?.loseContext();
      return {
        webgl2Supported: false,
        webgl1Supported: true,
        error: 'WebGL 2 unavailable; only WebGL 1 context found'
      };
    }

    return {
      webgl2Supported: false,
      webgl1Supported: false,
      error: 'Neither WebGL 2 nor WebGL 1 context could be created'
    };
  } catch (e) {
    return {
      webgl2Supported: false,
      webgl1Supported: false,
      error: e instanceof Error ? e.message : String(e)
    };
  }
}

export function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function approxEqual(a: number, b: number, epsilon = 1e-4): boolean {
  return Math.abs(a - b) <= epsilon;
}

export type Disposable = () => void;

export function formatIsoNow(): string {
  return new Date().toISOString();
}
