import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { FOOT_LOCK, footLock, legPose } from './footLock';
import { blendSmoothedRange } from './solver';
import { SOLVED_BONES, type MotionFrame, type Quat, type VrmBoneName } from '../types';

const FPS = 30;
const HIP_HEIGHT = 0.9; // 基準骨格と同じ(拡大率 1)
const CALIB = { hipHeight: HIP_HEIGHT, calibrated: true };
const L1 = 0.4, L2 = 0.38;
const Y_AXIS = new Vector3(0, -1, 0);
const side = (s: number) => (s > 0 ? 'left' : 'right') as 'left' | 'right';

/** 脚の平面(前後・上下)の 2 ボーン IK。膝は前(+Z)に曲がる。足は地面と平行(ワールドの回転 0) */
function legRotations(hip: Vector3, ankle: Vector3) {
  const v = ankle.clone().sub(hip);
  const d = v.length();
  const dir = v.clone().divideScalar(d);
  const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d);
  const perp = new Vector3(0, -dir.z, dir.y); // 平面内で dir に垂直。dir ≈ 下向きなら +Z
  if (perp.z < 0) perp.negate();
  const knee = hip.clone().add(dir.multiplyScalar(a)).add(perp.normalize().multiplyScalar(Math.sqrt(L1 * L1 - a * a)));
  const upperW = new Quaternion().setFromUnitVectors(Y_AXIS, knee.clone().sub(hip).normalize());
  const lowerW = new Quaternion().setFromUnitVectors(Y_AXIS, ankle.clone().sub(knee).normalize());
  return {
    upper: upperW,
    lower: upperW.clone().invert().multiply(lowerW),
    foot: lowerW.clone().invert(),
  };
}
const arr = (q: Quaternion): Quat => [q.x, q.y, q.z, q.w];

interface WalkOptions {
  seconds?: number;
  hipsY?: number;
  /** 接地中の足を、この m だけ前へ滑らせる誤差(区間の終わりで最大) */
  slide?: number;
  /** 足首の高さ(接地中)を、t の関数で足す */
  ankleLift?: (t: number) => number;
}

/** 合成の歩行。腰が 1 m/s で前へ進み、左右の足が 0.5 秒ずつ交互に接地する(接地中の足は動かない) */
function walk({ seconds = 4, hipsY = 0.84, slide = 0 }: WalkOptions = {}) {
  const truth: { left: boolean; right: boolean }[] = [];
  const frames: MotionFrame[] = [];
  const total = Math.round(seconds * FPS);
  for (let i = 0; i < total; i++) {
    const t = i / FPS;
    const hz = t * 1.0;
    const rotations = Object.fromEntries(SOLVED_BONES.map((b) => [b, [0, 0, 0, 1] as Quat])) as Record<VrmBoneName, Quat>;
    const contact = { left: false, right: false };
    for (const sx of [1, -1]) {
      const name = side(sx);
      // 左は各サイクルの前半(0〜0.5 秒)、右は後半が接地
      const phase = (t - (sx > 0 ? 0 : 0.5)) % 1;
      const k = Math.floor(t - (sx > 0 ? 0 : 0.5));
      const stance = phase < 0.5 && t >= (sx > 0 ? 0 : 0.5);
      let z: number, y = 0.06;
      if (stance) {
        z = k + (sx > 0 ? 0.25 : 0.75) + slide * (phase / 0.5);
        contact[name] = true;
      } else {
        // 遊脚: 前の接地位置から次の接地位置へ(足を持ち上げる)
        const u = ((t - (sx > 0 ? 0.5 : 0)) % 1) / 0.5;
        const from = Math.floor(t - (sx > 0 ? 0.5 : 0)) + (sx > 0 ? 0.25 : 0.75) - (sx > 0 ? 0 : 1) + (sx > 0 ? 0 : 0);
        z = from + u * 1.0;
        y += 0.08 * Math.sin(Math.PI * u);
      }
      const r = legRotations(new Vector3(0.09 * sx, hipsY - 0.06, hz), new Vector3(0.09 * sx, y, z));
      rotations[`${name}UpperLeg`] = arr(r.upper);
      rotations[`${name}LowerLeg`] = arr(r.lower);
      rotations[`${name}Foot`] = arr(r.foot);
    }
    truth.push(contact);
    frames.push({ t, hipsPosition: [0, hipsY, hz], rotations, confidence: 1 });
  }
  return { frames, truth };
}

const ankle = (f: MotionFrame, s: 'left' | 'right', hh = HIP_HEIGHT) => legPose(f, s, hh).ankle;
const angleBetween = (a: Vector3, b: Vector3) => (a.angleTo(b) * 180) / Math.PI;

/** 接地の判定が true の連続区間のうち、入り・出の 0.1 秒を除いた中のフレーム番号 */
function interiors(out: MotionFrame[], s: 'left' | 'right') {
  const idx: number[][] = [];
  let cur: number[] = [];
  out.forEach((f, i) => {
    if (f.footContact![s]) cur.push(i);
    else if (cur.length) (idx.push(cur), (cur = []));
  });
  if (cur.length) idx.push(cur);
  const m = Math.round(FOOT_LOCK.blendSeconds * FPS);
  return idx.map((r) => r.slice(m, r.length - m)).filter((r) => r.length > 2);
}

describe('フットロック', () => {
  const { frames, truth } = walk({ slide: 0.04 });

  it('合成の歩行の接地判定が正解と(ほぼ)合う', () => {
    const out = footLock(frames, CALIB);
    let wrong = 0;
    out.forEach((f, i) => (['left', 'right'] as const).forEach((s) => f.footContact![s] !== truth[i][s] && wrong++));
    // 入り・出の 1〜2 コマのずれは許す(1 周期 30 コマ × 2 本のうち、各接地の端)
    expect(wrong / (out.length * 2)).toBeLessThan(0.15);
  });

  it('接地中の足が 4 cm 滑る誤差を入れても、補正後は 1 cm 未満しか動かない', () => {
    const before = (s: 'left' | 'right', ids: number[]) => spread(ids.map((i) => ankle(frames[i], s)));
    const out = footLock(frames, CALIB);
    const spread = (ps: Vector3[]) => Math.max(...ps.map((p) => Math.hypot(p.x - ps[0].x, p.y - ps[0].y, p.z - ps[0].z)));
    for (const s of ['left', 'right'] as const) {
      const runs = interiors(out, s);
      expect(runs.length).toBeGreaterThan(2);
      for (const ids of runs) {
        expect(before(s, ids)).toBeGreaterThan(0.015); // 前提: 元は滑っている
        expect(spread(ids.map((i) => ankle(out[i], s)))).toBeLessThan(0.01);
      }
    }
  });

  it('接地していない足の回転・足以外のボーンは変わらず、入力の配列も変わらない', () => {
    const snapshot = JSON.stringify(frames);
    const out = footLock(frames, CALIB);
    expect(JSON.stringify(frames)).toBe(snapshot);
    expect(out).not.toBe(frames);
    const m = Math.round(FOOT_LOCK.blendSeconds * FPS);
    out.forEach((f, i) => {
      for (const b of SOLVED_BONES) if (!/Leg|Foot/.test(b)) expect(f.rotations[b]).toEqual(frames[i].rotations[b]);
      for (const s of ['left', 'right'] as const) {
        // 近く(入り・出の 0.1 秒以内)に接地がないフレーム
        const near = out.slice(Math.max(0, i - m), i + m + 1).some((g) => g.footContact![s]);
        if (near) continue;
        for (const b of [`${s}UpperLeg`, `${s}LowerLeg`, `${s}Foot`] as const) expect(f.rotations[b]).toEqual(frames[i].rotations[b]);
      }
    });
  });

  it('IK のあとも、膝の曲がる面は元と 5° 以内で同じ・足首から先のワールドの向きは元と同じ', () => {
    const out = footLock(frames, CALIB);
    let checked = 0;
    for (const s of ['left', 'right'] as const) {
      for (const ids of interiors(out, s)) {
        for (const i of ids) {
          const a = legPose(frames[i], s, HIP_HEIGHT);
          const b = legPose(out[i], s, HIP_HEIGHT);
          const normal = (p: typeof a) => p.knee.clone().sub(p.hipJoint).cross(p.ankle.clone().sub(p.knee)).normalize();
          expect(angleBetween(normal(a), normal(b))).toBeLessThan(5);
          expect((a.footW.angleTo(b.footW) * 180) / Math.PI).toBeLessThan(0.1);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(30);
  });

  it('脚が届かないときは腰が下がる(固定した足が遠いのに、腰が上がっていく)', () => {
    // 足は動かないが、腰が 0.84 → 0.92 m に上がっていく(足首は 4 cm 浮いていく = 元の脚は届いている)。
    // 最初の 0.1 秒の足の位置に固定すると、腰の関節から遠くなり、そのままでは脚が届かない
    const n = 60;
    const flat = Array.from({ length: n }, (_, i) => {
      const t = i / FPS;
      const u = Math.min(1, t / 1.5);
      const hipsY = 0.84 + 0.08 * u;
      const f = walk({ seconds: 0.1 }).frames[0];
      const rotations = { ...f.rotations };
      for (const sx of [1, -1]) {
        const r = legRotations(new Vector3(0.09 * sx, hipsY - 0.06, 0), new Vector3(0.09 * sx, 0.06 + 0.04 * u, 0));
        rotations[`${side(sx)}UpperLeg`] = arr(r.upper);
        rotations[`${side(sx)}LowerLeg`] = arr(r.lower);
        rotations[`${side(sx)}Foot`] = arr(r.foot);
      }
      return { ...f, t, hipsPosition: [0, hipsY, 0] as [number, number, number], rotations };
    });
    const out = footLock(flat, CALIB);
    const last = n - 1;
    expect(out[0].hipsPosition[1]).toBeCloseTo(flat[0].hipsPosition[1], 6);
    expect(flat[last].hipsPosition[1] - out[last].hipsPosition[1]).toBeGreaterThan(0.01);
    // 腰の高さは、急に変わらない(1 コマの変化が 1 cm 以内)
    for (let i = 1; i < n; i++) expect(Math.abs(out[i].hipsPosition[1] - out[i - 1].hipsPosition[1] - (flat[i].hipsPosition[1] - flat[i - 1].hipsPosition[1]))).toBeLessThan(0.01);
    // 足は固定した高さのまま(区間の終わりの 0.1 秒は、固定を弱めていくので除く)
    const late = n - 1 - Math.round((FOOT_LOCK.blendSeconds + 0.05) * FPS);
    expect(Math.abs(ankle(out[late], 'left').y - ankle(out[Math.round(0.15 * FPS)], 'left').y)).toBeLessThan(0.005);
    expect(ankle(flat[late], 'left').y - ankle(out[late], 'left').y).toBeGreaterThan(0.02); // 元は浮いていく
  });

  it('In Place では前後左右の固定をしない(上下だけ補正する)', () => {
    const shiftOf = (f: MotionFrame, s: 'left' | 'right') => ankle(f, s).sub(new Vector3(f.hipsPosition[0], 0, f.hipsPosition[2]));
    const move = footLock(frames, CALIB);
    const still = footLock(frames, { ...CALIB, inPlace: true });
    let movedMove = 0;
    still.forEach((f, i) => {
      for (const s of ['left', 'right'] as const) {
        const a = shiftOf(frames[i], s);
        const b = shiftOf(f, s);
        expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(0.002);
        const c = shiftOf(move[i], s);
        movedMove = Math.max(movedMove, Math.hypot(a.x - c.x, a.z - c.z));
      }
    });
    expect(movedMove).toBeGreaterThan(0.02); // 前提: 通常の固定では水平に動かす
  });

  it('範囲のみ: 範囲の外は変わらず、境目で値が跳ばない', () => {
    const locked = footLock(frames, CALIB);
    const blended = blendSmoothedRange(locked, frames, 1.5, 2.5);
    blended.forEach((f, i) => {
      if (f.t <= 1.3 || f.t >= 2.7) expect(f).toEqual(frames[i]);
    });
    for (let i = 1; i < blended.length; i++) {
      for (const s of ['left', 'right'] as const) {
        const step = ankle(blended[i], s).distanceTo(ankle(blended[i - 1], s));
        const orig = Math.max(ankle(frames[i], s).distanceTo(ankle(frames[i - 1], s)), ankle(locked[i], s).distanceTo(ankle(locked[i - 1], s)));
        expect(step).toBeLessThan(orig + 0.02);
      }
    }
  });

  it('地面が分からなくても(未実施)、足の高さの下から 5% を地面として接地を見つける', () => {
    // 全体を 0.3 m 持ち上げた(ジャンプし続けているような)データでも、接地の判定は変わらない
    const lifted = frames.map((f) => ({ ...f, hipsPosition: [f.hipsPosition[0], f.hipsPosition[1] + 0.3, f.hipsPosition[2]] as [number, number, number] }));
    const a = footLock(frames, CALIB).map((f) => f.footContact);
    const b = footLock(lifted, { ...CALIB, calibrated: false }).map((f) => f.footContact);
    expect(b).toEqual(a);
  });

  it('短い接地(0.1 秒未満)は捨てる・0 コマでも動く', () => {
    // 足を 10 cm 浮かせたままで、地面に着くコマ数だけを変える(その場で足踏みする足)
    const touch = (count: number) => {
      const base = walk({ seconds: 0.5 }).frames[0];
      return Array.from({ length: 15 }, (_, i) => {
        const down = i >= 5 && i < 5 + count;
        const r = legRotations(new Vector3(0.09, 0.78, 0), new Vector3(0.09, down ? 0.06 : 0.16, 0.2));
        const rotations = { ...base.rotations, leftUpperLeg: arr(r.upper), leftLowerLeg: arr(r.lower), leftFoot: arr(r.foot) };
        return { ...base, t: i / FPS, rotations };
      });
    };
    const flags = (count: number) => footLock(touch(count), CALIB).map((f) => f.footContact!.left);
    expect(flags(2).some(Boolean)).toBe(false); // 2 コマ = 0.067 秒
    expect(flags(4).filter(Boolean).length).toBeGreaterThanOrEqual(3); // 4 コマ = 0.133 秒
    expect(footLock([], CALIB)).toEqual([]);
    expect(footLock(touch(1).slice(0, 1), CALIB)[0].footContact).toBeDefined();
  });
});
