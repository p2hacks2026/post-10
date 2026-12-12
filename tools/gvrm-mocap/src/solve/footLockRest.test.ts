import { describe, expect, it } from 'vitest';
import { footLock } from './footLock';
import { plantedWalk } from '../test/synthetic';

// 休め姿勢の骨の向きを使う IK に変える前の出力(基準骨格では、休め姿勢は真下)と、ビット単位で同じこと
describe('footLock: 基準骨格の結果が変わらない', () => {
  const sum = (frames: ReturnType<typeof footLock>) =>
    frames.flatMap((f) => [...f.hipsPosition, ...Object.values(f.rotations).flat()]).reduce((s, v, i) => s + v * ((i % 7) + 1), 0);

  it('足が 4 cm 滑る歩行: 通常', () => {
    expect(sum(footLock(plantedWalk(4, 0.04), { hipHeight: 0.9, calibrated: true }))).toBe(9354.3301864738205);
  });
  it('足が滑らない歩行: In Place', () => {
    expect(sum(footLock(plantedWalk(4, 0), { hipHeight: 0.9, calibrated: true, inPlace: true }))).toBe(9355.4556478061804);
  });
});
