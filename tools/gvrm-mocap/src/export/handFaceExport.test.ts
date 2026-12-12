import { describe, expect, it } from 'vitest';
import { AnimationClip, Euler, Quaternion, QuaternionKeyframeTrack, type Group } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { BVHLoader } from 'three/examples/jsm/loaders/BVHLoader.js';
import { VRMAnimationLoaderPlugin, type VRMAnimation } from '@pixiv/three-vrm-animation';
import { bake } from './resample';
import { exportVRMA } from './vrma';
import { exportMixamoFBX, exportMixamoFBXBinary } from './fbx';
import { exportBVH } from './bvh';
import { blendSmoothedRange } from '../solve/solver';
import { fingersFromParams } from '../solve/fingers';
import { handParams } from '../test/syntheticHand';
import { EXPRESSION_KEYS, FINGER_BONES, SOLVED_BONES, type ExpressionKey, type MotionFrame, type Quat, type VrmBoneName } from '../types';

const deg = (d: number) => (d * Math.PI) / 180;
const ident = (): Record<VrmBoneName, Quat> => Object.fromEntries(SOLVED_BONES.map((b) => [b, [0, 0, 0, 1]])) as Record<VrmBoneName, Quat>;
const zeroExpr = () => Object.fromEntries(EXPRESSION_KEYS.map((k) => [k, 0])) as Record<ExpressionKey, number>;

/** 不規則な間隔(カメラ相当)で、指を曲げ伸ばし・まばたき・口の開閉・視線の移動をするモーション。withHands / withFace で付けるものを選ぶ */
function makeFrames(withHands = true, withFace = true): MotionFrame[] {
  const frames: MotionFrame[] = [];
  let t = 0;
  for (let i = 0; i < 40; i++) {
    t += i % 3 === 0 ? 0.04 : 0.03;
    const bend = 80 * (0.5 + 0.5 * Math.sin(i / 5));
    const f: MotionFrame = { t, rotations: ident(), hipsPosition: [0.01 * i, 0.95, 0], confidence: 1 };
    if (withHands) {
      const p = handParams({ flex: { Index: [bend, bend, bend / 2], Middle: [bend / 2, bend / 2, 10] }, thumb: [bend / 2, bend / 2] });
      f.fingers = { ...fingersFromParams(p, 'left'), ...fingersFromParams(p, 'right') };
    }
    if (withFace) {
      f.expressions = { ...zeroExpr(), blink: i === 20 ? 1 : 0, aa: 0.5 + 0.5 * Math.sin(i / 3), surprised: 0.3, lookYaw: i - 20, lookPitch: 10 };
    }
    frames.push(f);
  }
  return frames;
}
const opt = { hipHeight: 0.95, fps: 30 };

describe('bake(fps 変換)で指と表情が残る', () => {
  const src = makeFrames();
  it.each([30, 60, 24])('%d fps に変換しても、全フレームに指(30 本)と表情がある', (fps) => {
    const out = bake(src, { fps, rootMode: 'move' });
    expect(out.length).toBeGreaterThan(10);
    for (const f of out) {
      expect(Object.keys(f.fingers!).sort()).toEqual([...FINGER_BONES].sort());
      expect(Object.keys(f.expressions!).sort()).toEqual([...EXPRESSION_KEYS].sort());
    }
  });

  it('補間: 指は slerp、表情は線形(2 フレームの真ん中の値になる)', () => {
    const a = src[10];
    const b = src[11];
    const mid = (a.t + b.t) / 2;
    // fps 変換のコマの時刻 mid ちょうどのコマを作るため、2 つだけのフレーム列を 1/(b.t-a.t) × 2 fps の 3 コマにする
    const out = bake([a, b], { fps: 2 / (b.t - a.t), rootMode: 'move' });
    expect(out.length).toBe(3);
    expect(out[1].t).toBeCloseTo(mid - a.t, 6);
    for (const key of EXPRESSION_KEYS) expect(out[1].expressions![key]).toBeCloseTo((a.expressions![key] + b.expressions![key]) / 2, 6);
    const half = new Quaternion(...a.fingers!.leftIndexProximal).slerp(new Quaternion(...b.fingers!.leftIndexProximal), 0.5);
    expect(new Quaternion(...out[1].fingers!.leftIndexProximal).angleTo(half)).toBeLessThan(1e-6);
  });

  it('指も、隣のフレームとクォータニオンの符号がそろう(遠回りしない)', () => {
    const flipped = makeFrames().map((f, i) => (i % 2 ? { ...f, fingers: Object.fromEntries(FINGER_BONES.map((b) => [b, f.fingers![b].map((v) => -v)])) as MotionFrame['fingers'] } : f));
    const out = bake(flipped, { fps: 30, rootMode: 'move' });
    for (let k = 1; k < out.length; k++) {
      const p = out[k - 1].fingers!.leftIndexProximal;
      const q = out[k].fingers!.leftIndexProximal;
      expect(p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3]).toBeGreaterThan(0);
    }
  });

  it('手・顔がない動きは、今までどおり(キーが増えない)', () => {
    const out = bake(makeFrames(false, false), { fps: 30, rootMode: 'move' });
    expect(out.every((f) => !('fingers' in f) && !('expressions' in f))).toBe(true);
  });
});

describe('blendSmoothedRange(選択範囲だけに平滑化)で指と表情が残り、混ざる', () => {
  it('範囲の境目で、指は slerp・表情は線形に混ざる。範囲の内側・外側はどちらかの値のまま', () => {
    const plain = makeFrames().map((f) => ({ ...f, fingers: { ...f.fingers!, leftIndexProximal: [0, 0, 0, 1] as Quat }, expressions: { ...zeroExpr(), aa: 0 } }));
    const smooth = makeFrames().map((f) => ({ ...f, fingers: { ...f.fingers!, leftIndexProximal: [0, 0, Math.sin(deg(30)), Math.cos(deg(30))] as Quat }, expressions: { ...zeroExpr(), aa: 1 } }));
    const start = plain[15].t;
    const end = plain[35].t;
    const out = blendSmoothedRange(smooth, plain, start, end);
    expect(out.length).toBe(smooth.length);
    expect(out[25].expressions!.aa).toBe(1);
    expect(out[2].expressions!.aa).toBe(0);
    const k = out.findIndex((f) => f.t >= start); // 境目ちょうど = 半分
    const w = out[k].expressions!.aa;
    expect(w).toBeGreaterThan(0.3);
    expect(w).toBeLessThan(0.7);
    // slerp なので、角度も同じ割合
    const ang = (new Quaternion(...out[k].fingers!.leftIndexProximal).angleTo(new Quaternion()) * 180) / Math.PI;
    expect(ang).toBeCloseTo(60 * w, 3);
    expect(Object.keys(out[k].fingers!).length).toBe(30);
  });
});

describe('VRMA の書き出し(手・顔)', () => {
  const baked = bake(makeFrames(), { fps: 30, rootMode: 'move' });
  const glb = exportVRMA(baked, opt);
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
  const load = loader.parseAsync(glb, '').then((gltf) => (gltf.userData.vrmAnimations as VRMAnimation[])[0]);

  it('three-vrm-animation で読み戻すと、指 30 本の回転トラックがあり、値が一致する', async () => {
    const anim = await load;
    const names = [...anim.humanoidTracks.rotation.keys()];
    for (const b of FINGER_BONES) expect(names, b).toContain(b);
    const k = 12;
    const track = anim.humanoidTracks.rotation.get('leftIndexProximal') as QuaternionKeyframeTrack;
    expect(track.times.length).toBe(baked.length);
    expect(new Quaternion().fromArray(track.values as unknown as number[], k * 4).angleTo(new Quaternion(...baked[k].fingers!.leftIndexProximal))).toBeLessThan(1e-3);
  });

  it('表情トラック: 動いたプリセットだけ入り、値は重みと一致する。look 系のプリセットは入らない', async () => {
    const anim = await load;
    const keys = [...anim.expressionTracks.preset.keys()].sort();
    expect(keys).toEqual(['aa', 'blink', 'surprised']);
    const aa = anim.expressionTracks.preset.get('aa')!;
    expect(aa.values.length).toBe(baked.length);
    expect(aa.values[7]).toBeCloseTo(baked[7].expressions!.aa, 5);
    expect(anim.expressionTracks.preset.has('lookUp' as never)).toBe(false);
    expect(anim.expressionTracks.custom.size).toBe(0);
  });

  it('lookAt ノードの回転(YXZ オイラーの y = ヨー、x = ピッチ)として視線が入る', async () => {
    const anim = await load;
    const track = anim.lookAtTrack as QuaternionKeyframeTrack;
    expect(track).toBeTruthy();
    const k = 5;
    const e = new Euler().setFromQuaternion(new Quaternion().fromArray(track.values as unknown as number[], k * 4), 'YXZ');
    expect((e.y * 180) / Math.PI).toBeCloseTo(baked[k].expressions!.lookYaw, 3);
    expect((e.x * 180) / Math.PI).toBeCloseTo(baked[k].expressions!.lookPitch, 3);
  });

  it('手・顔がなければ、今までと同じファイル(指のノードも lookAt もない)', () => {
    const plain = exportVRMA(bake(makeFrames(false, false), { fps: 30, rootMode: 'move' }), opt);
    const json = JSON.parse(new TextDecoder().decode(new Uint8Array(plain, 20, new DataView(plain).getUint32(12, true))).trim());
    expect(json.nodes.length).toBe(17);
    expect(json.extensions.VRMC_vrm_animation.lookAt).toBeUndefined();
    expect(json.extensions.VRMC_vrm_animation.expressions).toBeUndefined();
    expect(Object.keys(json.extensions.VRMC_vrm_animation.humanoid.humanBones).length).toBe(17);
  });

  it('顔だけ・手だけでも書き出せる', () => {
    const faceOnly = exportVRMA(bake(makeFrames(false, true), { fps: 30, rootMode: 'move' }), opt);
    const handOnly = exportVRMA(bake(makeFrames(true, false), { fps: 30, rootMode: 'move' }), opt);
    expect(faceOnly.byteLength).toBeGreaterThan(0);
    expect(handOnly.byteLength).toBeGreaterThan(faceOnly.byteLength - 1);
  });
});

const baked = bake(makeFrames(), { fps: 30, rootMode: 'move' });
const parsers: [string, () => Group][] = [
  ['ASCII', () => new FBXLoader().parse(new TextEncoder().encode(exportMixamoFBX(baked, opt)).buffer as ArrayBuffer, '')],
  ['binary', () => new FBXLoader().parse(exportMixamoFBXBinary(baked, opt), '')],
];

describe.each(parsers)('FBX の書き出し(%s)に指が入る', (_, parse) => {
  const group = parse();
  const clip = AnimationClip.findByName(group.animations, 'mixamo.com');

  it('指の骨が Mixamo の名前で入り(5 本 × 3 + 末端 = 40 本)、骨は計 65 本', () => {
    const bones: string[] = [];
    group.traverse((o) => o.name.startsWith('mixamorig') && bones.push(o.name));
    expect(bones.length).toBe(65);
    for (const side of ['Left', 'Right']) {
      for (const f of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']) {
        for (const n of [1, 2, 3, 4]) expect(bones, `${side}${f}${n}`).toContain(`mixamorig${side}Hand${f}${n}`);
      }
    }
    // 親子: 指の 1 番は手の子、2 番は 1 番の子
    expect(group.getObjectByName('mixamorigLeftHandIndex1')!.parent!.name).toBe('mixamorigLeftHand');
    expect(group.getObjectByName('mixamorigLeftHandIndex2')!.parent!.name).toBe('mixamorigLeftHandIndex1');
    expect(group.getObjectByName('mixamorigRightHandPinky4')!.parent!.name).toBe('mixamorigRightHandPinky3');
  });

  it('指の 1〜3 番にだけ回転トラックがあり、全フレームにキーがあって値が一致する(末端の 4 番にはない)', () => {
    const track = clip.tracks.find((t) => t.name === 'mixamorigLeftHandIndex2.quaternion')!;
    expect(track.times.length).toBe(baked.length);
    const k = 15;
    const got = new Quaternion().fromArray(track.values as unknown as number[], k * 4);
    expect(got.angleTo(new Quaternion(...baked[k].fingers!.leftIndexIntermediate))).toBeLessThan(1e-3);
    expect(clip.tracks.some((t) => t.name.startsWith('mixamorigLeftHandIndex4.'))).toBe(false);
    expect(clip.tracks.filter((t) => /Hand(Thumb|Index|Middle|Ring|Pinky)[123]\.quaternion$/.test(t.name)).length).toBe(30);
  });

  it('表情は FBX に入らない(トラックは骨のものだけ)', () => {
    expect(clip.tracks.every((t) => t.name.startsWith('mixamorig'))).toBe(true);
  });
});

describe('BVH の書き出し(手がオンのときだけ指が入る)', () => {
  it('指の関節が Mixamo の名前で入り、three.js の BVHLoader で読めて回転が一致する', () => {
    const text = exportBVH(baked, opt);
    const result = new BVHLoader().parse(text);
    const names = result.skeleton.bones.map((b) => b.name).filter((n) => n !== 'ENDSITE'); // End Site を除く
    expect(names.length).toBe(17 + 30);
    expect(names).toContain('LeftHandIndex1');
    expect(names).toContain('RightHandPinky3');
    const track = result.clip.tracks.find((t) => t.name === 'LeftHandIndex2.quaternion') as QuaternionKeyframeTrack;
    const k = 20;
    expect(new Quaternion().fromArray(track.values as unknown as number[], k * 4).angleTo(new Quaternion(...baked[k].fingers!.leftIndexIntermediate))).toBeLessThan(1e-3);
  });

  it('手がオフなら今までどおり(17 本)', () => {
    const result = new BVHLoader().parse(exportBVH(bake(makeFrames(false, true), { fps: 30, rootMode: 'move' }), opt));
    expect(result.skeleton.bones.map((b) => b.name).filter((n) => n !== 'ENDSITE').length).toBe(17);
  });
});
