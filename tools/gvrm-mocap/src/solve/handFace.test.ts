import { describe, expect, it } from 'vitest';
import { Euler, Quaternion } from 'three';
import { HAND_FADE_SECONDS, HAND_HOLD_SECONDS, HandFaceState, type HandSolved } from './handFace';
import { BLEND_USED } from './expressions';
import { fingersFromParams } from './fingers';
import { solveRotations, solveSequence } from './solver';
import { forwardKinematics, toRawFrame } from '../test/synthetic';
import { handObservation, handParams, OPEN_HAND } from '../test/syntheticHand';
import { FINGER_BONES, type RawFrame, type SolverOptions, type VrmBoneName } from '../types';

const deg = (d: number) => (d * Math.PI) / 180;
const eul = (x: number, y: number, z: number) => new Quaternion().setFromEuler(new Euler(deg(x), deg(y), deg(z)));
const angle = (a: ArrayLike<number>, b: Quaternion) => (new Quaternion(...(a as [number, number, number, number])).angleTo(b) * 180) / Math.PI;
const FPS = 30;
const OPTIONS: SolverOptions = { horizontalFov: 60, mirror: false };
const FLEX = handParams({ flex: { Index: [60, 70, 40], Middle: [50, 60, 30] }, thumb: [30, 30] });
const blend = (o: Record<string, number> = {}) => ({ blend: { ...Object.fromEntries(BLEND_USED.map((k) => [k, 0])), ...o } });

/** T ポーズの人に、手と顔の観測を付けた n 秒分のフレーム */
function frames(seconds: number, hands: (t: number) => RawFrame['hands'], face?: (t: number) => RawFrame['face']): RawFrame[] {
  return Array.from({ length: Math.round(seconds * FPS) }, (_, i) => {
    const t = i / FPS;
    const f = toRawFrame(forwardKinematics({}), { t });
    const h = hands(t);
    const fc = face?.(t);
    return { ...f, ...(h ? { hands: h } : {}), ...(fc ? { face: fc } : {}) };
  });
}
const both = (params: number[], palm = new Quaternion()): RawFrame['hands'] => ({
  left: handObservation('left', palm, params),
  right: handObservation('right', palm, params),
});

describe('手・顔が OFF のときは、今と完全に同じ出力', () => {
  const seq = (withData: boolean) => frames(1, () => (withData ? both(FLEX) : undefined), () => (withData ? blend({ jawOpen: 0.5 }) : undefined));
  it.each([
    ['どちらも省略', {}],
    ['どちらも false', { hands: false, face: false }],
    ['鏡写し', { mirror: true }],
  ])('観測が保存されていても使わない(%s)', (_, extra) => {
    const o = { ...OPTIONS, ...extra };
    const a = solveSequence(seq(true), null, o);
    const b = solveSequence(seq(false), null, o);
    expect(a).toEqual(b);
    expect(a.every((f) => !('fingers' in f) && !('expressions' in f))).toBe(true);
  });

  it('手だけオンなら、顔のデータがあっても表情は出ない(その逆も)', () => {
    const hands = solveSequence(seq(true), null, { ...OPTIONS, hands: true });
    expect(hands.every((f) => f.fingers && !f.expressions)).toBe(true);
    const face = solveSequence(seq(true), null, { ...OPTIONS, face: true });
    expect(face.every((f) => f.expressions && !f.fingers)).toBe(true);
  });

  it('オンに戻すと、再解析なしで保存済みの観測が使われる', () => {
    const data = seq(true);
    expect(solveSequence(data, null, { ...OPTIONS, hands: false })[10].fingers).toBeUndefined();
    expect(solveSequence(data, null, { ...OPTIONS, hands: true })[10].fingers).toBeDefined();
  });
});

describe('手がオンのとき', () => {
  it('指の回転が観測どおりに入る(左右とも 5° 以内)', () => {
    const out = solveSequence(frames(1, () => both(FLEX)), null, { ...OPTIONS, hands: true }).at(-1)!;
    for (const side of ['left', 'right'] as const) {
      const truth = fingersFromParams(FLEX, side);
      for (const b of FINGER_BONES.filter((n) => n.startsWith(side))) expect(angle(out.fingers![b], new Quaternion(...truth[b])), b).toBeLessThan(5);
    }
  });

  it('鏡写し: 左手の観測が右の骨に入り、同じ曲げになる', () => {
    const left = frames(1, () => ({ left: handObservation('left', new Quaternion(), FLEX) }));
    const out = solveSequence(left, null, { ...OPTIONS, mirror: true, hands: true }).at(-1)!;
    const truth = fingersFromParams(FLEX, 'right');
    expect(angle(out.fingers!.rightIndexProximal, new Quaternion(...truth.rightIndexProximal))).toBeLessThan(5);
    expect(angle(out.fingers!.leftIndexProximal, new Quaternion())).toBeLessThan(0.01); // 映っていない側は開いた手
  });

  it('片方の手だけ映っていても、30 本そろう(映っていない側は開いた手)', () => {
    const out = solveSequence(frames(1, () => ({ right: handObservation('right', new Quaternion(), FLEX) })), null, { ...OPTIONS, hands: true }).at(-1)!;
    expect(Object.keys(out.fingers!).length).toBe(30);
    expect(angle(out.fingers!.leftIndexProximal, new Quaternion())).toBeLessThan(0.01);
  });

  it('一度も手が映らなければ指は出さない', () => {
    const out = solveSequence(frames(1, () => undefined), null, { ...OPTIONS, hands: true });
    expect(out.every((f) => !f.fingers)).toBe(true);
  });
});

describe('手が映らないフレームが続くとき', () => {
  const run = (until: number, total: number, score = 0.95) => {
    const state = new HandFaceState();
    const out: { t: number; left: HandSolved | null }[] = [];
    for (let i = 0; i < Math.round(total * FPS); i++) {
      const t = i / FPS;
      const h = t < until ? { left: handObservation('left', new Quaternion(), FLEX, score) } : undefined;
      out.push({ t, left: state.update(t, h, 'off').hands?.left ?? null });
    }
    return out;
  };
  const bend = (s: HandSolved | null) => angle(s!.fingers.leftIndexProximal, new Quaternion());

  it('直前の値を保持し、そのあと徐々に開いた手に戻る', () => {
    const out = run(1, 3);
    const last = out.find((o) => o.t >= 1 - 1 / FPS)!;
    const lastBend = bend(last.left);
    expect(lastBend).toBeGreaterThan(40);
    // 保持: 途切れてから 0.3 秒までは変わらない
    const held = out.filter((o) => o.t > 1 && o.t <= 1 - 1 / FPS + HAND_HOLD_SECONDS - 0.01);
    expect(held.length).toBeGreaterThan(5);
    for (const o of held) expect(bend(o.left)).toBeCloseTo(lastBend, 6);
    // 戻る: 単調に減って、0.3 + 0.5 秒後には開いた手
    const fade = out.filter((o) => o.t > 1.3 && o.t < 1.8).map((o) => bend(o.left));
    for (let i = 1; i < fade.length; i++) expect(fade[i]).toBeLessThanOrEqual(fade[i - 1] + 1e-9);
    expect(fade.at(-1)!).toBeLessThan(lastBend * 0.5);
    expect(bend(out.find((o) => o.t >= 1 - 1 / FPS + HAND_HOLD_SECONDS + HAND_FADE_SECONDS + 0.05)!.left)).toBeLessThan(0.5);
    expect(out.at(-1)!.left!.weight).toBe(0);
  });

  it('信頼度の低い検出は、映っていないのと同じに扱う', () => {
    const out = run(3, 2, 0.3);
    expect(out.every((o) => o.left === null)).toBe(true);
  });

  it('1 コマだけ手のひらが反転する誤検出は、1 コマで追従しきらない(暴れるくらいなら止める)', () => {
    const state = new HandFaceState();
    let before = new Quaternion();
    let spike = new Quaternion();
    for (let i = 0; i < 40; i++) {
      const t = i / FPS;
      const palm = i === 30 ? eul(170, 0, 0) : new Quaternion();
      const s = state.update(t, { left: handObservation('left', palm, FLEX) }, 'off').hands!.left!;
      if (i === 29) before = s.palm;
      if (i === 30) spike = s.palm;
    }
    expect(spike.angleTo(before)).toBeLessThan(deg(40));
  });
});

describe('手首のひねりの分離', () => {
  const armPose = (hand = new Quaternion()) => toRawFrame(forwardKinematics({ leftHand: hand })).world;
  const solved = (palm: Quaternion, hand = new Quaternion()) => {
    const hs: HandSolved = { palm, weight: 1, fingers: fingersFromParams(OPEN_HAND, 'left') };
    return solveRotations(armPose(hand), new Quaternion(), { left: hs, right: null }).rotations;
  };

  it('手のひらを前腕の軸まわりに 90° ひねると、ひねりは lowerArm に入り、hand は 0 のまま', () => {
    const r = solved(eul(90, 0, 0));
    expect(angle(r.leftLowerArm, eul(90, 0, 0))).toBeLessThan(0.5);
    expect(angle(r.leftHand, new Quaternion())).toBeLessThan(0.5);
  });

  it('ひねり 60° + 曲げ(Z 軸まわり)20° なら、ひねりは lowerArm、曲げは hand に分かれる。手のワールド向きは手のひらどおり', () => {
    const palm = eul(60, 0, 0).multiply(eul(0, 0, 20));
    const r = solved(palm, eul(0, 0, 20)); // 体の推定でも 20° 曲がっている手
    expect(angle(r.leftLowerArm, eul(60, 0, 0))).toBeLessThan(1);
    expect(angle(r.leftHand, eul(0, 0, 20))).toBeLessThan(1);
    const world = new Quaternion(...r.leftLowerArm).multiply(new Quaternion(...r.leftHand));
    expect(world.angleTo(palm)).toBeLessThan(deg(1));
  });

  it('体の推定との食い違い(60° 前後)は、ひねりを除いた部分だけで比べる: 手のひらを上に向けた(180° ひねった)姿勢も捨てない', () => {
    const r = solved(eul(170, 0, 0)); // ほぼ 180° のひねり。体の推定(ひねりなし)とは swing の差が 0
    expect(angle(r.leftLowerArm, eul(170, 0, 0))).toBeLessThan(1);
    expect(angle(r.leftHand, new Quaternion())).toBeLessThan(0.5);
  });

  it('ひねりを除いた部分が体の推定から 60° 以上ずれていたら、体の推定に戻る(ひねりも使わない)', () => {
    const palm = eul(60, 0, 0).multiply(eul(0, 0, 100)); // 体の推定は T ポーズ(曲げなし)
    const r = solved(palm);
    expect(angle(r.leftHand, new Quaternion())).toBeLessThan(1);
    expect(angle(r.leftLowerArm, new Quaternion())).toBeLessThan(1);
  });

  it('手首の曲げ・振りは ±80° まで(ひねりは制限しない)', () => {
    const r = solved(eul(0, 0, 85), eul(0, 0, 85)); // 体の推定も 85° 曲がっていて、食い違いなし
    expect(angle(r.leftHand, new Quaternion())).toBeCloseTo(80, 0);
    const t = solved(eul(120, 0, 0));
    expect(angle(t.leftLowerArm, eul(120, 0, 0))).toBeLessThan(1);
  });

  it('手の観測がない(weight 0)ときは、今までどおり体の推定の半分', () => {
    const base = solveRotations(armPose(eul(0, 0, 40))).rotations;
    const hs: HandSolved = { palm: eul(60, 0, 0), weight: 0, fingers: fingersFromParams(OPEN_HAND, 'left') };
    const same = solveRotations(armPose(eul(0, 0, 40)), new Quaternion(), { left: hs, right: null }).rotations;
    for (const b of Object.keys(base) as VrmBoneName[]) expect(same[b]).toEqual(base[b]);
  });
});
