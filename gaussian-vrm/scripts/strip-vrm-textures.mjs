import { readFileSync, writeFileSync } from 'node:fs';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  throw new Error('Usage: node scripts/strip-vrm-textures.mjs input.vrm output.vrm');
}

const source = readFileSync(input);
const jsonLength = source.readUInt32LE(12);
const binaryOffset = 28 + jsonLength;
if (source.toString('ascii', 0, 4) !== 'glTF' || source.readUInt32LE(4) !== 2 ||
    source.readUInt32LE(8) !== source.length || source.toString('ascii', 16, 20) !== 'JSON' ||
    source.readUInt32LE(binaryOffset - 8) !== source.length - binaryOffset ||
    source.toString('ascii', binaryOffset - 4, binaryOffset) !== 'BIN\0') {
  throw new Error('Expected a GLB 2 VRM with an embedded BIN chunk');
}

const model = JSON.parse(source.toString('utf8', 20, 20 + jsonLength));
const vrm = model.extensions?.VRM;
if (!vrm || model.buffers?.length !== 1 || model.buffers[0].uri ||
    model.extensionsUsed?.some(name => name !== 'VRM' && name !== 'KHR_materials_unlit')) {
  throw new Error('Expected the bundled VRM 0.x model format');
}

const imageViews = new Set(model.images?.map(image => image.bufferView));
const viewIndices = new Map();
const views = [];
const chunks = [];
let binaryLength = 0;
for (const [index, view] of model.bufferViews.entries()) {
  if (imageViews.has(index)) continue;
  const start = binaryOffset + (view.byteOffset ?? 0);
  viewIndices.set(index, views.length);
  views.push({ ...view, byteOffset: binaryLength });
  const end = start + view.byteLength;
  if (end > source.length) throw new Error(`Invalid buffer view ${index}`);
  const padding = (4 - view.byteLength % 4) % 4;
  chunks.push(source.subarray(start, end), Buffer.alloc(padding));
  binaryLength += view.byteLength + padding;
}

for (const accessor of model.accessors) {
  for (const reference of [accessor, accessor.sparse?.indices, accessor.sparse?.values]) {
    if (reference?.bufferView === undefined) continue;
    const index = viewIndices.get(reference.bufferView);
    if (index === undefined) throw new Error('An accessor refers to a removed or missing buffer view');
    reference.bufferView = index;
  }
}

model.bufferViews = views;
model.buffers[0].byteLength = binaryLength;
delete model.images;
delete model.textures;
delete model.samplers;
delete vrm.meta.texture;
for (const material of vrm.materialProperties) delete material.textureProperties;
for (const material of model.materials) {
  for (const property of ['normalTexture', 'occlusionTexture', 'emissiveTexture']) delete material[property];
  if (material.pbrMetallicRoughness) {
    delete material.pbrMetallicRoughness.baseColorTexture;
    delete material.pbrMetallicRoughness.metallicRoughnessTexture;
  }
}

const json = Buffer.from(JSON.stringify(model));
const jsonPadding = Buffer.alloc((4 - json.length % 4) % 4, 0x20);
const header = Buffer.from(source.subarray(0, 20));
header.writeUInt32LE(28 + json.length + jsonPadding.length + binaryLength, 8);
header.writeUInt32LE(json.length + jsonPadding.length, 12);
const binHeader = Buffer.from(source.subarray(binaryOffset - 8, binaryOffset));
binHeader.writeUInt32LE(binaryLength);
const result = Buffer.concat([header, json, jsonPadding, binHeader, ...chunks]);
writeFileSync(output, result, { flag: 'wx' });
console.log(`${source.length} -> ${result.length} bytes`);
