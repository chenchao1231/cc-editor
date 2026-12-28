import { formatIsoNow } from '@cc-editor/core';
import {
  PROJECT_FORMAT_VERSION,
  RUNTIME_API_VERSION,
  SCRIPT_API_VERSION,
  worldXZToCanvas2D,
  type FloorDefinition,
  type ProjectDocument
} from './types';

export const DEFAULT_ALARM_RIPPLE_VERTEX = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const DEFAULT_ALARM_RIPPLE_FRAGMENT = /* glsl */ `
precision mediump float;

uniform float uTime;
uniform vec3 uColor;
uniform float uSpeed;
uniform float uRadius;
uniform float uOpacity;

varying vec2 vUv;

void main() {
  vec2 centered = (vUv - 0.5) * 2.0;
  float dist = length(centered);

  float wave = fract(dist * 2.2 - uTime * uSpeed);
  float ring = smoothstep(0.0, 0.14, wave) * (1.0 - smoothstep(0.14, 0.42, wave));
  float outerFade = 1.0 - smoothstep(uRadius * 0.65, uRadius, dist);
  float centerGlow = (1.0 - smoothstep(0.0, 0.35, dist)) * 0.45;

  float alpha = (ring + centerGlow) * outerFade * uOpacity;
  if (alpha < 0.02 || dist > uRadius) discard;

  gl_FragColor = vec4(uColor, alpha);
}
`;

export const DEFAULT_EDITOR_SCRIPT = `// Editor Script: executes via command-backed Edit API (single Undo group, persisted after Save).
// Available API: ctx.project, ctx.addDevice(input), ctx.updateDevice(id, patch), ctx.log(msg)

const batch = [
  { businessId: 'DEV-D', name: '站厅传感器 D', type: 'sensor', floorId: 'floor-f1', x: -4.5, z: -2.0, color: '#10b981' },
  { businessId: 'DEV-E', name: '站台闸机 E', type: 'gate', floorId: 'floor-f2', x: 4.0, z: -2.5, color: '#6366f1' }
];

let created = 0;
for (const item of batch) {
  const exists = ctx.project.objects3D.some((o) => o.businessId === item.businessId);
  if (exists) {
    ctx.log('跳过已存在设备: ' + item.businessId);
    continue;
  }
  ctx.addDevice(item);
  created += 1;
}
ctx.log('编辑器脚本完成，本次批量新增设备数: ' + created + '（可一次撤销，保存重开后保留）');
`;

export const DEFAULT_RUNTIME_SCRIPT = `// Runtime Script: executes only during Preview / Published Runtime.
// Temporary material/effect changes are automatically cleaned up when Preview stops.
// Available hooks: onInit, onLoaded, onClick, onAlarm, onFloorChanged, onUpdate, onDestroy

export default {
  onInit(rt) {
    rt.log('[RuntimeScript] onInit: 已绑定运行期告警与点击监听');
  },
  onAlarm(rt, event) {
    if (event.active) {
      rt.log('[RuntimeScript] 收到告警: ' + event.businessId + ' (' + event.level + ') -> 临时高亮与GLSL波纹');
      rt.setTemporaryTint(event.businessId, event.level === 'critical' ? '#ef4444' : '#f59e0b');
      rt.setEffectParam('effect-alarm-ripple', 'uColor', event.level === 'critical' ? '#ff3b30' : '#f59e0b');
      rt.setEffectParam('effect-alarm-ripple', 'uSpeed', event.level === 'critical' ? 1.8 : 1.0);
    } else {
      rt.log('[RuntimeScript] 解除告警: ' + event.businessId + ' -> 恢复设计外观');
      rt.clearTemporaryTint(event.businessId);
    }
  },
  onClick(rt, event) {
    rt.log('[RuntimeScript] 点选设备: ' + event.businessId + ' (来源=' + event.source + ', 楼层=' + event.floorId + ')');
  },
  onFloorChanged(rt, floorId) {
    rt.log('[RuntimeScript] 切换楼层 -> ' + floorId);
  },
  onDestroy(rt) {
    rt.log('[RuntimeScript] onDestroy: 运行期临时资源已清理');
  }
};
`;

export function createP0SampleProject(id = 'proj-p0-demo'): ProjectDocument {
  const now = formatIsoNow();

  const floors: FloorDefinition[] = [
    {
      id: 'floor-f1',
      name: 'F1 站厅层（逻辑层）',
      code: 'F1',
      elevation: 0,
      widthMeters: 16,
      depthMeters: 10,
      origin2D: { x: 260, y: 170 },
      scalePxPerMeter: 24,
      rotationDeg: 0,
      color: '#1e293b'
    },
    {
      id: 'floor-f2',
      name: 'F2 站台层（逻辑层）',
      code: 'F2',
      elevation: 4.5,
      widthMeters: 16,
      depthMeters: 10,
      origin2D: { x: 260, y: 170 },
      scalePxPerMeter: 24,
      rotationDeg: 0,
      color: '#1e3a5f'
    }
  ];

  const f1 = floors[0]!;
  const f2 = floors[1]!;

  // A and B intentionally share exact XZ = (0, 0) on DIFFERENT floors!
  const posA2D = worldXZToCanvas2D(f1, 0, 0);
  const posB2D = worldXZToCanvas2D(f2, 0, 0);
  const posC2D = worldXZToCanvas2D(f1, 5, 2.5);

  return {
    id,
    name: 'P0 通用双层设备验证工程',
    description: '用于验证分层定位（A/B 同平面坐标异层）、双向联动、脚本写入、临时告警着色、GLSL 参数调节与双库持久化。',
    manifest: {
      formatVersion: PROJECT_FORMAT_VERSION,
      runtimeApiVersion: RUNTIME_API_VERSION,
      scriptApiVersion: SCRIPT_API_VERSION,
      revision: 1,
      createdAt: now,
      updatedAt: now,
      author: 'p0-bootstrap',
      lockedAssets: {
        'asset-device-generic': '1.0.0'
      }
    },
    floors,
    objects3D: [
      {
        id: 'obj-dev-a',
        name: '设备 A（F1 闸机）',
        type: 'gate',
        businessId: 'DEV-A',
        floorId: 'floor-f1',
        parentId: null,
        assetId: 'asset-device-generic',
        assetVersion: '1.0.0',
        modelPath: './assets/models/device-generic.glb',
        transform: {
          position: { x: 0, y: f1.elevation + 0.6, z: 0 },
          rotation: { x: 0, y: 0, z: 0 },
          scale: { x: 1, y: 1, z: 1 }
        },
        material: {
          color: '#38bdf8',
          metalness: 0.35,
          roughness: 0.4,
          emissive: '#000000',
          emissiveIntensity: 0,
          opacity: 1
        },
        properties: {
          model: 'GEN-GATE-100',
          zone: 'F1-中心区',
          note: '与设备 B 拥有相同平面坐标 (0, 0)'
        },
        visible: true
      },
      {
        id: 'obj-dev-b',
        name: '设备 B（F2 摄像机）',
        type: 'camera',
        businessId: 'DEV-B',
        floorId: 'floor-f2',
        parentId: null,
        assetId: 'asset-device-generic',
        assetVersion: '1.0.0',
        modelPath: './assets/models/device-generic.glb',
        transform: {
          position: { x: 0, y: f2.elevation + 0.6, z: 0 },
          rotation: { x: 0, y: Math.PI / 4, z: 0 },
          scale: { x: 1, y: 1.15, z: 1 }
        },
        material: {
          color: '#a78bfa',
          metalness: 0.4,
          roughness: 0.35,
          emissive: '#000000',
          emissiveIntensity: 0,
          opacity: 1
        },
        properties: {
          model: 'GEN-CAM-200',
          zone: 'F2-中心区',
          note: '与设备 A 同平面坐标 (0, 0)，验证跨层定位与独立告警'
        },
        visible: true
      },
      {
        id: 'obj-dev-c',
        name: '设备 C（F1 传感器）',
        type: 'sensor',
        businessId: 'DEV-C',
        floorId: 'floor-f1',
        parentId: null,
        assetId: 'asset-device-generic',
        assetVersion: '1.0.0',
        modelPath: './assets/models/device-generic.glb',
        transform: {
          position: { x: 5, y: f1.elevation + 0.6, z: 2.5 },
          rotation: { x: 0, y: 0, z: 0 },
          scale: { x: 0.9, y: 0.9, z: 0.9 }
        },
        material: {
          color: '#34d399',
          metalness: 0.25,
          roughness: 0.5,
          emissive: '#000000',
          emissiveIntensity: 0,
          opacity: 1
        },
        properties: {
          model: 'GEN-SNS-300',
          zone: 'F1-东侧',
          note: '用于验证独立选择与告警隔离'
        },
        visible: true
      }
    ],
    nodes2D: [
      {
        id: 'node-dev-a',
        name: '图标 A',
        type: 'gate',
        businessId: 'DEV-A',
        floorId: 'floor-f1',
        linkedObjectId: 'obj-dev-a',
        transform: {
          x: posA2D.x,
          y: posA2D.y,
          rotation: 0,
          width: 44,
          height: 44
        },
        iconColor: '#38bdf8',
        label: 'A (F1)',
        visible: true
      },
      {
        id: 'node-dev-b',
        name: '图标 B',
        type: 'camera',
        businessId: 'DEV-B',
        floorId: 'floor-f2',
        linkedObjectId: 'obj-dev-b',
        transform: {
          x: posB2D.x,
          y: posB2D.y,
          rotation: 0,
          width: 44,
          height: 44
        },
        iconColor: '#a78bfa',
        label: 'B (F2)',
        visible: true
      },
      {
        id: 'node-dev-c',
        name: '图标 C',
        type: 'sensor',
        businessId: 'DEV-C',
        floorId: 'floor-f1',
        linkedObjectId: 'obj-dev-c',
        transform: {
          x: posC2D.x,
          y: posC2D.y,
          rotation: 0,
          width: 44,
          height: 44
        },
        iconColor: '#34d399',
        label: 'C (F1)',
        visible: true
      }
    ],
    effects: [
      {
        id: 'effect-alarm-ripple',
        name: '告警扩散波纹 (GLSL)',
        type: 'custom-glsl',
        enabled: true,
        vertexShader: DEFAULT_ALARM_RIPPLE_VERTEX,
        fragmentShader: DEFAULT_ALARM_RIPPLE_FRAGMENT,
        params: [
          { key: 'uColor', label: '波纹颜色', type: 'color', value: '#ff3b30' },
          { key: 'uSpeed', label: '扩散速度', type: 'number', value: 1.2, min: 0.2, max: 4.0, step: 0.1 },
          { key: 'uRadius', label: '扩散半径', type: 'number', value: 1.0, min: 0.3, max: 1.0, step: 0.05 },
          { key: 'uOpacity', label: '透明度', type: 'number', value: 0.9, min: 0.1, max: 1.0, step: 0.05 }
        ]
      }
    ],
    scripts: [
      {
        id: 'script-editor-batch',
        name: '批量放置设备 (Editor)',
        kind: 'editor',
        code: DEFAULT_EDITOR_SCRIPT,
        enabled: true,
        description: '通过编辑 API 批量新增 DEV-D 和 DEV-E，单次撤销可完整回退'
      },
      {
        id: 'script-runtime-alarm',
        name: '告警与点击联动 (Runtime)',
        kind: 'runtime',
        code: DEFAULT_RUNTIME_SCRIPT,
        enabled: true,
        description: '仅在预览/运行期生效；退出预览后自动清理临时材质变化'
      }
    ],
    linkageRules: [
      {
        id: 'rule-2d-to-3d',
        name: '点选 2D 图标 → 切换楼层并定位 3D',
        enabled: true,
        source: '2d',
        trigger: 'click',
        action: 'focus-3d',
        syncPosition: false
      },
      {
        id: 'rule-3d-to-2d',
        name: '点选 3D 模型 → 切换图纸并选中 2D',
        enabled: true,
        source: '3d',
        trigger: 'click',
        action: 'focus-2d',
        syncPosition: false
      },
      {
        id: 'rule-move-sync',
        name: '位置同步（受开关控制）',
        enabled: true,
        source: '2d',
        trigger: 'move',
        action: 'sync-position',
        syncPosition: true
      }
    ],
    settings: {
      activeFloorId: 'floor-f1',
      syncPositionEnabled: false,
      positionSyncEpsilon: 0.01,
      defaultCamera: {
        position: [13, 12, 15],
        target: [0, 2.2, 0]
      }
    }
  };
}
