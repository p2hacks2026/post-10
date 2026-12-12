import { describe, expect, it } from 'vitest';
import { spans } from './layers';

const t = (n: number, dt = 0.1) => Array.from({ length: n }, (_, i) => +(i * dt).toFixed(3));

describe('spans', () => {
  it('データのあるコマが続く間を 1 つの区間にする', () => {
    const times = t(10);
    expect(spans(times, (i) => i >= 2 && i <= 5)).toEqual([[0.2, 0.5]]);
  });

  it('データのないコマで区切る', () => {
    const times = t(10);
    expect(spans(times, (i) => i !== 4)).toEqual([[0, 0.3], [0.5, 0.9]]);
  });

  it('コマの間隔が大きく空いたところで区切る(人物が映らず抜けたコマ)', () => {
    const times = [0, 0.1, 0.2, 1.0, 1.1];
    expect(spans(times, () => true)).toEqual([[0, 0.2], [1.0, 1.1]]);
  });

  it('データがなければ区間はない', () => {
    expect(spans([], () => true)).toEqual([]);
    expect(spans(t(5), () => false)).toEqual([]);
  });

  it('1 コマだけでも区間にする', () => {
    expect(spans([0.5], () => true)).toEqual([[0.5, 0.5]]);
  });
});
