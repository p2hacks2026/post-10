import { describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';
import { computeCalibration, fixHandsBehindHead, MotionPipeline, solveRotations, type HandsBehindHeadState } from './solver';
import { forwardKinematics, toRawFrame } from '../test/synthetic';
import type { Quat, RawFrame, VrmBoneName } from '../types';
import { LM } from '../pose/landmarks';

const deg = (d: number) => (d * Math.PI) / 180;
const qe = (x: number, y: number, z: number, order = 'XYZ') =>
  new Quaternion().setFromEuler(new Euler(deg(x), deg(y), deg(z), order as 'XYZ'));
const angleBetween = (a: Quat, b: Quaternion) => (new Quaternion(...a).angleTo(b) * 180) / Math.PI;

const OPTIONS = { horizontalFov: 60, mirror: false };

describe('solveRotations', () => {
  it('T ポーズではすべての回転がほぼ 0 になる', () => {
    const { rotations } = solveRotations(toRawFrame(forwardKinematics({})).world);
    for (const [bone, q] of Object.entries(rotations)) {
      expect(angleBetween(q, new Quaternion()), bone).toBeLessThan(0.01);
    }
  });

  it('曲げた手足・ひねった胴体の回転を復元できる', () => {
    const pose: Partial<Record<VrmBoneName, Quaternion>> = {
      hips: qe(0, 30, 4),
      spine: qe(10, 8, 3),
      chest: qe(10, 8, 3),
      neck: qe(-6, 12, 0),
      head: qe(-6, 12, 0),
      // 上腕は自由な回転(ねじれ込み)、前腕は蝶番(左は -Y 軸、右は +Y 軸まわり)
      leftUpperArm: qe(20, -30, -50),
      leftLowerArm: qe(0, -70, 0),
      rightUpperArm: qe(-35, 25, 60),
      rightLowerArm: qe(0, 45, 0),
      // 太ももは自由、すねは +X 軸まわり
      leftUpperLeg: qe(-40, 10, 5),
      leftLowerLeg: qe(60, 0, 0),
      rightUpperLeg: qe(-10, -15, -8),
      rightLowerLeg: qe(25, 0, 0),
    };
    const { rotations } = solveRotations(toRawFrame(forwardKinematics(pose)).world);
    const r = (b: VrmBoneName) => new Quaternion(...rotations[b]);
    const p = (b: VrmBoneName) => pose[b] ?? new Quaternion();

    // 腰・脚・前腕(蝶番)はローカル回転まで一致する
    for (const bone of ['hips', 'leftLowerArm', 'rightLowerArm', 'leftUpperLeg', 'leftLowerLeg', 'rightUpperLeg', 'rightLowerLeg'] as VrmBoneName[]) {
      expect(angleBetween(rotations[bone], p(bone)), bone).toBeLessThan(0.5);
    }
    // 胴体の曲げは肩と腰の 4 点からしか分からないので、背骨〜頭は数度の誤差を許す
    for (const bone of ['spine', 'chest', 'neck', 'head'] as VrmBoneName[]) {
      expect(angleBetween(rotations[bone], p(bone)), bone).toBeLessThan(5);
    }
    // 腕と頭は「ワールドの向き」が一致すれば見た目は正しい
    const chestW = (src: (b: VrmBoneName) => Quaternion) => src('hips').clone().multiply(src('spine')).multiply(src('chest'));
    for (const bone of ['leftUpperArm', 'rightUpperArm'] as VrmBoneName[]) {
      const solved = chestW(r).multiply(r(bone));
      const truth = chestW(p).multiply(p(bone));
      expect((solved.angleTo(truth) * 180) / Math.PI, bone).toBeLessThan(0.5);
    }
    const headW = (src: (b: VrmBoneName) => Quaternion) => chestW(src).multiply(src('neck')).multiply(src('head'));
    expect((headW(r).angleTo(headW(p)) * 180) / Math.PI).toBeLessThan(0.5);
  });

  it('腕を下ろした(まっすぐな)腕でも向きは合う', () => {
    const pose = { leftUpperArm: qe(0, 0, -75), rightUpperArm: qe(0, 0, 75) };
    const pts = forwardKinematics(pose);
    const { rotations } = solveRotations(toRawFrame(pts).world);
    // ねじれは決まらないので、骨の向き(rest 方向を回した先)で比べる
    const dir = (q: Quat, rest: Vector3) => rest.clone().applyQuaternion(new Quaternion(...q));
    expect(dir(rotations.leftUpperArm, new Vector3(1, 0, 0)).distanceTo(new Vector3(1, 0, 0).applyQuaternion(pose.leftUpperArm))).toBeLessThan(0.01);
    expect(dir(rotations.rightUpperArm, new Vector3(-1, 0, 0)).distanceTo(new Vector3(-1, 0, 0).applyQuaternion(pose.rightUpperArm))).toBeLessThan(0.01);
  });

  it('鏡写しにすると左右が入れ替わる', () => {
    const pose = { leftUpperArm: qe(0, 0, 60) }; // 左腕だけ上げる
    const frame = toRawFrame(forwardKinematics(pose));
    const pipe = new MotionPipeline({ horizontalFov: 60, mirror: true });
    const out = pipe.process(frame, null);
    expect(angleBetween(out.rotations.leftUpperArm, new Quaternion())).toBeLessThan(0.5);
    expect(angleBetween(out.rotations.rightUpperArm, qe(0, 0, -60))).toBeLessThan(0.5);
  });
});

describe('奥行きと移動', () => {
  it('キャリブレーション距離から 1 m 離れると、アバターは 1 m 奥へ動く', () => {
    const calibFrames = [0, 1, 2].map((i) => toRawFrame(forwardKinematics({}), { cameraDistance: 2, t: i / 30 }));
    const calib = computeCalibration(calibFrames, 2.0, OPTIONS);
    expect(calib.hipHeight).toBeGreaterThan(0.85);
    expect(calib.hipHeight).toBeLessThan(1.0);

    const pipe = new MotionPipeline(OPTIONS);
    const far = pipe.process(toRawFrame(forwardKinematics({}), { cameraDistance: 3 }), calib);
    expect(far.hipsPosition[2]).toBeCloseTo(-1, 1);
    expect(far.hipsPosition[0]).toBeCloseTo(0, 2);
  });

  it('お辞儀をしても、離れたと誤判定しにくい(傾き補正)', () => {
    const calib = computeCalibration([toRawFrame(forwardKinematics({}), { cameraDistance: 2 })], 2.0, OPTIONS);
    const bow = { spine: qe(25, 0, 0), chest: qe(25, 0, 0) }; // 前に 50° 傾ける
    const out = new MotionPipeline(OPTIONS).process(toRawFrame(forwardKinematics(bow), { cameraDistance: 2 }), calib);
    // 補正なしだと cos50° ≈ 0.64 で 1.1 m 以上離れたことになる
    expect(Math.abs(out.hipsPosition[2])).toBeLessThan(0.25);
  });

  it('横に歩くと左右に動く', () => {
    const calib = computeCalibration([toRawFrame(forwardKinematics({}), { cameraDistance: 2 })], 2.0, OPTIONS);
    const out = new MotionPipeline(OPTIONS).process(
      toRawFrame(forwardKinematics({}, new Vector3(0.5, 0.9, 0)), { cameraDistance: 2 }),
      calib,
    );
    expect(out.hipsPosition[0]).toBeCloseTo(0.5, 1);
  });
});

describe('頭の後ろの手の補正(fixHandsBehindHead)', () => {
  /** 上腕 0.28 m・前腕 0.25 m の腕で、手首を target に届かせる回転(肘は pole の向きに曲げる)。胴体は回転なし */
  function armTo(side: 'left' | 'right', target: Vector3, pole: Vector3): Partial<Record<VrmBoneName, Quaternion>> {
    const s = side === 'left' ? 1 : -1;
    const axis = new Vector3(s, 0, 0);
    const shoulder = new Vector3(0.18 * s, 1.4, 0);
    const to = target.clone().sub(shoulder);
    const d = to.length();
    const dir = to.clone().divideScalar(d);
    const a = (0.28 ** 2 - 0.25 ** 2 + d * d) / (2 * d);
    const perp = pole.clone().sub(dir.clone().multiplyScalar(pole.dot(dir))).normalize();
    const elbow = shoulder.clone().add(dir.multiplyScalar(a)).add(perp.multiplyScalar(Math.sqrt(0.28 ** 2 - a * a)));
    const upper = new Quaternion().setFromUnitVectors(axis, elbow.clone().sub(shoulder).normalize());
    const lowerWorld = new Quaternion().setFromUnitVectors(axis, target.clone().sub(elbow).normalize());
    return { [`${side}UpperArm`]: upper, [`${side}LowerArm`]: upper.clone().invert().multiply(lowerWorld) };
  }

  /** 両手を頭の後ろ(耳の 12 cm 後ろ = 後頭部の外側)で組んだポーズ。world の z は +方向が奥(カメラから遠い) */
  const behindHead = () =>
    toRawFrame(
      forwardKinematics({
        ...armTo('left', new Vector3(0.06, 1.6, -0.12), new Vector3(1, 0.2, -0.6)),
        ...armTo('right', new Vector3(-0.06, 1.6, -0.12), new Vector3(-1, 0.2, -0.6)),
      }),
    );
  const HAND_POINTS: number[] = [LM.leftWrist, LM.rightWrist, LM.leftPinky, LM.rightPinky, LM.leftIndex, LM.rightIndex, LM.leftThumb, LM.rightThumb];
  /**
   * MediaPipe の誤りの再現: 手が顔の前(カメラ側)にあると推定され、頭に隠れた手首の visibility が低い。
   * (実測: 頭の後ろの手首の visibility は中央値 0.69)
   */
  const mistaken = (f: RawFrame, z = -0.15, wristVisibility = 0.7): RawFrame => ({
    ...f,
    world: f.world.map((p, i) => (HAND_POINTS.includes(i) ? { ...p, z } : p)),
    image: f.image.map((p, i) => (i === LM.leftWrist || i === LM.rightWrist ? { ...p, visibility: wristVisibility } : p)),
  });
  const fresh = (): HandsBehindHeadState => ({ left: false, right: false });
  const forearm = (f: RawFrame, side: 'left' | 'right') => {
    const [e, w] = side === 'left' ? [LM.leftElbow, LM.leftWrist] : [LM.rightElbow, LM.rightWrist];
    return new Vector3(f.world[w].x - f.world[e].x, f.world[w].y - f.world[e].y, f.world[w].z - f.world[e].z);
  };
  const degBetween = (a: Vector3, b: Vector3) => (a.angleTo(b) * 180) / Math.PI;
  const earZ = (f: RawFrame) => (f.world[LM.leftEar].z + f.world[LM.rightEar].z) / 2;
  const earWorld = (f: RawFrame) => Math.hypot(...(['x', 'y', 'z'] as const).map((k) => f.world[LM.leftEar][k] - f.world[LM.rightEar][k]));
  const pixels = (f: RawFrame, i: number) => ({ x: f.image[i].x * f.width, y: f.image[i].y * f.height });
  /** 耳の中点(画面のピクセル)と、耳と耳の間隔(ピクセル) */
  const headOf = (f: RawFrame) => {
    const [l, r] = [pixels(f, LM.leftEar), pixels(f, LM.rightEar)];
    return { center: { x: (l.x + r.x) / 2, y: (l.y + r.y) / 2 }, ear: Math.hypot(l.x - r.x, l.y - r.y) };
  };
  /** 左手首・人差し指・小指を、耳の中点から耳幅の k 倍だけ横に、dy ピクセルだけ下にずらした位置に置く */
  const leftHandAt = (f: RawFrame, k: number, dy = 0): RawFrame => {
    const { center, ear } = headOf(f);
    return {
      ...f,
      image: f.image.map((p, i) =>
        ([LM.leftWrist, LM.leftIndex, LM.leftPinky] as number[]).includes(i) ? { ...p, x: (center.x + k * ear) / f.width, y: (center.y + dy) / f.height } : p,
      ),
    };
  };

  it('手首が顔の前にあると推定されても、耳より後ろに直り、前腕の向きは元のポーズと 10° 以内で合う', () => {
    const truth = behindHead();
    const wrong = mistaken(truth);
    expect(wrong.world[LM.leftWrist].z).toBeLessThan(earZ(wrong)); // 誤りが再現できている
    const state = fresh();
    const fixed = fixHandsBehindHead(wrong, state);
    expect(state).toEqual({ left: true, right: true });
    for (const side of ['left', 'right'] as const) {
      const wrist = fixed.world[side === 'left' ? LM.leftWrist : LM.rightWrist];
      expect(wrist.z, side).toBeGreaterThan(earZ(fixed));
      expect(degBetween(forearm(fixed, side), forearm(truth, side)), side).toBeLessThan(10);
      expect(degBetween(forearm(wrong, side), forearm(truth, side)), side).toBeGreaterThan(20); // 補正なしでは大きくずれる
    }
    // 画面上の位置(x, y)と、手以外の点は変えない
    fixed.world.forEach((p, i) => {
      expect(p.x).toBe(wrong.world[i].x);
      expect(p.y).toBe(wrong.world[i].y);
      if (!HAND_POINTS.includes(i)) expect(p.z).toBe(wrong.world[i].z);
    });
    expect(fixed.image).toBe(wrong.image);
  });

  it('補正後の手首の z は、耳の z + 耳と耳の距離(world)× 0.85 以上(耳幅に比例する)', () => {
    for (const widen of [1, 1.5]) {
      const wrong = mistaken(behindHead());
      // 体格(推定の大きさ)が違うことの再現: 耳の world の間隔を広げる(画面上の位置は同じ)
      wrong.world[LM.leftEar] = { ...wrong.world[LM.leftEar], x: wrong.world[LM.leftEar].x * widen };
      wrong.world[LM.rightEar] = { ...wrong.world[LM.rightEar], x: wrong.world[LM.rightEar].x * widen };
      const fixed = fixHandsBehindHead(wrong, fresh());
      const expected = earZ(wrong) + earWorld(wrong) * 0.85;
      for (const i of HAND_POINTS) expect(fixed.world[i].z, `x${widen} #${i}`).toBeGreaterThanOrEqual(expected - 1e-9);
      expect(fixed.world[LM.leftWrist].z).toBeCloseTo(expected, 9); // 誤った z(-0.15)より後ろなので、ちょうどその値になる
    }
  });

  it('手首が耳幅 × 1.2 の位置で visibility 0.7(頭に隠れている)なら補正する', () => {
    const f = leftHandAt(mistaken(behindHead(), -0.15, 0.7), 1.2);
    const state = fresh();
    const fixed = fixHandsBehindHead(f, state);
    expect(state.left).toBe(true);
    expect(fixed.world[LM.leftWrist].z).toBeGreaterThan(earZ(f));
  });

  it('手首が耳幅 × 1.2 の位置でも visibility 0.95(顔の前で見えている手)なら補正しない', () => {
    const f = leftHandAt(mistaken(behindHead(), -0.15, 0.95), 1.2);
    const state = fresh();
    const fixed = fixHandsBehindHead(f, state);
    expect(state.left).toBe(false);
    expect(fixed.world[LM.leftWrist]).toBe(f.world[LM.leftWrist]);
  });

  it('手首が肩の線より下にあるときは補正しない(胸の前の手)', () => {
    const f = mistaken(behindHead());
    const shoulderY = (pixels(f, LM.leftShoulder).y + pixels(f, LM.rightShoulder).y) / 2;
    const below = leftHandAt(f, 1.0, shoulderY - headOf(f).center.y + 40); // 肩の線より 40 px 下
    const state = fresh();
    fixHandsBehindHead(below, state);
    expect(state.left).toBe(false);
    expect(state.right).toBe(true); // 右手は頭の後ろのまま
  });

  it('耳と耳の画面上の間隔が 10 px(真横を向いて耳が重なった)のときは補正しない', () => {
    const f = mistaken(behindHead());
    const { center } = headOf(f);
    const narrow: RawFrame = {
      ...f,
      image: f.image.map((p, i) => {
        if (i === LM.leftEar) return { ...p, x: (center.x + 5) / f.width, y: center.y / f.height };
        if (i === LM.rightEar) return { ...p, x: (center.x - 5) / f.width, y: center.y / f.height };
        return p;
      }),
    };
    expect(headOf(narrow).ear).toBeCloseTo(10, 6);
    const state = fresh();
    expect(fixHandsBehindHead(narrow, state)).toBe(narrow);
    expect(state).toEqual({ left: false, right: false });
  });

  it('手が胸の前にある(頭と重ならない)ポーズは、何も変わらない', () => {
    const chest = toRawFrame(
      forwardKinematics({
        ...armTo('left', new Vector3(0.1, 1.25, 0.25), new Vector3(1, -1, 0)),
        ...armTo('right', new Vector3(-0.1, 1.25, 0.25), new Vector3(-1, -1, 0)),
      }),
    );
    const state = fresh();
    expect(fixHandsBehindHead(mistaken(chest), state).world).toEqual(mistaken(chest).world);
    expect(state).toEqual({ left: false, right: false });
  });

  it('手首が頭と重なっていても、顔が見えていない(手で隠れている)ときは補正しない', () => {
    const wrong = mistaken(behindHead());
    for (const i of [LM.nose, LM.leftEye, LM.rightEye]) {
      wrong.image[i] = { ...wrong.image[i], visibility: 0.2 };
      wrong.world[i] = { ...wrong.world[i], visibility: 0.2 };
    }
    const state = fresh();
    expect(fixHandsBehindHead(wrong, state)).toBe(wrong);
    expect(state).toEqual({ left: false, right: false });
  });

  it('入るときは耳幅 × 1.5 以内、出るときは耳幅 × 1.8 を超えたとき・肩の線より下・visibility 0.93 以上(境目でちらつかない)', () => {
    const base = mistaken(behindHead());
    const state = fresh();
    fixHandsBehindHead(leftHandAt(base, 1.6), state);
    expect(state.left).toBe(false); // 1.5 より外からは入らない
    fixHandsBehindHead(leftHandAt(base, 1.0), state);
    expect(state.left).toBe(true);
    fixHandsBehindHead(leftHandAt(base, 1.7), state);
    expect(state.left).toBe(true); // 1.5 を越えても 1.8 までは補正を続ける
    fixHandsBehindHead(leftHandAt(base, 1.9), state);
    expect(state.left).toBe(false);

    fixHandsBehindHead(leftHandAt(base, 1.0), state);
    expect(state.left).toBe(true);
    fixHandsBehindHead(leftHandAt(mistaken(behindHead(), -0.15, 0.9), 1.0), state);
    expect(state.left).toBe(true); // visibility が 0.88 以上 0.93 未満の間は、入った後なら続ける
    fixHandsBehindHead(leftHandAt(mistaken(behindHead(), -0.15, 0.93), 1.0), state);
    expect(state.left).toBe(false); // 0.93 以上で出る
    fixHandsBehindHead(leftHandAt(mistaken(behindHead(), -0.15, 0.9), 1.0), state);
    expect(state.left).toBe(false); // 0.88 以上では入らない

    fixHandsBehindHead(leftHandAt(base, 1.0), state);
    expect(state.left).toBe(true);
    const shoulderY = (pixels(base, LM.leftShoulder).y + pixels(base, LM.rightShoulder).y) / 2;
    fixHandsBehindHead(leftHandAt(base, 1.0, shoulderY - headOf(base).center.y + 40), state);
    expect(state.left).toBe(false); // 肩の線より下に下りたら出る
  });

  it('MotionPipeline: 補正ありは元のポーズに近づき、fixHandsBehindHead: false のときは何も変わらない', () => {
    const truth = behindHead();
    const wrong = mistaken(truth);
    const truthRot = solveRotations(truth.world).rotations;
    const off = new MotionPipeline({ ...OPTIONS, fixHandsBehindHead: false });
    const on = new MotionPipeline({ ...OPTIONS });
    const rOff = off.process(wrong, null).rotations;
    const rOn = on.process(wrong, null).rotations;
    // false のときは、補正しない当てはめ(solveRotations)と同じ
    const plain = solveRotations(wrong.world).rotations;
    for (const bone of Object.keys(plain) as VrmBoneName[]) expect(angleBetween(rOff[bone], new Quaternion(...plain[bone])), bone).toBeLessThan(0.01);
    expect(off.handsBehindHead).toEqual({ left: false, right: false });
    expect(on.handsBehindHead).toEqual({ left: true, right: true });
    const err = (r: typeof rOn) =>
      (['leftUpperArm', 'leftLowerArm', 'rightUpperArm', 'rightLowerArm'] as VrmBoneName[]).reduce((sum, b) => sum + angleBetween(r[b], new Quaternion(...truthRot[b])), 0);
    expect(err(rOn)).toBeLessThan(err(rOff));
    expect(err(rOn)).toBeLessThan(40); // 4 本の合計。補正なしでは数百度のずれ
  });

  it('値がない古いプロジェクトの設定は、補正ありとして扱う', () => {
    const pipe = new MotionPipeline({ horizontalFov: 60, mirror: false });
    pipe.process(mistaken(behindHead()), null);
    expect(pipe.handsBehindHead.left).toBe(true);
  });
});
