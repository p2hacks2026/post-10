import { describe, expect, it } from 'vitest';
import { PlaybackClock } from './playbackClock';

/** now を手で進められる時計 */
function setup() {
  let t = 100;
  const clock = new PlaybackClock(() => t);
  return { clock, advance: (s: number) => (t += s) };
}

describe('PlaybackClock', () => {
  it('一時停止中は進まず、再開すると止めた位置から続く', () => {
    const { clock, advance } = setup();
    clock.start(10);
    advance(1);
    clock.pause();
    advance(5);
    expect(clock.time).toBeCloseTo(1, 9);
    expect(clock.paused).toBe(true);
    clock.resume();
    advance(0.5);
    expect(clock.time).toBeCloseTo(1.5, 9);
    expect(clock.paused).toBe(false);
  });

  it('ループ再生では長さを超えたら 0 に戻る', () => {
    const { clock, advance } = setup();
    clock.start(2);
    advance(2.5);
    expect(clock.time).toBeCloseTo(0.5, 9);
  });

  it('ループしないときは最後で止まる', () => {
    const { clock, advance } = setup();
    clock.start(2, false);
    advance(5);
    expect(clock.time).toBe(2);
  });

  it('一時停止中に seek すると、その位置で止まり、再開するとそこから進む', () => {
    const { clock, advance } = setup();
    clock.start(10);
    advance(3);
    clock.pause();
    clock.seek(1.2);
    expect(clock.time).toBeCloseTo(1.2, 9);
    advance(4);
    expect(clock.time).toBeCloseTo(1.2, 9);
    clock.resume();
    advance(0.3);
    expect(clock.time).toBeCloseTo(1.5, 9);
  });

  it('再生中の seek は、そこから続ける。範囲外は 0〜長さに収める', () => {
    const { clock, advance } = setup();
    clock.start(10);
    clock.seek(4);
    advance(1);
    expect(clock.time).toBeCloseTo(5, 9);
    clock.pause();
    clock.seek(-3);
    expect(clock.time).toBe(0);
    clock.seek(99);
    expect(clock.time).toBe(0); // ループ再生では、長さちょうどは 0 と同じ位置
    clock.start(10, false);
    clock.seek(99);
    expect(clock.time).toBe(10);
  });

  it('toggle を 2 回で元の状態に戻る', () => {
    const { clock, advance } = setup();
    clock.start(10);
    advance(1);
    clock.toggle();
    expect(clock.paused).toBe(true);
    clock.toggle();
    expect(clock.paused).toBe(false);
    advance(1);
    expect(clock.time).toBeCloseTo(2, 9);
  });

  it('start し直すと一時停止は解除され、0 から始まる', () => {
    const { clock, advance } = setup();
    clock.start(10);
    advance(2);
    clock.pause();
    clock.start(10);
    expect(clock.paused).toBe(false);
    expect(clock.time).toBe(0);
  });
});
