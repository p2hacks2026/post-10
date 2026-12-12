import { readFileSync, writeFileSync } from 'node:fs';

const [input, output, upperText, forearmText = upperText, shoulderText = '1'] = process.argv.slice(2);
const [upperArmFactor, forearmFactor, shoulderFactor] = [upperText, forearmText, shoulderText].map(Number);
if (!input || !output || ![upperArmFactor, forearmFactor, shoulderFactor].every(value => Number.isFinite(value) && value > 0)) {
  throw new Error('Usage: node scripts/make-arm-fit-vrm.mjs input.vrm output.vrm upperArmFactor [forearmFactor] [shoulderWidthFactor]');
}

const source = readFileSync(input);
if (source.toString('ascii', 0, 4) !== 'glTF' || source.readUInt32LE(4) !== 2) {
  throw new Error('Expected a GLB 2 VRM');
}
const jsonLength = source.readUInt32LE(12);
const json = JSON.parse(source.toString('utf8', 20, 20 + jsonLength));
const binary = Buffer.from(source.subarray(28 + jsonLength));
const humanoid = json.extensions?.VRM?.humanoid.humanBones;
if (!humanoid || json.nodes.some(node => node.matrix) || json.animations?.length) {
  throw new Error('Expected an unanimated VRM 0.x model with TRS nodes');
}

const bones = new Map(humanoid.map(({ bone, node }) => [bone, node]));
const parents = new Map();
json.nodes.forEach((node, i) => node.children?.forEach(child => parents.set(child, i)));
const changes = new Map();
const zero = [0, 0, 0];

function rotate([x, y, z], [qx, qy, qz, qw]) {
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + qy * tz - qz * ty, y + qw * ty + qz * tx - qx * tz,
    z + qw * tz + qx * ty - qy * tx];
}

function toWorldVector(i, vector) {
  if (i === undefined) return vector;
  const node = json.nodes[i];
  const scaled = vector.map((value, axis) => value * (node.scale?.[axis] ?? 1));
  return toWorldVector(parents.get(i), node.rotation ? rotate(scaled, node.rotation) : scaled);
}

function fromWorldVector(i, vector) {
  if (i === undefined) return vector;
  const node = json.nodes[i];
  const parentVector = fromWorldVector(parents.get(i), vector);
  const local = node.rotation ? rotate(parentVector, node.rotation.map((v, axis) => axis < 3 ? -v : v)) : parentVector;
  return local.map((value, axis) => value / (node.scale?.[axis] ?? 1));
}

function jointPosition(i) {
  if (i === undefined) return zero;
  const parent = parents.get(i);
  const origin = jointPosition(parent);
  const delta = toWorldVector(parent, json.nodes[i].translation ?? zero);
  return origin.map((value, axis) => value + delta[axis]);
}

if (shoulderFactor !== 1) {
  const left = bones.get('leftUpperArm');
  const right = bones.get('rightUpperArm');
  if (left === undefined || right === undefined) throw new Error('Upper arm bones are missing');
  const leftPosition = jointPosition(left);
  const rightPosition = jointPosition(right);
  const halfShift = leftPosition.map((value, axis) => (value - rightPosition[axis]) * (shoulderFactor - 1) / 2);
  for (const [i, sign] of [[left, 1], [right, -1]]) {
    const shift = halfShift.map(value => value * sign);
    const local = fromWorldVector(parents.get(i), shift);
    json.nodes[i].translation = (json.nodes[i].translation ?? zero).map((value, axis) => value + local[axis]);
    changes.set(i, shift);
  }
}

for (const side of ['left', 'right']) {
  for (const [role, parentRole, factor] of [
    ['LowerArm', 'UpperArm', upperArmFactor],
    ['Hand', 'LowerArm', forearmFactor],
  ]) {
    const i = bones.get(side + role);
    const translation = json.nodes[i]?.translation;
    if (!translation || parents.get(i) !== bones.get(side + parentRole)) {
      throw new Error(`Unsupported arm hierarchy: ${side}${role}`);
    }
    changes.set(i, toWorldVector(parents.get(i), translation.map(v => v * (factor - 1))));
    json.nodes[i].translation = translation.map(v => v * factor);
  }
}

function jointOffset(i) {
  if (i === undefined) return zero;
  const parent = jointOffset(parents.get(i));
  const change = changes.get(i);
  return change ? parent.map((value, axis) => value + change[axis]) : parent;
}

function accessor(index, type, componentType, components, bytes) {
  const a = json.accessors[index];
  const view = json.bufferViews[a?.bufferView];
  if (!view || view.buffer !== 0 || a.sparse || a.type !== type || a.componentType !== componentType) {
    throw new Error(`Unsupported accessor ${index}`);
  }
  const start = (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const stride = view.byteStride ?? components * bytes;
  return { a, at: (row, column) => start + row * stride + column * bytes };
}

// Move each weighted vertex with its joints at rest; retain the original weights.
const processed = new Map();
let movedVertices = 0;
for (const [i, node] of json.nodes.entries()) {
  if (node.skin === undefined) continue;
  const offsets = json.skins[node.skin].joints.map(joint => fromWorldVector(i, jointOffset(joint)));
  for (const { attributes: attr } of json.meshes[node.mesh].primitives) {
    const signature = [i, attr.JOINTS_0, attr.WEIGHTS_0].join('/');
    if (processed.has(attr.POSITION)) {
      if (processed.get(attr.POSITION) !== signature) throw new Error('Position table shared by different skin bindings');
      continue;
    }
    processed.set(attr.POSITION, signature);
    const pos = accessor(attr.POSITION, 'VEC3', 5126, 3, 4);
    const joints = accessor(attr.JOINTS_0, 'VEC4', 5123, 4, 2);
    const weights = accessor(attr.WEIGHTS_0, 'VEC4', 5126, 4, 4);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let vertex = 0; vertex < pos.a.count; vertex++) {
      const delta = [0, 0, 0];
      for (let slot = 0; slot < 4; slot++) {
        const weight = binary.readFloatLE(weights.at(vertex, slot));
        if (!weight) continue;
        const offset = offsets[binary.readUInt16LE(joints.at(vertex, slot))];
        for (let axis = 0; axis < 3; axis++) delta[axis] += offset[axis] * weight;
      }
      if (delta.some(v => Math.abs(v) > 1e-9)) movedVertices++;
      for (let axis = 0; axis < 3; axis++) {
        const ptr = pos.at(vertex, axis);
        const value = Math.fround(binary.readFloatLE(ptr) + delta[axis]);
        binary.writeFloatLE(value, ptr);
        min[axis] = Math.min(min[axis], value);
        max[axis] = Math.max(max[axis], value);
      }
    }
    pos.a.min = min;
    pos.a.max = max;
  }
}

// For a joint translated by d, the new inverse bind is oldInverseBind * T(-d).
const rewritten = new Set();
for (const skin of json.skins) {
  if (rewritten.has(skin.inverseBindMatrices)) throw new Error('Shared inverse bind table is unsupported');
  rewritten.add(skin.inverseBindMatrices);
  const matrices = accessor(skin.inverseBindMatrices, 'MAT4', 5126, 16, 4);
  skin.joints.forEach((joint, row) => {
    const offset = jointOffset(joint);
    for (let axis = 0; axis < 4; axis++) {
      const ptr = matrices.at(row, 12 + axis);
      const delta = offset.reduce((sum, value, column) =>
        sum + value * binary.readFloatLE(matrices.at(row, column * 4 + axis)), 0);
      binary.writeFloatLE(binary.readFloatLE(ptr) - delta, ptr);
    }
  });
}

if ([upperArmFactor, forearmFactor, shoulderFactor].some(value => value !== 1) && !movedVertices) {
  throw new Error('No mesh vertices were affected');
}
const data = Buffer.from(JSON.stringify(json));
const length = Math.ceil(data.length / 4) * 4;
const result = Buffer.alloc(28 + length + binary.length, 0x20);
source.copy(result, 0, 0, 20);
result.writeUInt32LE(result.length, 8);
result.writeUInt32LE(length, 12);
data.copy(result, 20);
source.copy(result, 20 + length, 20 + jsonLength, 28 + jsonLength);
binary.copy(result, 28 + length);
writeFileSync(output, result, { flag: 'wx' });
console.log(`Shoulder width ${shoulderFactor}; upper arm ${upperArmFactor}; forearm ${forearmFactor}; ${movedVertices} affected vertices; ${result.length} bytes`);
