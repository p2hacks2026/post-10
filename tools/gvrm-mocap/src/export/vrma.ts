// VRMA(VRM Animation 1.0)の書き出し。
// VRMA は glTF(.glb)に VRMC_vrm_animation 拡張を付けたもので、
// 「どのノードがどのヒューマノイドボーンか」の対応表を持つ。
// https://github.com/vrm-c/vrm-specification/tree/master/specification/VRMC_vrm_animation-1.0
//
// ノードの初期回転はすべて 0(T ポーズ)にしているので、回転トラックの値は
// そのまま VRM 正規化ボーンのローカル回転になる。
import { Euler, Quaternion } from 'three';
import { EXPRESSION_PRESETS, FINGER_BONES, type FingerBoneName, type MotionFrame, type VrmBoneName } from '../types';
import { FINGER_SKELETON, SKELETON, SKELETON_HIP_HEIGHT, childrenOf } from './skeleton';

/** 表情の値がこれより大きくなったプリセットだけ、トラックを書く */
const EXPRESSION_EPS = 1e-3;

const FLOAT = 5126;

/** glTF のバイナリ(GLB)を組み立てる小さな書き出し器 */
class GlbBuilder {
  private chunks: Uint8Array[] = [];
  private byteLength = 0;
  bufferViews: object[] = [];
  accessors: object[] = [];

  /** Float32 の配列を追加して accessor 番号を返す */
  addFloats(data: Float32Array, type: 'SCALAR' | 'VEC3' | 'VEC4', withMinMax = false): number {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    this.bufferViews.push({ buffer: 0, byteOffset: this.byteLength, byteLength: bytes.byteLength });
    this.chunks.push(bytes);
    this.byteLength += bytes.byteLength; // Float32 なので 4 の倍数を保つ
    const comps = { SCALAR: 1, VEC3: 3, VEC4: 4 }[type];
    const accessor: Record<string, unknown> = {
      bufferView: this.bufferViews.length - 1,
      componentType: FLOAT,
      count: data.length / comps,
      type,
    };
    if (withMinMax) {
      const min = new Array(comps).fill(Infinity);
      const max = new Array(comps).fill(-Infinity);
      for (let i = 0; i < data.length; i++) {
        min[i % comps] = Math.min(min[i % comps], data[i]);
        max[i % comps] = Math.max(max[i % comps], data[i]);
      }
      accessor.min = min;
      accessor.max = max;
    }
    this.accessors.push(accessor);
    return this.accessors.length - 1;
  }

  build(json: Record<string, unknown>): ArrayBuffer {
    const bin = new Uint8Array(this.byteLength);
    let o = 0;
    for (const c of this.chunks) {
      bin.set(c, o);
      o += c.byteLength;
    }
    const full = { ...json, buffers: [{ byteLength: bin.byteLength }], bufferViews: this.bufferViews, accessors: this.accessors };
    let jsonBytes = new TextEncoder().encode(JSON.stringify(full));
    const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4;
    const binPad = (4 - (bin.byteLength % 4)) % 4;
    const jsonLen = jsonBytes.byteLength + jsonPad;
    const binLen = bin.byteLength + binPad;
    const total = 12 + 8 + jsonLen + 8 + binLen;
    const out = new ArrayBuffer(total);
    const view = new DataView(out);
    const u8 = new Uint8Array(out);
    view.setUint32(0, 0x46546c67, true); // 'glTF'
    view.setUint32(4, 2, true);
    view.setUint32(8, total, true);
    view.setUint32(12, jsonLen, true);
    view.setUint32(16, 0x4e4f534a, true); // 'JSON'
    u8.set(jsonBytes, 20);
    u8.fill(0x20, 20 + jsonBytes.byteLength, 20 + jsonLen); // JSON はスペースで埋める
    const binStart = 20 + jsonLen;
    view.setUint32(binStart, binLen, true);
    view.setUint32(binStart + 4, 0x004e4942, true); // 'BIN'
    u8.set(bin, binStart + 8);
    jsonBytes = new Uint8Array(0);
    return out;
  }
}

export interface VrmaOptions {
  /** 本人の腰の高さ(m)。キャリブレーション値 */
  hipHeight: number;
  fps: number;
  name?: string;
}

/** 固定 fps に変換済み(bake 済み)のフレームから .vrma を作る */
export function exportVRMA(frames: MotionFrame[], opt: VrmaOptions): ArrayBuffer {
  if (frames.length === 0) throw new Error('書き出すフレームがありません');
  const scale = opt.hipHeight / SKELETON_HIP_HEIGHT;

  // ノード(骨格の階層順)
  const order: VrmBoneName[] = [];
  const nodes: Record<string, unknown>[] = [];
  const indexOf = new Map<VrmBoneName, number>();
  const visit = (parent: VrmBoneName | null) => {
    for (const bone of childrenOf(parent)) {
      indexOf.set(bone.name, order.length);
      order.push(bone.name);
      nodes.push({ name: bone.name });
      visit(bone.name);
    }
  };
  visit(null);
  for (const bone of SKELETON) {
    const node = nodes[indexOf.get(bone.name)!];
    node.translation = bone.name === 'hips' ? [0, opt.hipHeight, 0] : bone.offset.map((v) => v * scale);
    const kids = childrenOf(bone.name).map((c) => indexOf.get(c.name)!);
    if (kids.length) node.children = kids;
  }

  // 指(手がオンで、手が映ったときだけ)。手の骨の子として足す
  const hasFingers = frames.some((f) => f.fingers);
  const fingerIndex = new Map<FingerBoneName, number>();
  if (hasFingers) {
    for (const bone of FINGER_SKELETON) {
      fingerIndex.set(bone.name, nodes.length);
      nodes.push({ name: bone.name, translation: bone.offset.map((v) => v * scale) });
    }
    for (const bone of FINGER_SKELETON) {
      const parent = nodes[(fingerIndex.get(bone.parent as FingerBoneName) ?? indexOf.get(bone.parent as VrmBoneName))!];
      ((parent.children ??= []) as number[]).push(fingerIndex.get(bone.name)!);
    }
  }

  const glb = new GlbBuilder();
  const times = glb.addFloats(Float32Array.from(frames, (f) => f.t), 'SCALAR', true);
  const samplers: object[] = [];
  const channels: object[] = [];

  for (const bone of order) {
    const rot = new Float32Array(frames.length * 4);
    frames.forEach((f, i) => rot.set(f.rotations[bone], i * 4));
    samplers.push({ input: times, output: glb.addFloats(rot, 'VEC4'), interpolation: 'LINEAR' });
    channels.push({ sampler: samplers.length - 1, target: { node: indexOf.get(bone), path: 'rotation' } });
  }
  if (hasFingers) {
    for (const bone of FINGER_BONES) {
      const rot = new Float32Array(frames.length * 4);
      frames.forEach((f, i) => rot.set(f.fingers?.[bone] ?? [0, 0, 0, 1], i * 4));
      samplers.push({ input: times, output: glb.addFloats(rot, 'VEC4'), interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: fingerIndex.get(bone), path: 'rotation' } });
    }
  }
  const pos = new Float32Array(frames.length * 3);
  frames.forEach((f, i) => pos.set(f.hipsPosition, i * 3));
  samplers.push({ input: times, output: glb.addFloats(pos, 'VEC3'), interpolation: 'LINEAR' });
  channels.push({ sampler: samplers.length - 1, target: { node: indexOf.get('hips'), path: 'translation' } });

  const humanBones: Record<string, { node: number }> = {};
  for (const bone of order) humanBones[bone] = { node: indexOf.get(bone)! };
  for (const [name, node] of fingerIndex) humanBones[name] = { node };

  // 表情(顔がオンで、顔が映ったときだけ)。プリセットごとのノードの translation.x を重みとして動かす。
  // 視線は lookAt ノードの回転だけで表す(look 系のプリセットは入れない。表情で視線を動かすアバターで二重にかかるため)
  const sceneNodes: number[] = [indexOf.get('hips')!];
  const extension: Record<string, unknown> = { specVersion: '1.0', humanoid: { humanBones } };
  if (frames.some((f) => f.expressions)) {
    const preset: Record<string, { node: number }> = {};
    for (const name of EXPRESSION_PRESETS) {
      if (!frames.some((f) => (f.expressions?.[name] ?? 0) > EXPRESSION_EPS)) continue;
      const node = nodes.length;
      nodes.push({ name });
      sceneNodes.push(node);
      preset[name] = { node };
      const w = new Float32Array(frames.length * 3);
      frames.forEach((f, i) => (w[i * 3] = f.expressions?.[name] ?? 0));
      samplers.push({ input: times, output: glb.addFloats(w, 'VEC3'), interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node, path: 'translation' } });
    }
    if (Object.keys(preset).length) extension.expressions = { preset };
    // lookAt ノード: 回転(YXZ オイラー)の y がヨー、x がピッチ(度)。three-vrm の VRMLookAtQuaternionProxy と同じ約束
    const lookNode = nodes.length;
    nodes.push({ name: 'lookAt' });
    sceneNodes.push(lookNode);
    const look = new Float32Array(frames.length * 4);
    const q = new Quaternion();
    const e = new Euler(0, 0, 0, 'YXZ');
    frames.forEach((f, i) => {
      e.set(((f.expressions?.lookPitch ?? 0) * Math.PI) / 180, ((f.expressions?.lookYaw ?? 0) * Math.PI) / 180, 0, 'YXZ');
      look.set(q.setFromEuler(e).toArray(), i * 4);
    });
    samplers.push({ input: times, output: glb.addFloats(look, 'VEC4'), interpolation: 'LINEAR' });
    channels.push({ sampler: samplers.length - 1, target: { node: lookNode, path: 'rotation' } });
    extension.lookAt = { node: lookNode };
  }

  return glb.build({
    asset: { version: '2.0', generator: 'gvrm-mocap' },
    scene: 0,
    scenes: [{ nodes: sceneNodes }],
    nodes,
    animations: [{ name: opt.name ?? 'mocap', channels, samplers }],
    extensionsUsed: ['VRMC_vrm_animation'],
    extensions: { VRMC_vrm_animation: extension },
  });
}
