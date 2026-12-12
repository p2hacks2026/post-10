import { describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';
import { LM, MIRROR_PAIRS } from '../pose/landmarks';
import { forwardKinematics, toRawFrame } from '../test/synthetic';
import type { HandObservation, RawFrame } from '../types';
import { BACK_FACING, correctBackFrame, detectBackFacing } from './facing';
import { solveSequence } from './solver';

// ---------- 判定: 段階 1 の CSV と同じ形(顔が見つかったか・手のラベル)の合成データ ----------

const FPS = 30;
/** yaw: 体の向き(度。判定が読む生のヨー)。省略は 0(正面) */
type Spec = { face: boolean; handL: 'Left' | 'Right' | null; handR: 'Left' | 'Right' | null; yaw?: number };
const hand = (handed: 'Left' | 'Right'): HandObservation => ({ world: [], score: 0.9, handed });

/** spec(t) に従う seconds 秒のフレーム列(判定は顔・手のラベル・肩と腰から読むヨーだけを見る) */
function series(seconds: number, spec: (t: number) => Spec): RawFrame[] {
  return Array.from({ length: Math.round(seconds * FPS) }, (_, i) => {
    const t = i / FPS;
    const s = spec(t);
    const base = toRawFrame(forwardKinematics({ hips: rotY(s.yaw ?? 0) }));
    const hands: NonNullable<RawFrame['hands']> = {};
    if (s.handL) hands.left = hand(s.handL);
    if (s.handR) hands.right = hand(s.handR);
    return { ...base, t, ...(s.face ? { face: { blend: {} } } : {}), ...(s.handL || s.handR ? { hands } : {}) };
  });
}

/** 正面: 顔あり・手のラベルは体と同じ側。back の区間: 顔なし・手のラベルは逆 */
const front: Spec = { face: true, handL: 'Left', handR: 'Right' };
const back: Spec = { face: false, handL: 'Right', handR: 'Left', yaw: 100 }; // 横を通ったあとの後ろ向き(生のヨーは 90° 以上)
const inAny = (t: number, ranges: [number, number][]) => ranges.some(([a, b]) => t >= a && t < b);

describe('detectBackFacing(判定)', () => {
  const truth: [number, number][] = [[10.6, 12.2], [23.8, 24.6]];

  it('後ろ向きの区間を 85% 以上拾い、正面の誤検出は 0 コマ(境目の前後 0.5 秒は除く)。横向き・ジャンプで顔が見つからないだけの区間は後ろ向きにしない', () => {
    // 正面でも顔が見つからない区間(横向き・ジャンプ): 手のラベルは正面のまま
    const lost: [number, number][] = [[3, 3.8], [17, 17.6], [30, 31]];
    const frames = series(35, (t) => (inAny(t, truth) ? back : inAny(t, lost) ? { ...front, face: false } : front));
    const r = detectBackFacing(frames);
    expect(r.usable).toBe(true);
    const inTruth = frames.filter((f) => inAny(f.t, truth));
    const hit = inTruth.filter((f) => r.mode[frames.indexOf(f)] !== 0).length;
    expect(hit / inTruth.length).toBeGreaterThanOrEqual(0.85);
    const margin = BACK_FACING.extendSeconds + 0.1; // 区間の両端は、最大 extendSeconds 広げる
    const falsePositives = frames.filter((f, i) => r.mode[i] !== 0 && !truth.some(([a, b]) => f.t >= a - margin && f.t < b + margin));
    expect(falsePositives).toHaveLength(0);
    expect(r.ranges).toHaveLength(2);
  });

  it('顔が見つからない区間があっても、手のラベルが正面のままなら後ろ向きにならない', () => {
    const r = detectBackFacing(series(6, (t) => (t > 2 && t < 4 ? { ...front, face: false } : front)));
    expect(r.mode.some((m) => m !== 0)).toBe(false);
  });

  it('短い乱れは後ろ向きにならない。短い区間は捨てる(最小の継続時間)', () => {
    // 窓(前後 0.25 秒)の半分を超えないほど短い乱れは、そもそも入る条件を満たさない
    expect(detectBackFacing(series(6, (t) => (t >= 2 && t < 2.2 ? back : front))).mode.some((m) => m !== 0)).toBe(false);
    // 入る条件を満たす区間(0.9 秒)は、最小の継続時間を超えれば残り、超えなければ捨てる
    const frames = series(6, (t) => (t >= 2 && t < 2.9 ? back : front));
    const kept = detectBackFacing(frames);
    expect(kept.ranges).toHaveLength(1);
    expect(kept.ranges[0][1] - kept.ranges[0][0]).toBeGreaterThanOrEqual(BACK_FACING.minSeconds);
    const orig = BACK_FACING.minSeconds;
    BACK_FACING.minSeconds = 5;
    try {
      const dropped = detectBackFacing(frames);
      expect(dropped.ranges).toHaveLength(0);
      expect(dropped.mode.some((m) => m !== 0)).toBe(false);
    } finally {
      BACK_FACING.minSeconds = orig;
    }
  });

  it('手の判定がない区間が続くとき: 入らない(顔だけでは後ろ向きにしない)/ 後ろ向きの途中なら保つ', () => {
    const noHands = (s: Spec): Spec => ({ ...s, handL: null, handR: null });
    // 顔が見つからず手の判定もない 2 秒: 入らない
    expect(detectBackFacing(series(8, (t) => (t >= 2 && t < 4 ? noHands({ ...front, face: false }) : front))).mode.some((m) => m !== 0)).toBe(false);
    // 後ろ向きの途中(3.0〜3.8 秒)で手の判定が途切れても、後ろ向きのまま
    const r = detectBackFacing(series(8, (t) => (t >= 2 && t < 5 ? (t >= 3 && t < 3.8 ? noHands(back) : back) : front)));
    const mid = r.mode.filter((_, i) => i / FPS >= 3.1 && i / FPS < 3.7);
    expect(mid.every((m) => m !== 0)).toBe(true);
    expect(r.ranges).toHaveLength(1);
  });

  it('入る・出るで閾値が違う: 顔が見つからない割合が 0.3〜0.5 の間で揺れるとき、入っていれば出ず、入っていなければ入らない', () => {
    // 5〜8 秒: 顔が見つからない割合 0.4(手のラベルは逆)。5 コマに 2 コマだけ見つからない
    const lost = (t: number) => Math.round(t * FPS) % 5 < 2;
    const wasBack = detectBackFacing(series(10, (t) => (t >= 2 && t < 5 ? back : t >= 5 && t < 8 ? { ...back, face: !lost(t) } : front)));
    expect(wasBack.ranges).toHaveLength(1);
    expect(wasBack.ranges[0][1]).toBeGreaterThan(7.5); // 0.4 は出る条件(< 0.3)を満たさないので、8 秒まで続く
    const never = detectBackFacing(series(10, (t) => (t >= 2 && t < 8 ? { ...back, face: !lost(t) } : front)));
    expect(never.mode.some((m) => m !== 0)).toBe(false); // 0.4 は入る条件(> 0.5)を満たさない
  });

  it('手のラベルか顔の観測がない録画は判定できない', () => {
    const noFace = series(3, () => ({ face: false, handL: 'Right', handR: 'Left' }));
    expect(detectBackFacing(noFace).usable).toBe(false);
    const noHands = series(3, () => ({ face: true, handL: null, handR: null }));
    expect(detectBackFacing(noHands).usable).toBe(false);
    expect(detectBackFacing([]).usable).toBe(false);
  });
});

describe('detectBackFacing(横を通ったこと・反転するコマ・両端)', () => {
  it('横を通っていない(ヨーが 30° 以内の)区間は、顔が見つからず手の判定が逆でも後ろ向きに入らない', () => {
    const r = detectBackFacing(series(8, (t) => (t >= 2 && t < 5 ? { face: false, handL: 'Right', handR: 'Left', yaw: 20 * Math.sin(t * 6) } : front)));
    expect(r.usable).toBe(true);
    expect(r.mode.some((m) => m !== 0)).toBe(false);
  });

  it('入る時点の前 0.6 秒に横を通っていれば入る(ヨー 60° 以上)。通ったのが 0.6 秒より前なら入らない', () => {
    const lostHands = { face: false, handL: 'Right', handR: 'Left' } as const;
    const near = detectBackFacing(series(8, (t) => (t >= 2 && t < 5 ? { ...lostHands, yaw: 70 } : front)));
    expect(near.ranges).toHaveLength(1);
    // 1.0 秒前に 70° を通ったが、入る条件がそろう 2.3 秒ごろには 0.6 秒より前になっている
    const old = detectBackFacing(series(8, (t) => (t < 1 ? { ...front, yaw: 70 } : t >= 2 && t < 5 ? { ...lostHands, yaw: 10 } : front)));
    expect(old.mode.some((m) => m !== 0)).toBe(false);
  });

  it('反転するのは、区間の中で生のヨーの絶対値が 90° 未満のコマだけ(90° 以上は MediaPipe が正しく出している)', () => {
    // 10〜20 秒が区間。生のヨーは 100°(正しく出ている)→ 区間の途中から 50°(折り返し)
    const r = detectBackFacing(series(30, (t) => (t >= 10 && t < 20 ? { face: false, handL: 'Right', handR: 'Left', yaw: t < 15 ? 100 : 50 } : front)));
    const at = (t: number) => r.mode[Math.round(t * FPS)];
    expect(at(12)).toBe(1);
    expect(at(17)).toBe(2);
    expect(at(25)).toBe(0);
  });

  it('区間の両端は、外側 0.4 秒以内で生のヨーの絶対値が 90° にいちばん近いコマまで広げる', () => {
    // 区間の前の 0.4 秒でヨーが 60° → 90°、区間のあと 0.4 秒で 90° → 60° に動く(ヨーは区間の中で 100°)
    const yawAt = (t: number) => (t >= 9.6 && t < 10 ? 60 + ((t - 9.6) / 0.4) * 30 : t >= 10.5 && t < 12 ? 100 : t >= 12 && t < 12.4 ? 90 - ((t - 12) / 0.4) * 30 : 0);
    const frames = series(20, (t) => (t >= 10.2 && t < 12.2 ? { face: false, handL: 'Right', handR: 'Left', yaw: Math.max(yawAt(t), 95) } : { ...front, yaw: yawAt(t) }));
    const r = detectBackFacing(frames);
    expect(r.ranges).toHaveLength(1);
    const [a, b] = r.ranges[0];
    expect(a).toBeLessThan(10.2 - 0.1); // 判定した区間の始まりより前へ広がる
    expect(a).toBeGreaterThanOrEqual(10.2 - BACK_FACING.extendSeconds - 0.05);
    expect(b).toBeGreaterThan(12.2);
    expect(b).toBeLessThanOrEqual(12.2 + BACK_FACING.extendSeconds + 0.1);
  });
});

// ---------- 補正: 0→360° 回る合成データ。後ろ向きでは MediaPipe と同じ間違い(左右入れ替え + z 反転) ----------

const rotY = (deg: number) => new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), (deg * Math.PI) / 180);
const rotZ = (rad: number) => new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), rad);

/** 正しい骨格(体を deg 回す。左腕だけ上げる) */
function trueFrame(t: number, deg: number): RawFrame {
  return { ...toRawFrame(forwardKinematics({ hips: rotY(deg), leftUpperArm: rotZ(1.0) }), { t }) };
}

/** MediaPipe と同じ間違い: 左右のラベルを入れ替え、z を反転する */
function wrongFrame(f: RawFrame): RawFrame {
  const swap = <T,>(pts: T[]) => {
    const o = pts.slice();
    for (const [a, b] of MIRROR_PAIRS) [o[a], o[b]] = [o[b], o[a]];
    return o;
  };
  return { ...f, image: swap(f.image), world: swap(f.world).map((p) => ({ ...p, z: -p.z })) };
}

const SPIN_SECONDS = 8;
/**
 * 真のヨーが switchDeg〜360° − switchDeg のコマで、MediaPipe が間違う(間違った形・手のラベルは逆)。switchDeg = null は最初から正しい。
 * 顔は、体が真後ろ寄り(cos < 0.25)のとき見つからない(間違っていない横向きでも見つからないので、手のラベルは正しいまま)
 */
function spin(switchDeg: number | null): { frames: RawFrame[]; truth: RawFrame[]; isWrong: boolean[]; degs: number[] } {
  const n = SPIN_SECONDS * FPS;
  const truth: RawFrame[] = [];
  const frames: RawFrame[] = [];
  const isWrong: boolean[] = [];
  const degs: number[] = [];
  for (let i = 0; i < n; i++) {
    const deg = (i / n) * 360;
    const t = i / FPS;
    const tf = trueFrame(t, deg);
    const wrong = switchDeg !== null && deg > switchDeg && deg < 360 - switchDeg;
    const faceLost = Math.cos((deg * Math.PI) / 180) < 0.25;
    const hands = { left: hand(wrong ? 'Right' : 'Left'), right: hand(wrong ? 'Left' : 'Right') };
    truth.push(tf);
    isWrong.push(wrong);
    degs.push(deg);
    frames.push({ ...(wrong ? wrongFrame(tf) : tf), hands, ...(faceLost ? {} : { face: { blend: {} } }) });
  }
  return { frames, truth, isWrong, degs };
}

/** MotionFrame の骨の回転どうしの角度の差(度) */
const angle = (a: [number, number, number, number], b: [number, number, number, number]) =>
  (2 * Math.acos(Math.min(1, Math.abs(new Quaternion(...a).dot(new Quaternion(...b))))) * 180) / Math.PI;
const yawOf = (q: [number, number, number, number]) => (new Euler().setFromQuaternion(new Quaternion(...q), 'YXZ').y * 180) / Math.PI;

describe('後ろ向きの補正', () => {
  const opt = { horizontalFov: 60, mirror: false, smoothing: false, fixHandsBehindHead: false } as const;

  it('correctBackFrame は、MediaPipe と同じ間違いを元の形に戻す(画面上の位置 x, y は変えない)', () => {
    const t = trueFrame(0, 180);
    const wrong = wrongFrame(t);
    const fixed = correctBackFrame(wrong);
    fixed.world.forEach((p, i) => {
      expect(p.x).toBeCloseTo(t.world[i].x, 9);
      expect(p.y).toBeCloseTo(t.world[i].y, 9);
      expect(p.z).toBeCloseTo(t.world[i].z, 9);
    });
    fixed.image.forEach((p, i) => {
      expect(p.x).toBeCloseTo(t.image[i].x, 9);
      expect(p.y).toBeCloseTo(t.image[i].y, 9);
    });
    // 補正は、間違った形の image の x, y をそのまま持つ(座標は動かさず、ラベルだけ入れ替える)
    expect(correctBackFrame(wrong).image[LM.leftWrist].x).toBeCloseTo(wrong.image[LM.rightWrist].x, 12);
  });

  it('手・顔の観測も、画像は鏡写しにせず左右の側だけ入れ替わる', () => {
    const f: RawFrame = { ...trueFrame(0, 0), hands: { left: { world: [{ x: 1, y: 2, z: 3 }], score: 1, handed: 'Left' } }, face: { blend: { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.1 } } };
    const c = correctBackFrame(f);
    expect(c.hands?.left).toBeUndefined();
    expect(c.hands?.right?.world[0].x).toBe(1); // x は反転しない
    expect(c.face?.blend.eyeBlinkRight).toBe(0.9);
  });

  // MediaPipe の切り替わり(真のヨー)が 90° なら、折り返しの前後で値が連続。120° なら 60° に跳ぶが、跳んだあとは 90° 未満なので反転で直せる。
  // 切り替わりが起きない(最初から正しい)ときは、何も補正しない
  for (const switchDeg of [120, 90, null]) {
    it(`切り替わり ${switchDeg ?? 'なし'}°: 補正後の腰のヨーが 1 コマ 30° 未満の変化で連続し、後ろ向きでは 180° 付近になる`, () => {
      const { frames, degs } = spin(switchDeg);
      const m = solveSequence(frames, null, { ...opt, backFacing: true });
      let worst = 0;
      for (let i = 1; i < m.length; i++) {
        worst = Math.max(worst, Math.abs(((yawOf(m[i].rotations.hips) - yawOf(m[i - 1].rotations.hips) + 540) % 360) - 180));
      }
      expect(worst).toBeLessThan(30);
      const back = m.filter((_, i) => degs[i] > 160 && degs[i] < 200);
      expect(back.length).toBeGreaterThan(20);
      for (const f of back) expect(Math.abs(yawOf(f.rotations.hips))).toBeGreaterThan(160);
    });
  }

  it('切り替わり 60°(横を通る前に MediaPipe が間違えはじめる)は限界: 間違ったコマの生のヨーが 90° 以上に出る(120° 付近に跳ぶ)ので、正しいコマと区別できず、その 1 コマの跳び(約 60°)は残る。後ろ向きの中心は直る', () => {
    const { frames, degs } = spin(60);
    const m = solveSequence(frames, null, { ...opt, backFacing: true });
    let worst = 0;
    for (let i = 1; i < m.length; i++) worst = Math.max(worst, Math.abs(((yawOf(m[i].rotations.hips) - yawOf(m[i - 1].rotations.hips) + 540) % 360) - 180));
    expect(worst).toBeGreaterThan(45); // 跳びは MediaPipe の出力そのもの(補正の対象外)
    expect(worst).toBeLessThan(65);
    for (const f of m.filter((_, i) => degs[i] > 160 && degs[i] < 200)) expect(Math.abs(yawOf(f.rotations.hips))).toBeGreaterThan(160);
  });

  it('後ろ向きの区間で、腰と左右の腕が正しい向き・正しい側にある(正しい骨格で解いた結果と 5° 以内)', () => {
    const { frames, truth, isWrong } = spin(90);
    const fixed = solveSequence(frames, null, { ...opt, backFacing: true });
    const plain = solveSequence(frames, null, { ...opt });
    const ref = solveSequence(truth, null, { ...opt });
    const interior = (i: number) => isWrong.slice(Math.max(0, i - 12), i + 13).every(Boolean); // 境目の前後 0.4 秒を除く
    let n = 0;
    let plainWorst = 0;
    for (let i = 0; i < frames.length; i++) {
      if (!interior(i)) continue;
      n++;
      for (const bone of ['hips', 'leftUpperArm', 'rightUpperArm'] as const) {
        expect(angle(fixed[i].rotations[bone], ref[i].rotations[bone])).toBeLessThan(5);
      }
      plainWorst = Math.max(plainWorst, angle(plain[i].rotations.leftUpperArm, ref[i].rotations.leftUpperArm));
    }
    expect(n).toBeGreaterThan(60);
    expect(plainWorst).toBeGreaterThan(30); // 補正しないと、左右の腕が入れ替わったまま(テストが判別できていること)
  });

  it('オフ(省略・false)の出力は、後ろ向きのデータでも同じ。オンでも後ろ向きがなければ同じ', () => {
    const { frames } = spin(90);
    const off = solveSequence(frames, null, { ...opt });
    expect(solveSequence(frames, null, { ...opt, backFacing: false })).toEqual(off);
    const frontOnly = frames.slice(0, 60).map((f) => ({ ...f }));
    expect(solveSequence(frontOnly, null, { ...opt, backFacing: true })).toEqual(solveSequence(frontOnly, null, { ...opt }));
    const right = spin(null).frames;
    expect(solveSequence(right, null, { ...opt, backFacing: true })).toEqual(solveSequence(right, null, { ...opt }));
  });

  it('手・顔の観測がないデータでは、オンにしても何も変わらない(判定できない)', () => {
    const frames = spin(90).frames.map(({ hands, face, ...f }) => f as RawFrame);
    expect(solveSequence(frames, null, { ...opt, backFacing: true })).toEqual(solveSequence(frames, null, { ...opt }));
  });
});
