import { describe, expect, it } from 'vitest';
import { checkSnapshotSize, opaqueBounds, snapshotLayout } from './snapshot';

/** w×h の RGBA。alphaAt に入れた画素だけ不透明にする */
function image(w: number, h: number, opaque: [number, number][]) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (const [x, y] of opaque) d[(y * w + x) * 4 + 3] = 255;
  return d;
}

describe('snapshotLayout(カメラの縦横比と枠)', () => {
  const preview = { w: 800, h: 450 }; // 16:9

  it('プレビューと同じ縦横比なら、枠はプレビューいっぱい', () => {
    const { aspect, frame } = snapshotLayout({ w: 1920, h: 1080 }, preview);
    expect(aspect).toBeCloseTo(16 / 9, 10);
    expect(frame.left).toBeCloseTo(0, 10);
    expect(frame.width).toBeCloseTo(1, 10);
    expect(frame.height).toBe(1);
  });

  it('正方形は左右が狭くなり、中央に寄る(縦は同じ)', () => {
    const { aspect, frame } = snapshotLayout({ w: 1080, h: 1080 }, preview);
    expect(aspect).toBe(1);
    expect(frame.width).toBeCloseTo(9 / 16, 10);
    expect(frame.left).toBeCloseTo((1 - 9 / 16) / 2, 10);
    expect(frame.top).toBe(0);
  });

  it('縦長 9:16 はさらに狭い', () => {
    const { frame } = snapshotLayout({ w: 1080, h: 1920 }, preview);
    expect(frame.width).toBeCloseTo(81 / 256, 10);
  });

  it('横長(21:9)は左右にはみ出す(プレビューより広く写る)', () => {
    const { frame } = snapshotLayout({ w: 2100, h: 900 }, preview);
    expect(frame.width).toBeGreaterThan(1);
    expect(frame.left).toBeLessThan(0);
    expect(frame.left + frame.width).toBeCloseTo(1 - frame.left, 10); // 左右対称
  });

  it('プレビューの大きさ(絶対値)ではなく縦横比だけで決まる', () => {
    const a = snapshotLayout({ w: 1080, h: 1080 }, { w: 800, h: 450 });
    const b = snapshotLayout({ w: 1080, h: 1080 }, { w: 1600, h: 900 });
    expect(a.frame.width).toBeCloseTo(b.frame.width, 10);
  });
});

describe('checkSnapshotSize(GPU の上限)', () => {
  const max = { w: 4096, h: 4096 };
  it('上限以内は通る', () => expect(checkSnapshotSize({ w: 3840, h: 2160 }, max)).toBeNull());
  it('上限ちょうどは通る', () => expect(checkSnapshotSize({ w: 4096, h: 4096 }, max)).toBeNull());
  it('上限を超えると理由が返る(上限の値を含む)', () => {
    expect(checkSnapshotSize({ w: 4097, h: 100 }, max)).toContain('4096×4096');
    expect(checkSnapshotSize({ w: 100, h: 8192 }, max)).not.toBeNull();
  });
  it('0・負・小数・NaN は使えない', () => {
    for (const [w, h] of [[0, 10], [10, -1], [10.5, 10], [NaN, 10]]) expect(checkSnapshotSize({ w, h }, max)).not.toBeNull();
  });
});

describe('opaqueBounds(余白を詰める範囲)', () => {
  it('全部透明なら null', () => expect(opaqueBounds(image(4, 4, []), 4, 4, 2)).toBeNull());

  it('1 点だけなら、その点 + 余白', () => {
    expect(opaqueBounds(image(10, 10, [[5, 4]]), 10, 10, 2)).toEqual({ x: 3, y: 2, w: 5, h: 5 });
  });

  it('余白 0 なら、不透明な点をちょうど囲む', () => {
    expect(opaqueBounds(image(10, 10, [[2, 3], [6, 7]]), 10, 10, 0)).toEqual({ x: 2, y: 3, w: 5, h: 5 });
  });

  it('全面不透明なら画像全体(余白があっても外にはみ出さない)', () => {
    const all: [number, number][] = [];
    for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) all.push([x, y]);
    expect(opaqueBounds(image(4, 3, all), 4, 3, 10)).toEqual({ x: 0, y: 0, w: 4, h: 3 });
  });

  it('端に接していると、その側は余白を足さずに画像の端で止まる', () => {
    // 左上の角の点: 余白 3 でも左・上は 0 から。右・下は +3
    expect(opaqueBounds(image(10, 10, [[0, 0]]), 10, 10, 3)).toEqual({ x: 0, y: 0, w: 4, h: 4 });
    // 右下の角
    expect(opaqueBounds(image(10, 10, [[9, 9]]), 10, 10, 3)).toEqual({ x: 6, y: 6, w: 4, h: 4 });
  });

  it('半透明(alpha 1)も不透明として数える', () => {
    const d = new Uint8ClampedArray(4 * 4 * 4);
    d[(1 * 4 + 2) * 4 + 3] = 1;
    expect(opaqueBounds(d, 4, 4, 0)).toEqual({ x: 2, y: 1, w: 1, h: 1 });
  });

  it('負・小数の余白は 0 以上の整数に丸める', () => {
    expect(opaqueBounds(image(10, 10, [[5, 5]]), 10, 10, -3)).toEqual({ x: 5, y: 5, w: 1, h: 1 });
    expect(opaqueBounds(image(10, 10, [[5, 5]]), 10, 10, 1.9)).toEqual({ x: 4, y: 4, w: 3, h: 3 });
  });
});
