import { describe, expect, it } from 'vitest';
import { BLEND_USED, ExpressionState, mapExpressions, mirrorBlend, pickBlend } from './expressions';

const base = () => Object.fromEntries(BLEND_USED.map((k) => [k, 0])) as Record<string, number>;
const map = (o: Record<string, number>) => mapExpressions({ ...base(), ...o });

describe('ブレンドシェイプ → 表情の変換表', () => {
  it('無表情はすべて 0', () => {
    for (const v of Object.values(map({}))) expect(v).toBe(0);
  });

  it('まばたき: 両目なら blink、片目だけなら blinkLeft / blinkRight。足すと元の閉じ具合に戻る', () => {
    const both = map({ eyeBlinkLeft: 0.8, eyeBlinkRight: 0.8 });
    expect(both.blink).toBe(1);
    expect(both.blinkLeft).toBe(0);
    expect(both.blinkRight).toBe(0);
    const wink = map({ eyeBlinkLeft: 0.8, eyeBlinkRight: 0.1 }); // 本人の左目だけ閉じる
    expect(wink.blink).toBe(0);
    expect(wink.blinkLeft).toBe(1);
    expect(wink.blinkRight).toBe(0);
    const half = map({ eyeBlinkLeft: 0.45, eyeBlinkRight: 0.2 });
    expect(half.blink + half.blinkLeft).toBeCloseTo(0.5, 6);
    expect(half.blink + half.blinkRight).toBeCloseTo(0, 6);
  });

  it('口: 開けるだけなら aa、丸めて開ければ oh、丸めて閉じれば ou、横に広げて少し開ければ ee、広げて中くらいなら ih', () => {
    const aa = map({ jawOpen: 0.6 });
    expect(aa.aa).toBeCloseTo(1, 6);
    expect(aa.oh + aa.ou + aa.ee + aa.ih).toBeCloseTo(0, 6);
    const oh = map({ jawOpen: 0.45, mouthFunnel: 0.8 });
    expect(oh.oh).toBeGreaterThan(0.8);
    expect(oh.aa).toBe(0);
    const ou = map({ mouthPucker: 0.8, jawOpen: 0.02 });
    expect(ou.ou).toBeGreaterThan(0.8);
    expect(ou.oh).toBeLessThan(0.2);
    const ee = map({ mouthSmileLeft: 0.7, mouthSmileRight: 0.7, jawOpen: 0.1 });
    expect(ee.ee).toBeGreaterThan(0.5);
    const ih = map({ mouthStretchLeft: 0.7, mouthStretchRight: 0.7, jawOpen: 0.25 });
    expect(ih.ih).toBeGreaterThan(0.3);
    expect(ih.ih).toBeGreaterThan(ih.ee);
  });

  it('口を閉じた笑顔では ee / ih が出ない。口の値の合計は 1 以下', () => {
    const smile = map({ mouthSmileLeft: 0.9, mouthSmileRight: 0.9, jawOpen: 0 });
    expect(smile.ee + smile.ih).toBe(0);
    const mixed = map({ jawOpen: 0.5, mouthFunnel: 0.7, mouthSmileLeft: 0.8, mouthSmileRight: 0.8, mouthStretchLeft: 0.8, mouthStretchRight: 0.8 });
    expect(mixed.aa + mixed.ih + mixed.ou + mixed.ee + mixed.oh).toBeLessThanOrEqual(1 + 1e-9);
  });

  it('視線: 本人の左を見る(左目は外・右目は内)と lookYaw が正(アバターの左)、右なら負。下を見ると lookPitch が正', () => {
    const left = map({ eyeLookOutLeft: 1, eyeLookInRight: 1 });
    expect(left.lookYaw).toBeCloseTo(35, 6);
    const right = map({ eyeLookInLeft: 1, eyeLookOutRight: 1 });
    expect(right.lookYaw).toBeCloseTo(-35, 6);
    const down = map({ eyeLookDownLeft: 1, eyeLookDownRight: 1 });
    expect(down.lookPitch).toBeCloseTo(25, 6);
    const up = map({ eyeLookUpLeft: 0.4, eyeLookUpRight: 0.4 });
    expect(up.lookPitch).toBeCloseTo(-10, 6);
    // 目を閉じている間は視線を動かさない
    expect(map({ eyeLookDownLeft: 1, eyeLookDownRight: 1, eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9 }).lookPitch).toBe(0);
  });

  it('look 系のプリセットは出さない(キーに含まれない)', () => {
    expect(Object.keys(map({}))).not.toEqual(expect.arrayContaining(['lookUp']));
    expect(Object.keys(map({})).filter((k) => /^look(Up|Down|Left|Right)$/.test(k))).toEqual([]);
  });

  it('眉: 驚きと怒りだけ。最大 0.6 で、同時には出ない', () => {
    const surprised = map({ browInnerUp: 1, browOuterUpLeft: 1, browOuterUpRight: 1, eyeWideLeft: 1, eyeWideRight: 1 });
    expect(surprised.surprised).toBeCloseTo(0.6, 6);
    expect(surprised.angry).toBe(0);
    const angry = map({ browDownLeft: 1, browDownRight: 1, eyeSquintLeft: 1, eyeSquintRight: 1, noseSneerLeft: 1, noseSneerRight: 1 });
    expect(angry.angry).toBeCloseTo(0.6, 6);
    expect(angry.surprised).toBe(0);
    expect(map({ browInnerUp: 0.1 }).surprised).toBe(0); // 小さな動きは無視
  });

  it('鏡写し: Left と Right を入れ替える', () => {
    expect(mirrorBlend({ eyeBlinkLeft: 0.9, eyeBlinkRight: 0.1, jawOpen: 0.5 })).toEqual({ eyeBlinkRight: 0.9, eyeBlinkLeft: 0.1, jawOpen: 0.5 });
  });

  it('保存する名前だけ取り出し、小数 3 桁に丸める', () => {
    const p = pickBlend({ jawOpen: 0.123456, tongueOut: 1, _neutral: 0.9 });
    expect(p.jawOpen).toBe(0.123);
    expect(p.tongueOut).toBeUndefined();
    expect(Object.keys(p).length).toBe(BLEND_USED.length);
  });
});

describe('表情の平滑化・保持', () => {
  const FPS = 30;
  const blendAt = (blink: number) => ({ blend: { ...base(), eyeBlinkLeft: blink, eyeBlinkRight: blink } });

  it('0.15 秒のまばたき(三角波)でも、平滑化で消えず blink が 0.8 以上に届く', () => {
    const s = new ExpressionState();
    let peak = 0;
    for (let i = 0; i < 40; i++) {
      const t = i / FPS;
      const x = t - 0.5; // 0.5 秒から 0.15 秒間
      const raw = x < 0 || x > 0.15 ? 0 : 1 - Math.abs(x - 0.075) / 0.075;
      peak = Math.max(peak, s.update(t, blendAt(raw))!.blink);
    }
    expect(peak).toBeGreaterThanOrEqual(0.8);
  });

  it('止まっている間の細かい揺れ(口の値が 1 コマごとに ±0.04)は、平滑化で小さくなる', () => {
    const s = new ExpressionState();
    const swing = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
    const filtered: number[] = [];
    const rawMapped: number[] = [];
    for (let i = 0; i < 60; i++) {
      const blend = { ...base(), mouthPucker: 0.5 + (i % 2 ? 0.04 : -0.04) };
      const out = s.update(i / FPS, { blend })!.ou;
      if (i >= 20) {
        filtered.push(out);
        rawMapped.push(mapExpressions(blend).ou);
      }
    }
    expect(swing(filtered)).toBeLessThan(swing(rawMapped) * 0.8);
  });

  it('顔が映らなくなると 0.3 秒は直前の値を保ち、そのあと 0.5 秒かけて無表情に戻る', () => {
    const s = new ExpressionState();
    let t = 0; // 顔が最後に映った時刻
    for (let i = 0; i < 30; i++) s.update((t = i / FPS), { blend: { ...base(), jawOpen: 0.6 } });
    const held = s.update(t + 0.01, undefined)!.aa;
    expect(held).toBeGreaterThan(0.9);
    expect(s.update(t + 0.29, undefined)!.aa).toBeCloseTo(held, 6);
    const mid = s.update(t + 0.55, undefined)!.aa;
    expect(mid).toBeLessThan(held * 0.7);
    expect(mid).toBeGreaterThan(0);
    expect(s.update(t + 0.9, undefined)!.aa).toBe(0);
  });

  it('一度も顔が映っていないときは null(出力に表情を入れない)', () => {
    expect(new ExpressionState().update(0, undefined)).toBeNull();
  });
});
