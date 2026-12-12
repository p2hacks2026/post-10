import { describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';
import { MotionPipeline, SMOOTH_PRESETS, blendSmoothedRange, computeCalibration, smoothParams, solveSequence } from './solver';
import { forwardKinematics, toRawFrame } from '../test/synthetic';
import type { RawFrame, SolverOptions } from '../types';

const OPTIONS: SolverOptions = { horizontalFov: 60, mirror: false };
const FPS = 30;
const calib = () => computeCalibration([toRawFrame(forwardKinematics({}), { cameraDistance: 2 })], 2.0, OPTIONS);

/** 腰を x(t) の位置に置いた、n 秒分のフレーム列 */
function hipsSequence(x: (t: number) => number, seconds: number, noise = 0): RawFrame[] {
  return Array.from({ length: Math.round(seconds * FPS) }, (_, i) => {
    const t = i / FPS;
    const f = toRawFrame(forwardKinematics({}, new Vector3(x(t), 0.9, 0)), { cameraDistance: 2, t });
    f.image.forEach((p, k) => (p.x += noise * Math.sin(i * 7.3 + k)));
    return f;
  });
}
const hipsX = (o: SolverOptions, frames: RawFrame[]) => solveSequence(frames, calib(), o).map((f) => f.hipsPosition[0]);
const std = (v: number[]) => {
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
};

describe('平滑化の回帰(既定の「あり・中」は従来と同じ出力)', () => {
  // 腕を振り、腰が動き、決定的な細かい震えが乗る 3 秒。値は、平滑化の調整機能を入れる前の出力
  const seq = () =>
    Array.from({ length: 90 }, (_, i) => {
      const t = i / 30;
      const arm = new Quaternion().setFromEuler(new Euler(0, 0, Math.sin(t * 3)));
      const f = toRawFrame(forwardKinematics({ leftUpperArm: arm }, new Vector3(0.3 * Math.sin(t), 0.9, 0)), {
        cameraDistance: 2 + 0.2 * Math.sin(t * 2),
        t,
      });
      f.world.forEach((p, k) => ((p.x += 0.004 * Math.sin(i * 7.3 + k)), (p.y += 0.004 * Math.cos(i * 5.1 + k))));
      return f;
    });
  const BASE_SUM = 6524.7712843646877;
  const BASE_SAMPLE = [0.23810214797078663, 0.9000715026707234, -0.1878101329960158];
  const sum = (o: SolverOptions) => {
    const out = solveSequence(seq(), calib(), o);
    const flat = out.flatMap((f) => [...f.hipsPosition, ...Object.values(f.rotations).flat()]);
    return { out, sum: flat.reduce((s, v, i) => s + v * ((i % 7) + 1), 0) };
  };

  it('値のない古い設定も、明示した「あり・中」も、従来とビット単位で同じ', () => {
    for (const o of [OPTIONS, { ...OPTIONS, smoothing: true, smoothPreset: 'mid' as const }]) {
      const r = sum(o);
      expect(r.sum).toBe(BASE_SUM);
      expect(r.out[30].hipsPosition).toEqual(BASE_SAMPLE);
    }
  });

  it('1 フレームずつ処理(ライブ)しても、まとめて処理しても同じ', () => {
    const pipe = new MotionPipeline(OPTIONS);
    const live = seq().map((f) => pipe.process(f, calib()));
    expect(live).toEqual(solveSequence(seq(), calib(), OPTIONS));
  });
});

describe('平滑化の強さ', () => {
  it('「中」は従来値、なしは null、カスタムは入力値(止まる値は収める)', () => {
    expect(smoothParams(OPTIONS)).toEqual({ minCutoff: 1.2, beta: 1.5 });
    expect(smoothParams({ ...OPTIONS, smoothing: false })).toBeNull();
    expect(smoothParams({ ...OPTIONS, smoothPreset: 'custom', smoothMinCutoff: 0.8, smoothBeta: 0.3 })).toEqual({ minCutoff: 0.8, beta: 0.3 });
    expect(smoothParams({ ...OPTIONS, smoothPreset: 'custom', smoothMinCutoff: 0, smoothBeta: -1 })).toEqual({ minCutoff: 0.05, beta: 0 });
    expect(smoothParams({ ...OPTIONS, smoothPreset: 'custom' })).toEqual(SMOOTH_PRESETS.mid);
  });

  it('震えは 強 < 中 < 弱 < なし の順に小さい', () => {
    const frames = hipsSequence(() => 0, 3, 0.004);
    const s = (o: Partial<SolverOptions>) => std(hipsX({ ...OPTIONS, ...o }, frames));
    const [strong, mid, weak, off] = [s({ smoothPreset: 'strong' }), s({}), s({ smoothPreset: 'weak' }), s({ smoothing: false })];
    expect(strong).toBeLessThan(mid);
    expect(mid).toBeLessThan(weak);
    expect(weak).toBeLessThan(off);
  });
});

describe('速い動きへの追従', () => {
  // 1.0 秒から 0.1 秒かけて 0.5 m 動く。動き始めから、動いた量の 90% に届くまでの時間(秒)
  const jump = hipsSequence((t) => 0.5 * Math.min(1, Math.max(0, (t - 1) / 0.1)), 2);
  const timeTo90 = (o: SolverOptions) => {
    const x = hipsX(o, jump);
    return x.findIndex((v) => v >= 0.45) / FPS - 1;
  };

  it('beta があると、beta=0 より遅れが小さい(90% に届くまで: 実測: 中 0.167 秒 / beta=0 0.400 秒 / なし 0.100 秒)', () => {
    const mid = timeTo90(OPTIONS);
    const noBeta = timeTo90({ ...OPTIONS, smoothPreset: 'custom', smoothMinCutoff: 1.2, smoothBeta: 0 });
    expect(mid).toBeLessThan(noBeta);
    expect(mid).toBeCloseTo(0.167, 2);
    expect(noBeta).toBeCloseTo(0.4, 2);
    expect(timeTo90({ ...OPTIONS, smoothing: false })).toBeCloseTo(0.1, 2);
  });
});

describe('遅れなし(順方向+逆方向)', () => {
  const FRAME = 1 / FPS;
  const bump = hipsSequence((t) => 0.4 * Math.exp(-(((t - 1.5) / 0.2) ** 2)), 3);
  const peakT = (o: SolverOptions) => {
    const x = hipsX(o, bump);
    return x.indexOf(Math.max(...x)) / FPS;
  };

  it('通常は山が遅れ、遅れなしは山の位置が 1 フレーム以内', () => {
    expect(peakT(OPTIONS) - 1.5).toBeGreaterThan(FRAME); // 前提: 通常の平滑化は 1 フレームより遅れる
    expect(Math.abs(peakT({ ...OPTIONS, smoothZeroLag: true }) - 1.5)).toBeLessThanOrEqual(FRAME + 1e-9);
  });

  it('平滑化なしのときは、遅れなしにしても何も変わらない', () => {
    const off = { ...OPTIONS, smoothing: false };
    expect(hipsX({ ...off, smoothZeroLag: true }, bump)).toEqual(hipsX(off, bump));
  });

  it('キャリブなし・0 フレームでも動く', () => {
    expect(solveSequence([], null, { ...OPTIONS, smoothZeroLag: true })).toEqual([]);
    expect(solveSequence(bump, null, { ...OPTIONS, smoothZeroLag: true })).toHaveLength(bump.length);
  });
});

describe('選択範囲だけに適用', () => {
  const frames = hipsSequence((t) => 0.3 * Math.sin(t * 3), 4, 0.004);
  const on = solveSequence(frames, calib(), OPTIONS);
  const off = solveSequence(frames, calib(), { ...OPTIONS, smoothing: false });
  const [start, end] = [1.5, 2.5];
  const blended = blendSmoothedRange(on, off, start, end);

  it('範囲から 0.2 秒以上外は「なし」と同じ、0.2 秒以上内は「あり」と同じ', () => {
    blended.forEach((f, i) => {
      if (f.t <= start - 0.2 || f.t >= end + 0.2) expect(f).toEqual(off[i]);
      if (f.t >= start + 0.21 && f.t <= end - 0.21) expect(f).toEqual(on[i]);
    });
  });

  it('境目で飛ばない(隣のフレームとの差が、なし・ありそれぞれの差の範囲に収まる)', () => {
    const angle = (a: number[], b: number[]) => new Quaternion(...a).angleTo(new Quaternion(...b));
    const step = (fs: typeof on, i: number) => Math.abs(fs[i].hipsPosition[0] - fs[i - 1].hipsPosition[0]);
    const rot = (fs: typeof on, i: number) => angle(fs[i].rotations.hips, fs[i - 1].rotations.hips) + angle(fs[i].rotations.leftUpperArm, fs[i - 1].rotations.leftUpperArm);
    for (let i = 1; i < blended.length; i++) {
      expect(step(blended, i)).toBeLessThan(Math.max(step(on, i), step(off, i)) + 0.01);
      expect(rot(blended, i)).toBeLessThan(Math.max(rot(on, i), rot(off, i)) + 0.01);
    }
    // 境目ちょうどは、なし と あり の中間
    const k = Math.round(start * FPS);
    const [a, b] = [on[k].hipsPosition[0], off[k].hipsPosition[0]];
    expect(blended[k].hipsPosition[0]).toBeCloseTo((a + b) / 2, 9);
  });
});
