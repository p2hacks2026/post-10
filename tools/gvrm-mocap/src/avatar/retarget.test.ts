import { describe, expect, it } from 'vitest';
import { Euler, Object3D, Quaternion, Vector3 } from 'three';
import { HumanoidRetarget } from './retarget';
import { buildBoneMap, type MappedBone } from './boneMap';
import { SKELETON } from '../export/skeleton';
import { SOLVED_BONES, type MotionFrame, type Quat, type VrmBoneName } from '../types';

const deg = (d: number) => (d * Math.PI) / 180;
const qe = (x: number, y: number, z: number) => new Quaternion().setFromEuler(new Euler(deg(x), deg(y), deg(z)));

const MIXAMO: Record<VrmBoneName, string> = {
  hips: 'mixamorigHips', spine: 'mixamorigSpine', chest: 'mixamorigSpine1', neck: 'mixamorigNeck', head: 'mixamorigHead',
  leftUpperArm: 'mixamorigLeftArm', leftLowerArm: 'mixamorigLeftForeArm', leftHand: 'mixamorigLeftHand',
  rightUpperArm: 'mixamorigRightArm', rightLowerArm: 'mixamorigRightForeArm', rightHand: 'mixamorigRightHand',
  leftUpperLeg: 'mixamorigLeftUpLeg', leftLowerLeg: 'mixamorigLeftLeg', leftFoot: 'mixamorigLeftFoot',
  rightUpperLeg: 'mixamorigRightUpLeg', rightLowerLeg: 'mixamorigRightLeg', rightFoot: 'mixamorigRightFoot',
};

interface Options {
  yaw?: number; // モデルの向き(度)。180 = 後ろ向き
  scale?: number; // 100 = cm 単位
  aPose?: boolean; // 腕を 45° 下ろした初期姿勢
  randomAxes?: boolean; // 骨ごとのローカル軸をばらばらにする
}

/** 合成の骨格を作る(関節のワールド位置は VRM の T ポーズ骨格を回したもの) */
function makeSkeleton(opt: Options) {
  const s = opt.scale ?? 1;
  const yawQ = qe(0, opt.yaw ?? 0, 0);
  // T ポーズの関節位置(VRM 座標)
  const tpos = new Map<VrmBoneName, Vector3>();
  for (const b of SKELETON) {
    const p = b.parent ? tpos.get(b.parent)!.clone().add(new Vector3(...b.offset)) : new Vector3(0, 0.9, 0);
    tpos.set(b.name, p);
  }
  if (opt.aPose) {
    for (const side of ['left', 'right'] as const) {
      const sh = tpos.get(`${side}UpperArm`)!;
      const r = qe(0, 0, side === 'left' ? -45 : 45);
      for (const b of [`${side}LowerArm`, `${side}Hand`] as VrmBoneName[]) {
        tpos.set(b, tpos.get(b)!.clone().sub(sh).applyQuaternion(r).add(sh));
      }
    }
  }
  const world = (b: VrmBoneName) => tpos.get(b)!.clone().applyQuaternion(yawQ).multiplyScalar(s);

  const root = new Object3D();
  const objs = new Map<VrmBoneName, Object3D>();
  const restWorldQ = new Map<VrmBoneName, Quaternion>();
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 360 - 180;
  for (const b of SKELETON) {
    const o = new Object3D();
    o.name = MIXAMO[b.name];
    const wq = opt.randomAxes ? qe(rnd(), rnd(), rnd()) : yawQ.clone();
    restWorldQ.set(b.name, wq);
    const parent = b.parent ? objs.get(b.parent)! : root;
    const parentWQ = b.parent ? restWorldQ.get(b.parent)! : new Quaternion();
    const parentWP = b.parent ? world(b.parent) : new Vector3();
    o.quaternion.copy(parentWQ.clone().invert().multiply(wq));
    o.position.copy(world(b.name).sub(parentWP).applyQuaternion(parentWQ.clone().invert()));
    parent.add(o);
    objs.set(b.name, o);
  }
  root.updateMatrixWorld(true);
  const map = buildBoneMap([...objs.values()].map((o) => o.name));
  const bones = new Map<MappedBone, Object3D>();
  for (const [k, name] of map) bones.set(k, root.getObjectByName(name)!);
  return { root, bones, yawQ, scale: s };
}

const POSE: Partial<Record<VrmBoneName, Quaternion>> = {
  hips: qe(0, 20, 0), spine: qe(10, 0, 0), chest: qe(5, 10, 0), neck: qe(-10, 15, 0),
  leftUpperArm: qe(20, -30, -50), leftLowerArm: qe(0, -70, 0), rightUpperArm: qe(-35, 25, 60), rightLowerArm: qe(0, 45, 0),
  leftUpperLeg: qe(-40, 10, 5), leftLowerLeg: qe(60, 0, 0), rightUpperLeg: qe(-10, -15, -8), rightLowerLeg: qe(25, 0, 0),
};

function frameOf(pose: Partial<Record<VrmBoneName, Quaternion>>, hips: [number, number, number]): MotionFrame {
  const rotations = Object.fromEntries(
    SOLVED_BONES.map((b) => {
      const q = pose[b] ?? new Quaternion();
      return [b, [q.x, q.y, q.z, q.w]];
    }),
  ) as Record<VrmBoneName, Quat>;
  return { t: 0, rotations, hipsPosition: hips, confidence: 1 };
}

/** 期待値: 同じポーズを VRM の T ポーズ骨格で計算した、骨の向き(VRM 座標) */
function expectedDirs(pose: Partial<Record<VrmBoneName, Quaternion>>) {
  const w = new Map<VrmBoneName, Quaternion>();
  const p = new Map<VrmBoneName, Vector3>();
  for (const b of SKELETON) {
    const local = pose[b.name] ?? new Quaternion();
    const pw = b.parent ? w.get(b.parent)! : new Quaternion();
    w.set(b.name, pw.clone().multiply(local));
    p.set(b.name, b.parent ? p.get(b.parent)!.clone().add(new Vector3(...b.offset).applyQuaternion(pw)) : new Vector3(0, 0.9, 0));
  }
  return (a: VrmBoneName, b: VrmBoneName) => p.get(b)!.clone().sub(p.get(a)!).normalize();
}

const LIMBS: [VrmBoneName, VrmBoneName][] = [
  ['leftUpperArm', 'leftLowerArm'], ['leftLowerArm', 'leftHand'], ['rightUpperArm', 'rightLowerArm'], ['rightLowerArm', 'rightHand'],
  ['leftUpperLeg', 'leftLowerLeg'], ['leftLowerLeg', 'leftFoot'], ['rightUpperLeg', 'rightLowerLeg'], ['rightLowerLeg', 'rightFoot'],
  ['spine', 'chest'], ['chest', 'neck'], ['neck', 'head'],
];

const CASES: [string, Options][] = [
  ['T ポーズ・正面向き', {}],
  ['後ろ向き・cm 単位', { yaw: 180, scale: 100 }],
  ['A ポーズ・斜め向き', { aPose: true, yaw: 35 }],
  ['ローカル軸がばらばら', { randomAxes: true, scale: 100 }],
];

describe('HumanoidRetarget', () => {
  for (const [label, opt] of CASES) {
    it(`${label}: 手足と胴体の向きがモーションどおりになる`, () => {
      const { bones, yawQ } = makeSkeleton(opt);
      const rig = new HumanoidRetarget(bones, 0);
      rig.apply(frameOf(POSE, [0, 0.9, 0]), 0.9);
      const dirOf = expectedDirs(POSE);
      for (const [a, b] of LIMBS) {
        const got = bones.get(b)!.getWorldPosition(new Vector3()).sub(bones.get(a)!.getWorldPosition(new Vector3())).normalize();
        const want = dirOf(a, b).applyQuaternion(yawQ);
        expect((got.angleTo(want) * 180) / Math.PI, `${a}→${b}`).toBeLessThan(0.5);
      }
    });
  }

  it('腰の移動はモデルの向きと大きさに合わせて換算される', () => {
    const { bones, scale } = makeSkeleton({ yaw: 180, scale: 100 });
    const rig = new HumanoidRetarget(bones, 0);
    // 本人(腰の高さ 0.8 m)が左へ 0.4 m、前へ 0.2 m、0.1 m しゃがむ
    rig.apply(frameOf({}, [0.4, 0.7, 0.2]), 0.8);
    const p = bones.get('hips')!.getWorldPosition(new Vector3());
    const k = (0.9 * scale) / 0.8; // モデルの腰の高さ / 本人の腰の高さ
    // 後ろ向きのモデルなので、モデルの左 = ワールドの -X、前 = -Z
    expect(p.x).toBeCloseTo(-0.4 * k, 3);
    expect(p.y).toBeCloseTo(0.9 * scale - 0.1 * k, 3);
    expect(p.z).toBeCloseTo(-0.2 * k, 3);
    rig.reset();
    expect(bones.get('hips')!.getWorldPosition(new Vector3()).y).toBeCloseTo(0.9 * scale, 3);
  });
});
