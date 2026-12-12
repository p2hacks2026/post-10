import { describe, expect, it } from 'vitest';
import { AnimationClip, Euler, Group, Object3D, Quaternion, QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack } from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { bake } from '../export/resample';
import { exportMixamoFBXBinary } from '../export/fbx';
import { fingersFromParams } from '../solve/fingers';
import { handParams } from '../test/syntheticHand';
import { FINGER_BONES, SOLVED_BONES, type MotionFrame, type Quat, type VrmBoneName } from '../types';
import { loadMixamoAnimation, mixamoToVRMAnimation } from './mixamoClip';

const deg = (d: number) => (d * Math.PI) / 180;
const quat = (x: number, y: number, z: number): Quat => {
  const q = new Quaternion().setFromEuler(new Euler(deg(x), deg(y), deg(z)));
  return [q.x, q.y, q.z, q.w];
};

/** 体を大きく動かし、指を曲げ伸ばしするモーション(腰は前後左右に動く) */
function makeFrames(): MotionFrame[] {
  return Array.from({ length: 31 }, (_, i) => {
    const rotations = Object.fromEntries(SOLVED_BONES.map((b) => [b, [0, 0, 0, 1]])) as Record<VrmBoneName, Quat>;
    rotations.hips = quat(0, i * 6, 0);
    rotations.neck = quat(10, 170 - i, 20);
    rotations.leftUpperArm = quat(30, 0, -60 + 3 * i);
    rotations.rightLowerArm = quat(0, 120, 0);
    rotations.leftUpperLeg = quat(-80 + 4 * i, 30, 10);
    const bend = 80 * (0.5 + 0.5 * Math.sin(i / 5));
    const p = handParams({ flex: { Index: [bend, bend, bend / 2], Middle: [bend / 2, bend / 2, 10] }, thumb: [bend / 2, bend / 2] });
    return { t: i / 30, rotations, hipsPosition: [0.3 + 0.01 * i, 0.95, -0.02 * i], confidence: 1, fingers: { ...fingersFromParams(p, 'left'), ...fingersFromParams(p, 'right') } };
  });
}

const frames = bake(makeFrames(), { fps: 30, rootMode: 'move' });
const fbx = exportMixamoFBXBinary(frames, { hipHeight: 0.95, fps: 30 });
const parse = () => {
  const group = new FBXLoader().parse(fbx, '');
  return { group, clip: AnimationClip.findByName(group.animations, 'mixamo.com')! };
};

/** トラックの k 番目のキーの回転 */
const keyQ = (t: QuaternionKeyframeTrack, k: number) => new Quaternion().fromArray(t.values as unknown as number[], k * 4);

describe('Mixamo の FBX → VRMAnimation(このツールの書き出しで往復)', () => {
  const { anim, hasHips } = loadMixamoAnimation(fbx);

  it('体の骨の回転が、元の MotionFrame と 0.5° 以内', () => {
    for (const bone of SOLVED_BONES) {
      const t = anim.humanoidTracks.rotation.get(bone)!;
      expect(t, bone).toBeDefined();
      frames.forEach((f, k) => expect(keyQ(t, k).angleTo(new Quaternion(...f.rotations[bone])), `${bone} #${k}`).toBeLessThan(deg(0.5)));
    }
  });

  it('指の骨(Thumb1〜3 → metacarpal / proximal / distal など)も 0.5° 以内', () => {
    for (const bone of FINGER_BONES) {
      const t = anim.humanoidTracks.rotation.get(bone)!;
      expect(t, bone).toBeDefined();
      frames.forEach((f, k) => expect(keyQ(t, k).angleTo(new Quaternion(...f.fingers![bone])), `${bone} #${k}`).toBeLessThan(deg(0.5)));
    }
  });

  it('腰の位置が m で 1 cm 以内。長さと、休め姿勢の腰の高さ(m)も入る', () => {
    expect(hasHips).toBe(true);
    const t = anim.humanoidTracks.translation.get('hips')!;
    frames.forEach((f, k) => {
      for (let a = 0; a < 3; a++) expect(Math.abs(t.values[k * 3 + a] - f.hipsPosition[a])).toBeLessThan(0.01);
    });
    expect(anim.duration).toBeCloseTo(frames.at(-1)!.t, 3);
    expect(anim.restHipsPosition.y).toBeCloseTo(0.95, 2);
  });

  it('親に回転がない FBX では、腰の位置はキーの値 × 0.01 と完全に一致する(親を無視するやり方と同じ)', () => {
    const { clip } = parse();
    const local = clip.tracks.find((t) => t.name === 'mixamorigHips.position')!;
    expect(Array.from(anim.humanoidTracks.translation.get('hips')!.values)).toEqual(Array.from(Float32Array.from(local.values, (v) => v * 0.01)));
  });
});

describe('骨の名前の違い', () => {
  /** ノード名とトラック名の 'mixamorig' を書き換える */
  function renamed(prefix: string) {
    const { group, clip } = parse();
    group.traverse((o) => (o.name = o.name.replace(/^mixamorig/, prefix)));
    for (const t of clip.tracks) t.name = t.name.replace(/^mixamorig/, prefix);
    return mixamoToVRMAnimation(group, clip).anim;
  }
  const base = renamed('mixamorig');

  it.each([['mixamorig:'], ['mixamorig1:'], ['mixamorig1'], ['']])('「%s」でも同じ結果', (prefix) => {
    const a = renamed(prefix);
    expect([...a.humanoidTracks.rotation.keys()].sort()).toEqual([...base.humanoidTracks.rotation.keys()].sort());
    for (const [bone, t] of base.humanoidTracks.rotation) expect(Array.from(a.humanoidTracks.rotation.get(bone)!.values)).toEqual(Array.from(t.values));
    expect(Array.from(a.humanoidTracks.translation.get('hips')!.values)).toEqual(Array.from(base.humanoidTracks.translation.get('hips')!.values));
  });
});

describe('対応しない FBX・腰のない FBX', () => {
  it('回転のトラックが 1 本も VRM の骨に対応しなければ、分かりやすいエラー', () => {
    const root = new Group();
    const foo = new Object3D();
    foo.name = 'Wheel';
    root.add(foo);
    const clip = new AnimationClip('a', 1, [new QuaternionKeyframeTrack('Wheel.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])]);
    expect(() => mixamoToVRMAnimation(root, clip)).toThrow(/VRM の骨に対応する回転のトラックがありません/);
  });

  it('腰の位置のトラックがなくても変換でき、hasHips が false(移動なしで再生)', () => {
    const { group, clip } = parse();
    clip.tracks = clip.tracks.filter((t) => t.name !== 'mixamorigHips.position');
    const r = mixamoToVRMAnimation(group, clip);
    expect(r.hasHips).toBe(false);
    expect(r.anim.humanoidTracks.translation.size).toBe(0);
    expect(r.anim.humanoidTracks.rotation.get('hips')).toBeDefined();
    expect(r.anim.restHipsPosition.y).toBeCloseTo(0.95, 2);
  });
});

describe('親(Armature)に回転・拡大縮小がある FBX', () => {
  it('X 軸 90° + 100 倍の親を挟んでも、腰の移動の向きと量・回転が、親なしと同じ', () => {
    const plain = (() => {
      const { group, clip } = parse();
      return mixamoToVRMAnimation(group, clip).anim;
    })();
    // Blender で書き出し直したときのように、Hips の上に回転・拡大縮小のある Armature を挟む。ワールドの姿勢は変えない(ローカルの値を逆に変換する)
    const { group, clip } = parse();
    const hips = group.getObjectByName('mixamorigHips')!;
    const parent = hips.parent!;
    const arm = new Object3D();
    arm.name = 'Armature';
    arm.quaternion.setFromEuler(new Euler(deg(90), 0, 0));
    arm.scale.setScalar(100);
    parent.add(arm);
    arm.add(hips);
    group.updateMatrixWorld(true);
    const inv = arm.matrixWorld.clone().invert();
    const invQ = arm.quaternion.clone().invert();
    hips.position.applyMatrix4(inv);
    hips.quaternion.premultiply(invQ);
    const pos = clip.tracks.find((t) => t.name === 'mixamorigHips.position') as VectorKeyframeTrack;
    for (let i = 0; i < pos.values.length; i += 3) new Vector3().fromArray(pos.values, i).applyMatrix4(inv).toArray(pos.values, i);
    const rot = clip.tracks.find((t) => t.name === 'mixamorigHips.quaternion') as QuaternionKeyframeTrack;
    for (let i = 0; i < rot.values.length; i += 4) new Quaternion().fromArray(rot.values, i).premultiply(invQ).toArray(rot.values, i);
    expect(pos.values[1]).toBeLessThan(0.1); // ローカルの値は本当に変わっている(cm ÷ 100)

    const a = mixamoToVRMAnimation(group, clip).anim;
    const [t0, t1] = [plain.humanoidTracks.translation.get('hips')!, a.humanoidTracks.translation.get('hips')!];
    t0.values.forEach((v, i) => expect(t1.values[i]).toBeCloseTo(v, 4));
    expect(a.restHipsPosition.distanceTo(plain.restHipsPosition)).toBeLessThan(1e-5);
    for (const [bone, t] of plain.humanoidTracks.rotation) {
      const u = a.humanoidTracks.rotation.get(bone)!;
      for (let k = 0; k < t.times.length; k++) expect(keyQ(u, k).angleTo(keyQ(t, k)), `${bone} #${k}`).toBeLessThan(deg(0.1)); // Float32 に丸めた値の比較なので、0.04° ほどの差は出る
    }
  });
});
