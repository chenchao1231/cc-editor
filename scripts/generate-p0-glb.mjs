// Generates a valid, self-contained binary GLB (glTF 2.0) generic device model
// so P0 can verify Three.js GLTFLoader offline with zero external downloads.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(__dirname, '../apps/studio/public/assets/models/device-generic.glb');

// Build a stepped industrial pedestal / generic device box with normals (24 vertices, 36 indices)
const h = 0.55;
const w = 0.45;
const d = 0.45;

// 6 faces * 4 vertices = 24
const positions = new Float32Array([
  // Front (+Z)
  -w, -h,  d,   w, -h,  d,   w,  h,  d,  -w,  h,  d,
  // Back (-Z)
   w, -h, -d,  -w, -h, -d,  -w,  h, -d,   w,  h, -d,
  // Right (+X)
   w, -h,  d,   w, -h, -d,   w,  h, -d,   w,  h,  d,
  // Left (-X)
  -w, -h, -d,  -w, -h,  d,  -w,  h,  d,  -w,  h, -d,
  // Top (+Y)
  -w,  h,  d,   w,  h,  d,   w,  h, -d,  -w,  h, -d,
  // Bottom (-Y)
  -w, -h, -d,   w, -h, -d,   w, -h,  d,  -w, -h,  d
]);

const normals = new Float32Array([
  0, 0, 1,  0, 0, 1,  0, 0, 1,  0, 0, 1,
  0, 0,-1,  0, 0,-1,  0, 0,-1,  0, 0,-1,
  1, 0, 0,  1, 0, 0,  1, 0, 0,  1, 0, 0,
 -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
  0, 1, 0,  0, 1, 0,  0, 1, 0,  0, 1, 0,
  0,-1, 0,  0,-1, 0,  0,-1, 0,  0,-1, 0
]);

const indices = new Uint16Array([
   0,  1,  2,   0,  2,  3,
   4,  5,  6,   4,  6,  7,
   8,  9, 10,   8, 10, 11,
  12, 13, 14,  12, 14, 15,
  16, 17, 18,  16, 18, 19,
  20, 21, 22,  20, 22, 23
]);

const posBuf = Buffer.from(positions.buffer);
const nrmBuf = Buffer.from(normals.buffer);
const idxBuf = Buffer.from(indices.buffer);

// Align BIN buffer chunks to 4-byte boundaries
const pad4 = (len) => (4 - (len % 4)) % 4;
const binBuf = Buffer.concat([
  posBuf,
  Buffer.alloc(pad4(posBuf.length)),
  nrmBuf,
  Buffer.alloc(pad4(nrmBuf.length)),
  idxBuf,
  Buffer.alloc(pad4(idxBuf.length))
]);

const gltf = {
  asset: { version: '2.0', generator: 'cc-3d-editor-p0-generator' },
  scene: 0,
  scenes: [{ name: 'GenericDeviceScene', nodes: [0] }],
  nodes: [{ name: 'GenericDeviceBody', mesh: 0 }],
  materials: [
    {
      name: 'DeviceDefaultMat',
      pbrMetallicRoughness: {
        baseColorFactor: [0.22, 0.74, 0.97, 1.0],
        metallicFactor: 0.35,
        roughnessFactor: 0.4
      }
    }
  ],
  meshes: [
    {
      name: 'GenericDeviceMesh',
      primitives: [
        {
          attributes: { POSITION: 0, NORMAL: 1 },
          indices: 2,
          material: 0
        }
      ]
    }
  ],
  buffers: [{ byteLength: binBuf.length }],
  bufferViews: [
    { buffer: 0, byteOffset: 0, byteLength: posBuf.length, target: 34962 },
    { buffer: 0, byteOffset: posBuf.length, byteLength: nrmBuf.length, target: 34962 },
    { buffer: 0, byteOffset: posBuf.length + nrmBuf.length, byteLength: idxBuf.length, target: 34963 }
  ],
  accessors: [
    {
      bufferView: 0,
      componentType: 5126,
      count: 24,
      type: 'VEC3',
      min: [-w, -h, -d],
      max: [w, h, d]
    },
    { bufferView: 1, componentType: 5126, count: 24, type: 'VEC3' },
    { bufferView: 2, componentType: 5123, count: 36, type: 'SCALAR', min: [0], max: [23] }
  ]
};

const jsonRaw = Buffer.from(JSON.stringify(gltf), 'utf8');
const jsonPad = pad4(jsonRaw.length);
const jsonChunk = Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]); // space-padded JSON

const totalLength = 12 + 8 + jsonChunk.length + 8 + binBuf.length;
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0); // 'glTF'
header.writeUInt32LE(2, 4);          // version 2
header.writeUInt32LE(totalLength, 8);

const jsonHeader = Buffer.alloc(8);
jsonHeader.writeUInt32LE(jsonChunk.length, 0);
jsonHeader.writeUInt32LE(0x4e4f534a, 4); // 'JSON'

const binHeader = Buffer.alloc(8);
binHeader.writeUInt32LE(binBuf.length, 0);
binHeader.writeUInt32LE(0x004e4942, 4); // 'BIN\0'

const glb = Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binBuf]);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, glb);
console.log(`Generated ${outPath} (${glb.length} bytes)`);
