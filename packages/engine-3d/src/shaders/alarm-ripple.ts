import * as THREE from 'three';
import type { ShaderEffectSpec, ShaderParamDescriptor } from '@cc-editor/project-model';

export interface ShaderCompileResult {
  ok: boolean;
  error?: string;
}

/**
 * Validates vertex + fragment shader compilation directly against the active WebGL2 context
 * so editors can show exact GLSL line errors instead of silent black renders.
 */
export function validateGlslProgram(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  vertexShader: string,
  fragmentShader: string
): ShaderCompileResult {
  // Three.js prepends built-in uniforms/attributes when compiling ShaderMaterial;
  // mirror the minimal preamble used by standard ShaderMaterial.
  const vsPreamble = [
    'precision highp float;',
    'uniform mat4 modelMatrix;',
    'uniform mat4 modelViewMatrix;',
    'uniform mat4 projectionMatrix;',
    'uniform mat4 viewMatrix;',
    'uniform mat3 normalMatrix;',
    'attribute vec3 position;',
    'attribute vec3 normal;',
    'attribute vec2 uv;'
  ].join('\n');

  const fsPreamble = 'precision mediump float;\n';

  const vs = gl.createShader(gl.VERTEX_SHADER);
  if (!vs) return { ok: false, error: 'Failed to create vertex shader object' };
  gl.shaderSource(vs, `${vsPreamble}\n${vertexShader}`);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(vs) || 'Unknown vertex shader compile error';
    gl.deleteShader(vs);
    return { ok: false, error: `[Vertex Shader] ${info.trim()}` };
  }

  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  if (!fs) {
    gl.deleteShader(vs);
    return { ok: false, error: 'Failed to create fragment shader object' };
  }
  const fullFs = fragmentShader.includes('precision ')
    ? fragmentShader
    : `${fsPreamble}\n${fragmentShader}`;
  gl.shaderSource(fs, fullFs);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(fs) || 'Unknown fragment shader compile error';
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return { ok: false, error: `[Fragment Shader] ${info.trim()}` };
  }

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return { ok: false, error: 'Failed to create shader program' };
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  const linked = gl.getProgramParameter(program, gl.LINK_STATUS);
  const linkLog = linked ? '' : (gl.getProgramInfoLog(program) || 'Program link failed');

  gl.deleteProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!linked) {
    return { ok: false, error: `[Program Link] ${linkLog.trim()}` };
  }
  return { ok: true };
}

export function buildUniformsFromParams(params: ShaderParamDescriptor[]): Record<string, THREE.IUniform> {
  const uniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 }
  };
  for (const p of params) {
    if (p.type === 'color') {
      uniforms[p.key] = { value: new THREE.Color(String(p.value)) };
    } else if (p.type === 'number') {
      uniforms[p.key] = { value: Number(p.value) };
    } else if (p.type === 'boolean') {
      uniforms[p.key] = { value: p.value ? 1.0 : 0.0 };
    }
  }
  return uniforms;
}

export function createRippleMaterial(effect: ShaderEffectSpec): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: buildUniformsFromParams(effect.params),
    vertexShader: effect.vertexShader,
    fragmentShader: effect.fragmentShader,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide
  });
}

export function updateRippleUniform(
  material: THREE.ShaderMaterial,
  key: string,
  value: string | number | boolean
): void {
  const uniform = material.uniforms[key];
  if (!uniform) return;
  if (uniform.value instanceof THREE.Color) {
    uniform.value.set(String(value));
  } else if (typeof value === 'boolean') {
    uniform.value = value ? 1.0 : 0.0;
  } else {
    uniform.value = value;
  }
}
