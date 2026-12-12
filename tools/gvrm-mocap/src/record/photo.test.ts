import { describe, expect, it } from 'vitest';
import { isHeic, PHOTO_REJECT, PHOTO_WARN, torsoConfidence } from './photo';
import { LM } from '../pose/landmarks';
import type { RawFrame } from '../types';

/** 肩・腰だけ visibility を変えた 1 コマ(ほかの点は 1) */
function frameWith(torso: [number, number, number, number]): RawFrame {
  const image = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
  [LM.leftShoulder, LM.rightShoulder, LM.leftHip, LM.rightHip].forEach((i, k) => (image[i].visibility = torso[k]));
  return { t: 0, image, world: image, width: 100, height: 100 };
}

describe('torsoConfidence', () => {
  it('肩・腰 4 点の visibility の平均(ほかの点は見ない)', () => {
    expect(torsoConfidence(frameWith([1, 1, 0.2, 0.2]))).toBeCloseTo(0.6, 9);
    expect(torsoConfidence(frameWith([0.1, 0.2, 0.3, 0.4]))).toBeCloseTo(0.25, 9);
  });

  it('断る線は 0.3、知らせる線は 0.5', () => {
    expect([PHOTO_REJECT, PHOTO_WARN]).toEqual([0.3, 0.5]);
  });
});

describe('isHeic', () => {
  it('MIME か拡張子で HEIC / HEIF を見分ける', () => {
    expect(isHeic({ name: 'a.HEIC', type: '' })).toBe(true);
    expect(isHeic({ name: 'a.bin', type: 'image/heif' })).toBe(true);
    expect(isHeic({ name: 'a.jpg', type: 'image/jpeg' })).toBe(false);
    expect(isHeic({ name: 'heic.png', type: 'image/png' })).toBe(false);
  });
});
