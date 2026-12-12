import { describe, expect, it } from 'vitest';
import { LM } from '../pose/landmarks';
import type { HandObservation, Landmark, RawFrame } from '../types';
import { cuesToCsv, facingCues, parseRanges, scoreCues, wrapDeg, yawJumps } from './facing';

const pt = (x = 0, y = 0, z = 0, visibility = 1): Landmark => ({ x, y, z, visibility });

/** 体を y 軸まわりに yaw 度回した骨格(ラベルは回転なりのまま)。肩幅・腰幅 0.4 m、足は前(カメラ側 = -z)に 0.1 m */
function frame(t: number, yawDeg: number, extra: Partial<RawFrame> = {}): RawFrame {
  const a = (yawDeg * Math.PI) / 180;
  const side = (s: number, y: number) => pt(s * 0.2 * Math.cos(a), y, s * 0.2 * Math.sin(a)); // s=+1: ラベル上の左
  const world = Array.from({ length: 33 }, () => pt());
  world[LM.leftShoulder] = side(1, -0.5);
  world[LM.rightShoulder] = side(-1, -0.5);
  world[LM.leftHip] = side(1, 0);
  world[LM.rightHip] = side(-1, 0);
  world[LM.leftHeel] = pt(0, 0.9, 0);
  world[LM.rightHeel] = pt(0, 0.9, 0);
  world[LM.leftFootIndex] = pt(0, 0.95, -0.1);
  world[LM.rightFootIndex] = pt(0, 0.95, -0.1);
  return { t, image: Array.from({ length: 33 }, () => pt(0.5, 0.5, 0)), world, width: 100, height: 100, ...extra };
}

const hand = (handed?: 'Left' | 'Right'): HandObservation => ({ world: [], score: 0.9, ...(handed ? { handed } : {}) });

describe('facingCues', () => {
  it('正面はヨー 0、肩・腰・合成が同じ', () => {
    const c = facingCues([frame(0, 0)])[0];
    expect(c.yaw).toBeCloseTo(0, 6);
    expect(c.yawShoulder).toBeCloseTo(0, 6);
    expect(c.yawHip).toBeCloseTo(0, 6);
  });

  it('回すとヨーが回した角度になり、前のコマからの変化が出る', () => {
    const [a, b] = facingCues([frame(0, 10), frame(0.1, 40)]);
    expect(a.dYaw).toBe(0);
    expect(b.yaw).toBeCloseTo(40, 4);
    expect(b.dYaw).toBeCloseTo(30, 4);
  });

  it('±180° をまたぐ変化は小さい変化として出す(179° → -179° は +2°)', () => {
    const [, b] = facingCues([frame(0, 179), frame(0.1, 181)]);
    expect(b.dYaw).toBeCloseTo(2, 4);
    expect(wrapDeg(-350)).toBeCloseTo(10, 10);
  });

  it('ラベルが入れ替わって z も反転したコマ(MediaPipe と同じ間違い)は、真横で跳ばずに折り返す', () => {
    // 真のヨー θ のとき、間違いは左右入れ替え + z 反転 → ラベル上のベクトルは (-cosθ, +sinθ)。θ = 90° の前後で値は連続
    const wrongYaw = (deg: number) => {
      const a = (deg * Math.PI) / 180;
      return (Math.atan2(Math.sin(a), -Math.cos(a)) * 180) / Math.PI;
    };
    const [ok89] = facingCues([frame(0, 89)]);
    expect(ok89.yaw).toBeCloseTo(89, 4);
    expect(wrongYaw(91)).toBeCloseTo(89, 4); // 真のヨーが 91° 以降は、間違ったラベルのまま 89°, 88°, … と折り返す(180° − θ)
  });

  it('つま先がかかとよりカメラ側なら負', () => {
    expect(facingCues([frame(0, 0)])[0].toeHeel).toBeCloseTo(-0.1, 6);
  });

  it('顔の観測が 1 コマもなければ faceFound は null、あれば見つかったコマだけ true', () => {
    expect(facingCues([frame(0, 0), frame(1, 0)]).map((c) => c.faceFound)).toEqual([null, null]);
    expect(facingCues([frame(0, 0, { face: { blend: {} } }), frame(1, 0)]).map((c) => c.faceFound)).toEqual([true, false]);
  });

  it('手のラベルは生のまま持ち、手がなければ null', () => {
    const [c] = facingCues([frame(0, 0, { hands: { left: hand('Left') } })]);
    expect(c.handedL).toBe('Left');
    expect(c.handedR).toBeNull();
  });

  it('跳びの時刻と CSV', () => {
    const cues = facingCues([frame(0, 0), frame(0.1, 20), frame(0.2, 170), frame(0.3, 172)]);
    expect(yawJumps(cues)).toEqual([0.2]);
    const csv = cuesToCsv(cues).split('\n');
    expect(csv).toHaveLength(5);
    expect(csv[0].split(',')).toHaveLength(csv[1].split(',').length);
  });
});

describe('scoreCues / parseRanges', () => {
  it('範囲の文字列を読む(読めない部分は捨てる)', () => {
    expect(parseRanges('2-5.5, 9〜12 abc 7-3')).toEqual([[2, 5.5], [9, 12]]);
    expect(parseRanges('')).toEqual([]);
  });

  it('後ろ向きの区間で当たり、正面の区間で外れを数える。手のラベルは「左手首の手が Right」なら逆', () => {
    const cues = facingCues([
      frame(0, 0, { hands: { left: hand('Left') } }), // 正面・正しい
      frame(1, 170, { hands: { left: hand('Right') } }), // 後ろ向き・逆
      frame(2, 170), // 後ろ向き・手なし
    ]);
    const s = scoreCues(cues, [[1, 3]]);
    expect(s.hand).toMatchObject({ backHit: 1, backNone: 1, frontOk: 1 });
    expect(s.yaw).toMatchObject({ backHit: 2, frontOk: 1 });
    expect(s.faceFound).toMatchObject({ backNone: 2, frontNone: 1 });
  });
});
