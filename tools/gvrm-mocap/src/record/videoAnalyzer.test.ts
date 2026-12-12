import { describe, expect, it } from 'vitest';
import { chooseFps, fpsFromMediaTimes, frameGrid } from './videoAnalyzer';

/** fps で n コマ分の時刻。jitterMs はミリ秒丸め(webm)、drop は落としたコマの番号 */
const times = (fps: number, n: number, opt: { roundMs?: boolean; drop?: number[] } = {}) =>
  Array.from({ length: n }, (_, i) => i / fps)
    .filter((_, i) => !opt.drop?.includes(i))
    .map((t) => (opt.roundMs ? Math.round(t * 1000) / 1000 : t));

describe('fpsFromMediaTimes(fps の判定)', () => {
  it('29.97 / 23.976 / 59.94 を丸めずに求める', () => {
    for (const fps of [23.976, 29.97, 59.94]) expect(fpsFromMediaTimes(times(fps, 30))).toBeCloseTo(fps, 3);
  });
  it('ミリ秒に丸められた時刻でも 0.5% 以内', () => {
    for (const fps of [24, 30, 60]) {
      const got = fpsFromMediaTimes(times(fps, 30, { roundMs: true }))!;
      expect(Math.abs(got - fps) / fps).toBeLessThan(0.005);
    }
  });
  it('再生中にコマを落としても、元の fps のまま', () => {
    expect(fpsFromMediaTimes(times(30, 30, { drop: [7, 8, 20] }))).toBeCloseTo(30, 3);
  });
  it('サンプルが足りない・同じ時刻ばかりなら null', () => {
    expect(fpsFromMediaTimes([0, 0.033, 0.066])).toBeNull();
    expect(fpsFromMediaTimes(Array(20).fill(1))).toBeNull();
  });
});

describe('chooseFps(解析 fps の決め方)', () => {
  it('自動は元の動画と同じ。判定できなければ 30', () => {
    expect(chooseFps('auto', 29.97)).toEqual({ fps: 29.97, sourceFps: 29.97, reason: 'auto' });
    expect(chooseFps('auto', null)).toMatchObject({ fps: 30, reason: 'fallback' });
  });
  it('元の動画より高い指定は元の fps に下げる', () => {
    expect(chooseFps(60, 30)).toMatchObject({ fps: 30, reason: 'capped' });
    expect(chooseFps(120, 29.97)).toMatchObject({ fps: 29.97, reason: 'capped' });
  });
  it('低い指定・ほぼ同じ指定はそのまま。判定できないときも指定どおり', () => {
    expect(chooseFps(12, 30)).toMatchObject({ fps: 12, reason: 'manual' });
    expect(chooseFps(30, 29.97)).toMatchObject({ fps: 30, reason: 'manual' });
    expect(chooseFps(60, null)).toMatchObject({ fps: 60, reason: 'manual' });
  });
});

describe('frameGrid(コマの時刻)', () => {
  it('1 コマ目は t=0、以降は i/fps(小数の fps でも)', () => {
    const { total, timeOf } = frameGrid(10.02, 29.97);
    expect(total).toBe(300);
    expect(timeOf(0)).toBe(0);
    expect(timeOf(1)).toBeCloseTo(1 / 29.97, 12);
    expect(timeOf(299)).toBeCloseTo(299 / 29.97, 12);
    expect(timeOf(299)).toBeLessThan(10.02); // 最後のコマも動画の長さの中
  });
  it('整数の fps は従来どおり(10 秒 × 30 fps = 300 コマ)', () => {
    expect(frameGrid(10, 30).total).toBe(300);
    expect(frameGrid(0.01, 30).total).toBe(1);
  });
});
