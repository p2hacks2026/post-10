import { describe, expect, it } from 'vitest';
import { Euler, Object3D, Quaternion, Vector3 } from 'three';
import { HumanoidRetarget } from './retarget';
import { buildBoneMap, type MappedBone } from './boneMap';
import {
  DEFAULT_AVATAR_CALIBRATION,
  stickBody,
  avatarKey,
  calibrateFrame,
  bodyFromBones,
  calibrateMotion,
  mergeStore,
  normalizeStore,
  type AvatarCalibration,
  type AvatarCalibrationStore,
} from './calibration';
import { footLock, legPoseOf } from '../solve/footLock';
import { createProject, parseProject } from '../record/project';
import { SKELETON } from '../export/skeleton';
import { plantedWalk } from '../test/synthetic';
import type { MotionFrame, VrmBoneName } from '../types';

const NAMES: Record<VrmBoneName, string> = {
  hips: 'mixamorigHips', spine: 'mixamorigSpine', chest: 'mixamorigSpine1', neck: 'mixamorigNeck', head: 'mixamorigHead',
  leftUpperArm: 'mixamorigLeftArm', leftLowerArm: 'mixamorigLeftForeArm', leftHand: 'mixamorigLeftHand',
  rightUpperArm: 'mixamorigRightArm', rightLowerArm: 'mixamorigRightForeArm', rightHand: 'mixamorigRightHand',
  leftUpperLeg: 'mixamorigLeftUpLeg', leftLowerLeg: 'mixamorigLeftLeg', leftFoot: 'mixamorigLeftFoot',
  rightUpperLeg: 'mixamorigRightUpLeg', rightLowerLeg: 'mixamorigRightLeg', rightFoot: 'mixamorigRightFoot',
};
const deg = (d: number) => (d * Math.PI) / 180;

/** 合成のアバター(T ポーズ・正面向き)。脚の長さだけ legScale 倍にし、足が床に着くよう腰の高さを合わせる */
function makeAvatar(legScale: number, splayDeg = 0) {
  const splay = Math.cos(deg(splayDeg));
  const hipsY = 0.12 + 0.78 * legScale * splay; // 足首 0.06 + 脚 0.78 × 倍率(開いていれば縦の分だけ短い)+ 腰の関節の落差 0.06
  const root = new Object3D();
  const objs = new Map<VrmBoneName, Object3D>();
  for (const b of SKELETON) {
    const o = new Object3D();
    o.name = NAMES[b.name];
    const isLeg = /LowerLeg|Foot$/.test(b.name);
    const [x, y, z] = b.name === 'hips' ? [0, hipsY, 0] : b.offset.map((v, i) => (isLeg && i === 1 ? v * legScale : v));
    // 休め姿勢で脚が開いている(太もも・すねの向きを外側へ splayDeg 傾ける)モデル
    const open = isLeg && splayDeg !== 0 ? (b.name.startsWith('left') ? 1 : -1) * Math.abs(y) * Math.sin(deg(splayDeg)) : 0;
    o.position.set(x + open, isLeg && splayDeg !== 0 ? y * splay : y, z);
    (b.parent ? objs.get(b.parent)! : root).add(o);
    objs.set(b.name, o);
  }
  root.updateMatrixWorld(true);
  const bones = new Map<MappedBone, Object3D>();
  for (const [k, name] of buildBoneMap([...objs.values()].map((o) => o.name))) bones.set(k, root.getObjectByName(name)!);
  return { rig: new HumanoidRetarget(bones, 0), bones };
}

const ankleOf = (bones: Map<MappedBone, Object3D>, side: 'left' | 'right') => bones.get(`${side}Foot`)!.getWorldPosition(new Vector3());

describe('アバター側の足の固定', () => {
  // モーション側で 1 回だけ決めた接地の判定(footContact)つき。接地中の足は動かない歩行
  const motion = footLock(plantedWalk(4, 0), { hipHeight: 0.9, calibrated: true });
  const OPT = { motionHipHeight: 0.9 };

  /** 接地区間の、入り・出の 0.1 秒を除いたフレームで、足首が動いた最大距離(m)。接地区間ごと */
  function slides(frames: MotionFrame[], legScale: number) {
    const { rig, bones } = makeAvatar(legScale);
    const out: number[] = [];
    for (const side of ['left', 'right'] as const) {
      const pos = frames.map((f) => (rig.apply(f, 0.9), ankleOf(bones, side)));
      let run: number[] = [];
      const flush = () => {
        const ids = run.slice(3, run.length - 3);
        if (ids.length > 2) out.push(Math.max(...ids.map((i) => pos[i].distanceTo(pos[ids[0]]))));
        run = [];
      };
      motion.forEach((f, i) => (f.footContact![side] ? run.push(i) : flush()));
      flush();
    }
    return out;
  }

  for (const k of [1.3, 0.8]) {
    it(`脚の長さ ${k} 倍のアバター: 校正しないと接地中の足が滑り、校正すると 1 cm 未満しか動かない`, () => {
      const { rig } = makeAvatar(k);
      const before = slides(motion, k);
      const after = slides(calibrateMotion(motion, rig.body, DEFAULT_AVATAR_CALIBRATION, OPT), k);
      expect(before.length).toBeGreaterThan(4);
      // 前提: 校正なしでは滑る(脚の長さが違っても、腰の高さも同じ比で変わるので、実測の滑りは 1.3 倍で 1.07 cm、0.8 倍で 0.71 cm。校正後はどちらも 1e-15 m)
      expect(Math.max(...before)).toBeGreaterThan(0.005);
      expect(Math.max(...after)).toBeLessThan(Math.max(...before));
      expect(Math.max(...after)).toBeLessThan(0.01);
    });
  }

  it('脚の寸法は、休め姿勢のアバターから測れる', () => {
    const { rig } = makeAvatar(1.3);
    expect(rig.body!.hipHeight).toBeCloseTo(0.12 + 0.78 * 1.3, 6);
    expect(rig.body!.ankleRestY).toBeCloseTo(0.06, 6);
    expect(Math.hypot(...rig.body!.legs.lower.left)).toBeCloseTo(0.4 * 1.3, 6);
  });

  it('校正 OFF(null)は元の配列をそのまま返し、アバターの姿勢も今と同じ', () => {
    const { rig, bones } = makeAvatar(1.3);
    const off = calibrateMotion(motion, rig.body, null, OPT);
    expect(off).toBe(motion);
    // 値が初期値で footContact がないフレームも、変わらない
    const plain = motion.map(({ footContact, ...f }) => f);
    expect(calibrateMotion(plain, rig.body, DEFAULT_AVATAR_CALIBRATION, OPT)).toEqual(plain);
    rig.apply(motion[10], 0.9);
    const a = ankleOf(bones, 'left');
    rig.apply(off[10], 0.9);
    expect(ankleOf(bones, 'left')).toEqual(a);
  });

  it('棒人間(基準骨格そのもの)では、すでに固定された足がそのまま・足首が 1 cm 以内でずれない', () => {
    const body = stickBody();
    const out = calibrateMotion(motion, body, DEFAULT_AVATAR_CALIBRATION, OPT);
    motion.forEach((f, i) => {
      for (const side of ['left', 'right'] as const) {
        expect(legPoseOf(out[i], side, body.legs).ankle.distanceTo(legPoseOf(f, side, body.legs).ankle)).toBeLessThan(0.01);
      }
    });
  });

  it('In Place では前後左右の固定をしない(足首の水平位置が変わらない)', () => {
    const { rig } = makeAvatar(1.3);
    const inPlace = motion.map((f) => ({ ...f, hipsPosition: [0, f.hipsPosition[1], 0] as [number, number, number] }));
    const out = calibrateMotion(inPlace, rig.body, DEFAULT_AVATAR_CALIBRATION, { ...OPT, inPlace: true });
    const at = (frames: MotionFrame[], i: number) => {
      const { bones, rig: r } = makeAvatar(1.3);
      r.apply(frames[i], 0.9);
      return ankleOf(bones, 'left');
    };
    for (const i of [20, 40, 70]) {
      const a = at(inPlace, i), b = at(out, i);
      expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(0.003);
    }
  });
});

describe('回転オフセットと移動の倍率', () => {
  const LIMBS: [VrmBoneName, VrmBoneName][] = [
    ['leftUpperArm', 'leftLowerArm'], ['leftLowerArm', 'leftHand'], ['rightUpperArm', 'rightLowerArm'],
    ['leftUpperLeg', 'leftLowerLeg'], ['leftLowerLeg', 'leftFoot'], ['rightUpperLeg', 'rightLowerLeg'], ['rightLowerLeg', 'rightFoot'],
    ['spine', 'chest'], ['chest', 'neck'], ['neck', 'head'],
  ];
  const pose = (): MotionFrame => {
    const f = plantedWalk(1)[10];
    const q = (x: number, y: number, z: number) => {
      const r = new Quaternion().setFromEuler(new Euler(deg(x), deg(y), deg(z)));
      return [r.x, r.y, r.z, r.w] as [number, number, number, number];
    };
    return { ...f, hipsPosition: [0.3, 0.84, 0.5], rotations: { ...f.rotations, hips: q(0, 20, 0), leftUpperArm: q(20, -30, -50), leftLowerArm: q(0, -70, 0), spine: q(10, 0, 0) } };
  };
  const dirs = (f: MotionFrame) => {
    const { rig, bones } = makeAvatar(1);
    rig.apply(f, 0.9);
    const pos = (b: VrmBoneName) => bones.get(b as MappedBone)!.getWorldPosition(new Vector3());
    return LIMBS.map(([a, b]) => pos(b).sub(pos(a)).normalize());
  };

  it('ヨー 90° をかけると、アバター全体の向きだけが変わり、手足の相対的な姿勢は変わらない', () => {
    const f = pose();
    const turned = calibrateFrame(f, { ...DEFAULT_AVATAR_CALIBRATION, yaw: 90 }, 0.9);
    const ry = new Quaternion().setFromEuler(new Euler(0, deg(90), 0));
    const [a, b] = [dirs(f), dirs(turned)];
    a.forEach((d, i) => expect((d.applyQuaternion(ry).angleTo(b[i]) * 180) / Math.PI, LIMBS[i].join('→')).toBeLessThan(0.5));
    // 腰の移動も同じ向きに回る(x → -z)。高さは変わらない
    expect(turned.hipsPosition[0]).toBeCloseTo(0.5, 6);
    expect(turned.hipsPosition[2]).toBeCloseTo(-0.3, 6);
    expect(turned.hipsPosition[1]).toBeCloseTo(0.84, 6);
  });

  it('移動の倍率は前後左右だけに掛かり、上下には掛からない', () => {
    const turned = calibrateFrame(pose(), { ...DEFAULT_AVATAR_CALIBRATION, moveScale: 2 }, 0.9);
    expect(turned.hipsPosition).toEqual([0.6, 0.84, 1]);
  });

  it('ピッチ・ロールもかけられる(腰が前に傾く)', () => {
    const f = pose();
    const tilted = calibrateFrame(f, { ...DEFAULT_AVATAR_CALIBRATION, pitch: 30 }, 0.9);
    expect(new Quaternion(...tilted.rotations.hips).angleTo(new Quaternion(...f.rotations.hips))).toBeCloseTo(deg(30), 5);
  });
});

describe('校正のプロジェクト保存', () => {
  it('保存 → 読み込み直しで、ON/OFF とアバターごとの値が戻る。古いプロジェクトは null', () => {
    const store: AvatarCalibrationStore = {
      enabled: true,
      byAvatar: {
        [avatarKey('girl.vrm', 123456)]: { yaw: 90, pitch: -5, roll: 2.5, moveScale: 1.2 },
        'sample.gvrm': { ...DEFAULT_AVATAR_CALIBRATION, yaw: -30 },
      },
    };
    const project = createProject([], null, { horizontalFov: 60, mirror: false }, null, store);
    const back = parseProject(JSON.stringify(project));
    expect(normalizeStore(back.avatarCalibration)).toEqual(store);
    const old = parseProject(JSON.stringify(createProject([], null, { horizontalFov: 60, mirror: false }, null)));
    expect(normalizeStore(old.avatarCalibration)).toBeNull();
  });

  it('壊れた値・範囲外の値は、既定値・範囲内に直る', () => {
    const s = normalizeStore({ enabled: true, byAvatar: { a: { yaw: 'x', moveScale: 99, pitch: NaN } as unknown as AvatarCalibration } })!;
    expect(s.byAvatar.a).toEqual({ yaw: 0, pitch: 0, roll: 0, moveScale: 5 });
  });
});

describe('休め姿勢で脚が開いたアバター', () => {
  const motion = footLock(plantedWalk(4, 0.04), { hipHeight: 0.9, calibrated: true });
  const OPT = { motionHipHeight: 0.9 };
  /** 接地区間(入り・出の 0.1 秒を除く)で、足首が動いた最大距離(m) */
  function maxSlide(ankle: (i: number, side: 'left' | 'right') => Vector3) {
    let worst = 0;
    for (const side of ['left', 'right'] as const) {
      let run: number[] = [];
      const flush = () => {
        const ids = run.slice(3, run.length - 3);
        if (ids.length > 2) worst = Math.max(worst, ...ids.map((i) => ankle(i, side).distanceTo(ankle(ids[0], side))));
        run = [];
      };
      motion.forEach((f, i) => (f.footContact![side] ? run.push(i) : flush()));
      flush();
    }
    return worst;
  }

  it('VRM 相当(正規化ボーンの回転 0 = 脚が 6° 開いた休め姿勢): 接地中の足首の動きが 1 mm 未満', () => {
    const s = Math.sin(deg(6)), c = Math.cos(deg(6));
    const body = bodyFromBones(0.9, {
      upper: { left: [0.09, -0.06, 0], right: [-0.09, -0.06, 0] },
      lower: { left: [0.4 * s, -0.4 * c, 0], right: [-0.4 * s, -0.4 * c, 0] },
      foot: { left: [0.38 * s, -0.38 * c, 0], right: [-0.38 * s, -0.38 * c, 0] },
    });
    const out = calibrateMotion(motion, body, DEFAULT_AVATAR_CALIBRATION, OPT);
    expect(maxSlide((i, sd) => legPoseOf(out[i], sd, body.legs).ankle)).toBeLessThan(0.001);
  });

  it('FBX(HumanoidRetarget): 脚が開いた休め姿勢でも、表示される足首の動きは 1 mm 未満のまま', () => {
    for (const k of [1, 1.3]) {
      const { rig, bones } = makeAvatar(k, 6);
      const out = calibrateMotion(motion, rig.body, DEFAULT_AVATAR_CALIBRATION, OPT);
      const at = (i: number, side: 'left' | 'right') => (rig.apply(out[i], 0.9), ankleOf(bones, side));
      expect(maxSlide(at), `脚 ${k} 倍`).toBeLessThan(0.001);
    }
  });
});

describe('プロジェクトを開いたときの校正値のマージ', () => {
  const c = (yaw: number) => ({ ...DEFAULT_AVATAR_CALIBRATION, yaw });
  it('ON/OFF はプロジェクトの値、アバターごとの値は今の値 + プロジェクトの値(同じキーはプロジェクト優先)', () => {
    const current: AvatarCalibrationStore = { enabled: false, byAvatar: { a: c(10), b: c(20) } };
    const project: AvatarCalibrationStore = { enabled: true, byAvatar: { b: c(99), c: c(30) } };
    expect(mergeStore(current, project)).toEqual({ enabled: true, byAvatar: { a: c(10), b: c(99), c: c(30) } });
    // 元の値は書き換えない
    expect(current.byAvatar.b.yaw).toBe(20);
  });

  it('プロジェクトに値がなければ(古いプロジェクト)、今のまま', () => {
    const current: AvatarCalibrationStore = { enabled: true, byAvatar: { a: c(10) } };
    expect(mergeStore(current, null)).toBe(current);
    expect(mergeStore(current, { enabled: false, byAvatar: {} })).toEqual({ enabled: false, byAvatar: { a: c(10) } });
  });
});
