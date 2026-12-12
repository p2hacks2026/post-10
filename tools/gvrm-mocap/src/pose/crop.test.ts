import { describe, expect, it } from 'vitest';
import { bodyScale, cropToSource, faceCrop, handCrop, matchWrist, FACE_CROP_RATIO, HAND_CROP_RATIO } from './crop';
import { LM } from './landmarks';
import { forwardKinematics, toRawFrame } from '../test/synthetic';
import type { RawFrame } from '../types';

/** 画面の高さに対する人の大きさ(カメラまでの距離)を変えた T ポーズ。距離が 2 倍なら体の大きさは半分 */
const person = (distance: number, o: Partial<{ width: number; height: number }> = {}): RawFrame => toRawFrame(forwardKinematics({}), { cameraDistance: distance, cameraHeight: 1.2, ...o });

describe('切り出し範囲は体の大きさに比例する', () => {
  it('人が 2 倍遠くなる(体が半分に映る)と、手・顔の範囲の一辺も半分になる', () => {
    const near = person(2);
    const far = person(4);
    expect(bodyScale(far)! / bodyScale(near)!).toBeCloseTo(0.5, 1);
    for (const side of ['left', 'right'] as const) {
      expect(handCrop(far, side)!.size / handCrop(near, side)!.size).toBeCloseTo(0.5, 1);
    }
    expect(faceCrop(far)!.size / faceCrop(near)!.size).toBeCloseTo(0.5, 1);
    expect(handCrop(near, 'left')!.size).toBeCloseTo(bodyScale(near)! * HAND_CROP_RATIO, 6);
  });

  it('手の範囲は、手首のまわり(指の付け根の方向へ寄った所)に置かれ、手首と指の付け根が収まる', () => {
    const f = person(3);
    const r = handCrop(f, 'left')!;
    const px = (i: number) => ({ x: f.image[i].x * f.width, y: f.image[i].y * f.height });
    const half = r.size / 2;
    for (const i of [LM.leftWrist, LM.leftIndex, LM.leftPinky]) {
      expect(Math.abs(px(i).x - r.cx)).toBeLessThan(half);
      expect(Math.abs(px(i).y - r.cy)).toBeLessThan(half);
    }
    // 左手(画像では右側)の範囲は、画面の右半分にある
    expect(r.cx).toBeGreaterThan(f.width / 2);
    expect(handCrop(f, 'right')!.cx).toBeLessThan(f.width / 2);
  });

  it('顔の範囲は耳・鼻・口を含み、一辺は耳の間隔の約 2.2 倍。耳が水平なら傾かない', () => {
    const f = person(3);
    const r = faceCrop(f)!;
    const px = (i: number) => ({ x: f.image[i].x * f.width, y: f.image[i].y * f.height });
    const ears = Math.hypot(px(LM.leftEar).x - px(LM.rightEar).x, px(LM.leftEar).y - px(LM.rightEar).y);
    expect(r.size).toBeCloseTo(ears * FACE_CROP_RATIO, 4);
    expect(Math.abs(r.angle)).toBeLessThan(0.02);
    for (const i of [LM.leftEar, LM.rightEar, LM.nose]) expect(Math.hypot(px(i).x - r.cx, px(i).y - r.cy)).toBeLessThan(r.size / 2);
  });

  it('頭を傾けると、耳の線に合わせて範囲も傾く(傾けた分だけ。上限あり)', () => {
    const f = person(3);
    const tilt = 0.4;
    const c = { x: f.width / 2, y: f.height / 2 };
    // 耳を画面上で tilt だけ回す
    for (const i of [LM.leftEar, LM.rightEar]) {
      const p = { x: f.image[i].x * f.width - c.x, y: f.image[i].y * f.height - c.y };
      f.image[i] = { ...f.image[i], x: (c.x + p.x * Math.cos(tilt) - p.y * Math.sin(tilt)) / f.width, y: (c.y + p.x * Math.sin(tilt) + p.y * Math.cos(tilt)) / f.height };
    }
    expect(faceCrop(f)!.angle).toBeGreaterThan(0.1);
  });

  it('手首・肩・耳が見えていないときは null', () => {
    const f = person(3);
    f.image[LM.leftWrist] = { ...f.image[LM.leftWrist], visibility: 0.1 };
    expect(handCrop(f, 'left')).toBeNull();
    expect(handCrop(f, 'right')).not.toBeNull();
    f.image[LM.leftShoulder] = { ...f.image[LM.leftShoulder], visibility: 0.1 };
    expect(bodyScale(f)).toBeNull();
    expect(handCrop(f, 'right')).toBeNull();
    const g = person(3);
    g.image[LM.leftEar] = { ...g.image[LM.leftEar], visibility: 0.1 };
    expect(faceCrop(g)).toBeNull();
  });

  it('切り出した画像の座標を元の映像に戻せる(傾き込み)', () => {
    const r = { cx: 500, cy: 300, size: 200, angle: 0.5 };
    expect(cropToSource(r, 0.5, 0.5)).toEqual({ x: 500, y: 300 });
    // 傾きの向きの確認: 範囲の右端(u = 1)の中点は、元の映像で右下に傾く(angle > 0)
    const right = cropToSource(r, 1, 0.5);
    expect(right.x).toBeCloseTo(500 + 100 * Math.cos(0.5), 6);
    expect(right.y).toBeCloseTo(300 + 100 * Math.sin(0.5), 6);
  });
});

describe('手の左右は、体の推定の手首との距離で決める', () => {
  it('範囲の中に 2 つの手が映っていても、体の推定の手首に近いほうを選ぶ(ラベルは見ない)', () => {
    const r = { cx: 400, cy: 300, size: 200, angle: 0 };
    const poseWrist = { x: 380, y: 310 };
    // 切り出した画像の座標: 0 番は範囲の右上(別の手)、1 番は体の推定の手首のすぐ近く
    const wrists = [
      { x: 0.9, y: 0.2 },
      { x: 0.4, y: 0.55 },
    ];
    expect(matchWrist(r, poseWrist, wrists)).toBe(1);
    expect(matchWrist(r, poseWrist, [...wrists].reverse())).toBe(0); // 順番が入れ替わっても同じ手
  });

  it('近い手がなければ採用しない', () => {
    const r = { cx: 400, cy: 300, size: 200, angle: 0 };
    expect(matchWrist(r, { x: 400, y: 300 }, [{ x: 0.95, y: 0.95 }])).toBe(-1);
    expect(matchWrist(r, { x: 400, y: 300 }, [])).toBe(-1);
  });
});
