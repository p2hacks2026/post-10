import { describe, expect, it } from 'vitest';
import { AnimationClip, AnimationMixer, Euler, Object3D, Quaternion, QuaternionKeyframeTrack } from 'three';
import { SOLVED_BONES, type MotionFrame, type Quat, type VrmBoneName } from '../types';
import { bake, frameCount } from './resample';
import { RUN_UP_SECONDS, avcCodecs, bakeWithRunUp, clipFrameTimes, clipRange, clipRunUpTimes, dropLoopEnd, estimateBytes, evalClipAt, evenSize, flattenForGif, gifDelays, samePose, sequenceName, videoBitrate, vp9Codec } from './animation';

/** t 秒ごとに腰が x 方向へ 1 m/s で動くだけのモーション(コマの位置が確かめやすい) */
function line(seconds: number, hz = 60, t0 = 0): MotionFrame[] {
  const rotations = Object.fromEntries(SOLVED_BONES.map((b) => [b, [0, 0, 0, 1]])) as Record<VrmBoneName, Quat>;
  return Array.from({ length: Math.round(seconds * hz) + 1 }, (_, i) => {
    const t = t0 + i / hz;
    return { t, rotations, hipsPosition: [t, 0.9, 2 * t], confidence: 1 };
  });
}

describe('frameCount(範囲 → コマ数)', () => {
  it('端のコマを含めて数える(0〜1 秒を 30 fps → 31 コマ)', () => {
    expect(frameCount(0, 1, 30)).toBe(31);
    expect(frameCount(2, 5, 24)).toBe(73);
  });

  it('範囲が 1 コマより短ければ 1 コマ、終わりが始まりより前なら 0', () => {
    expect(frameCount(1, 1.01, 30)).toBe(1);
    expect(frameCount(1, 1, 30)).toBe(1);
    expect(frameCount(2, 1, 30)).toBe(0);
  });

  it('浮動小数点の誤差で最後のコマを落とさない(0.1 秒刻みの 0.3 秒)', () => {
    expect(frameCount(0, 0.3, 10)).toBe(4);
  });

  it('bake が作るコマ数と同じ', () => {
    const frames = line(3);
    for (const [start, end, fps] of [[0, 3, 30], [0.5, 2.2, 24], [1, 1.02, 60]] as const) {
      expect(bake(frames, { fps, rootMode: 'move', start, end }).length).toBe(frameCount(start, end, fps));
    }
  });
});

describe('bakeWithRunUp(揺れ物の助走)', () => {
  const fps = 30;
  const want = Math.ceil(RUN_UP_SECONDS * fps);

  it('範囲の前に十分なデータがあれば、0.5 秒ぶんのコマが助走になる', () => {
    const r = bakeWithRunUp(line(5), { fps, rootMode: 'move', start: 2, end: 3 });
    expect(r.runUp.length).toBe(want);
    expect(r.frames.length).toBe(frameCount(2, 3, fps));
  });

  it('範囲のコマは、助走なしで焼いたものと同じ(移動の原点は範囲の最初のコマ)', () => {
    const frames = line(5);
    const plain = bake(frames, { fps, rootMode: 'move', start: 2, end: 3 });
    const r = bakeWithRunUp(frames, { fps, rootMode: 'move', start: 2, end: 3 });
    expect(r.frames.length).toBe(plain.length);
    r.frames.forEach((f, i) => {
      expect(f.hipsPosition[0]).toBeCloseTo(plain[i].hipsPosition[0], 9);
      expect(f.hipsPosition[2]).toBeCloseTo(plain[i].hipsPosition[2], 9);
    });
    expect(r.frames[0].hipsPosition[0]).toBeCloseTo(0, 9);
  });

  it('助走は範囲の直前の動き(原点は同じなので、負の位置になる)', () => {
    const r = bakeWithRunUp(line(5), { fps, rootMode: 'move', start: 2, end: 3 });
    expect(r.runUp[0].hipsPosition[0]).toBeCloseTo(-want / fps, 6); // 1 m/s で 0.5 秒前
    expect(r.runUp.at(-1)!.hipsPosition[0]).toBeCloseTo(-1 / fps, 6);
  });

  it('範囲の前にデータがなければ、足りない分は最初のコマの姿勢のまま', () => {
    const frames = line(5);
    const r = bakeWithRunUp(frames, { fps, rootMode: 'move', start: 0, end: 1 });
    expect(r.runUp.length).toBe(want);
    expect(r.runUp.every((f) => f.hipsPosition[0] === r.frames[0].hipsPosition[0])).toBe(true);
  });

  it('前に少しだけデータがあれば、ある分は本物・残りは繰り返し', () => {
    const frames = line(5);
    const r = bakeWithRunUp(frames, { fps, rootMode: 'move', start: 0.2, end: 1 }); // 0.2 秒 = 6 コマぶん
    expect(r.runUp.length).toBe(want);
    const real = r.runUp.slice(-6);
    expect(real[0].hipsPosition[0]).toBeCloseTo(-0.2, 6);
    expect(r.runUp[0].hipsPosition[0]).toBeCloseTo(real[0].hipsPosition[0], 9); // 先頭側は本物の最初のコマの繰り返し
  });

  it('In Place では前後左右を消すので、助走も範囲も x・z は 0', () => {
    const r = bakeWithRunUp(line(5), { fps, rootMode: 'inplace', start: 2, end: 3 });
    for (const f of [...r.runUp, ...r.frames]) expect([f.hipsPosition[0], f.hipsPosition[2]]).toEqual([0, 0]);
  });

  it('範囲が録画の外なら空', () => {
    expect(bakeWithRunUp(line(2), { fps, rootMode: 'move', start: 5, end: 6 }).frames).toEqual([]);
    expect(bakeWithRunUp([], { fps, rootMode: 'move' }).frames).toEqual([]);
  });
});

describe('gifDelays(コマの表示時間 1/100 秒)', () => {
  it('30 fps × 3 秒(90 コマ)で、合計がちょうど 300(3 秒)になる', () => {
    const d = gifDelays(90, 30);
    expect(d.reduce((a, b) => a + b, 0)).toBe(300);
    expect(new Set(d)).toEqual(new Set([3, 4])); // 3.33 を 3 と 4 に振り分ける
  });

  it('割り切れる fps は一定(20 fps は 5、10 fps は 10)', () => {
    expect(new Set(gifDelays(20, 20))).toEqual(new Set([5]));
    expect(new Set(gifDelays(10, 10))).toEqual(new Set([10]));
  });

  it('どの長さで切っても、累計の誤差は 1/100 秒以内', () => {
    const d = gifDelays(100, 24);
    let sum = 0;
    d.forEach((v, i) => {
      sum += v;
      expect(Math.abs(sum - ((i + 1) * 100) / 24)).toBeLessThanOrEqual(0.5 + 1e-9);
    });
  });

  it('15・24 fps の合計も合う', () => {
    expect(gifDelays(45, 15).reduce((a, b) => a + b, 0)).toBe(300);
    expect(gifDelays(72, 24).reduce((a, b) => a + b, 0)).toBe(300);
  });
});

describe('flattenForGif(半透明 → GIF の 1 ビット透明)', () => {
  const run = (px: number[], bg: [number, number, number], transparent: boolean, threshold?: number) => {
    const d = new Uint8ClampedArray(px);
    flattenForGif(d, bg, transparent, threshold);
    return [...d];
  };

  it('不透明な画素はそのまま', () => {
    expect(run([10, 20, 30, 255], [255, 255, 255], true)).toEqual([10, 20, 30, 255]);
  });

  it('しきい値より薄い画素は完全に透明(色も 0 にして、パレットを無駄にしない)', () => {
    expect(run([200, 100, 50, 127], [255, 255, 255], true)).toEqual([0, 0, 0, 0]);
    expect(run([200, 100, 50, 0], [255, 255, 255], true)).toEqual([0, 0, 0, 0]);
  });

  it('しきい値以上の半透明は、背景色と混ぜて不透明にする', () => {
    // alpha 128/255 で、黒(0)を白背景(255)と混ぜる → 約半分の灰色
    const [r, g, b, a] = run([0, 0, 0, 128], [255, 255, 255], true);
    expect(a).toBe(255);
    expect([r, g, b]).toEqual([127, 127, 127]);
  });

  it('背景色が違えば混ぜた結果も違う(縁を貼り付け先の色になじませる)', () => {
    const onBlack = run([255, 255, 255, 200], [0, 0, 0], true);
    const onWhite = run([255, 255, 255, 200], [255, 255, 255], true);
    expect(onBlack[0]).toBeLessThan(onWhite[0]);
    expect(onBlack[3]).toBe(255);
  });

  it('しきい値は変えられる(しきい値 10 なら alpha 20 でも残る)', () => {
    expect(run([0, 0, 0, 20], [255, 255, 255], true, 10)[3]).toBe(255);
  });

  it('透明にしない設定(背景色で塗る)なら、薄い画素も背景と混ぜて不透明', () => {
    const [r, , , a] = run([0, 0, 0, 10], [255, 255, 255], false);
    expect(a).toBe(255);
    expect(r).toBeGreaterThan(240);
  });
});

describe('動画のサイズ・符号化の設定', () => {
  it('evenSize: 奇数は 1 小さくして偶数にする', () => {
    expect(evenSize({ w: 1081, h: 1919 })).toEqual({ w: 1080, h: 1918 });
    expect(evenSize({ w: 1920, h: 1080 })).toEqual({ w: 1920, h: 1080 });
    expect(evenSize({ w: 1, h: 1 })).toEqual({ w: 2, h: 2 });
  });

  it('ビットレート: 高画質 > 標準 > 軽量、解像度・fps が上がるほど増える', () => {
    const s = { w: 1920, h: 1080 };
    const [hi, mid, lo] = (['high', 'mid', 'low'] as const).map((q) => videoBitrate(s, 30, q));
    expect(hi).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(lo);
    expect(videoBitrate(s, 60, 'mid')).toBeGreaterThan(videoBitrate(s, 30, 'mid'));
    expect(videoBitrate({ w: 3840, h: 2160 }, 30, 'mid')).toBeGreaterThan(videoBitrate(s, 30, 'mid'));
  });

  it('ビットレート: 標準の 1080p30 は 5〜10 Mbps に収まる', () => {
    const b = videoBitrate({ w: 1920, h: 1080 }, 30, 'mid');
    expect(b).toBeGreaterThan(5e6);
    expect(b).toBeLessThan(10e6);
  });

  it('ビットレート: 極端に小さい・大きいサイズでも範囲に収める', () => {
    expect(videoBitrate({ w: 2, h: 2 }, 1, 'low')).toBe(500e3);
    expect(videoBitrate({ w: 16384, h: 16384 }, 120, 'high')).toBe(100e6);
  });

  it('H.264 のレベル: 解像度・fps に合わせて上がる', () => {
    expect(avcCodecs({ w: 1280, h: 720 }, 30)[0]).toBe('avc1.64001f'); // 3.1
    expect(avcCodecs({ w: 1920, h: 1080 }, 30)[0]).toBe('avc1.640028'); // 4.0
    expect(avcCodecs({ w: 1920, h: 1080 }, 60)[0]).toBe('avc1.64002a'); // 4.2
    expect(avcCodecs({ w: 3840, h: 2160 }, 30)[0]).toBe('avc1.640033'); // 5.1
    expect(avcCodecs({ w: 3840, h: 2160 }, 60)[0]).toBe('avc1.640034'); // 5.2
  });

  it('H.264: High → Main → Baseline の順に候補を返す', () => {
    expect(avcCodecs({ w: 1920, h: 1080 }, 30).map((c) => c.slice(0, 9))).toEqual(['avc1.6400', 'avc1.4d00', 'avc1.4200']);
  });

  it('VP9 のレベル: 解像度・fps に合わせて上がる', () => {
    expect(vp9Codec({ w: 640, h: 360 }, 30)).toBe('vp09.00.30.08');
    expect(vp9Codec({ w: 1920, h: 1080 }, 30)).toBe('vp09.00.40.08');
    expect(vp9Codec({ w: 3840, h: 2160 }, 30)).toBe('vp09.00.50.08');
  });

  it('連番 PNG のファイル名: 0001.png から、桁はコマ数に合わせて増える', () => {
    expect(sequenceName(0, 90)).toBe('0001.png');
    expect(sequenceName(89, 90)).toBe('0090.png');
    expect(sequenceName(0, 12345)).toBe('00001.png');
  });

  it('出力サイズの目安: 動画はビットレート × 長さ、長い・大きいほど増える', () => {
    const s = { w: 1920, h: 1080 };
    const a = estimateBytes('mp4', s, 300, 30, 'mid');
    expect(a).toBeCloseTo((videoBitrate(s, 30, 'mid') * 10) / 8, -3);
    expect(estimateBytes('gif', s, 600, 30, 'mid')).toBeGreaterThan(estimateBytes('gif', s, 300, 30, 'mid'));
    expect(estimateBytes('zip', { w: 3840, h: 2160 }, 300, 30, 'mid')).toBeGreaterThan(estimateBytes('zip', s, 300, 30, 'mid'));
  });
});

describe('clipRange / clipFrameTimes(読み込んだクリップの書き出し)', () => {
  it('範囲はクリップの長さに切り詰める', () => {
    expect(clipRange(2, -1, 5)).toEqual({ start: 0, end: 2 });
    expect(clipRange(2, 0.5, 1.5)).toEqual({ start: 0.5, end: 1.5 });
  });

  it('数でない・終わりが始まりより前・長さが 0 なら null', () => {
    expect(clipRange(2, NaN, 1)).toBeNull();
    expect(clipRange(2, 1.5, 0.5)).toBeNull();
    expect(clipRange(0, 0, 0)).toBeNull();
    expect(clipRange(2, 5, 6)).toEqual({ start: 2, end: 2 }); // クリップの外は端に寄る
  });

  it('1/fps の整数倍の長さ: 端まで 1/fps ごと(2 秒 × 30 fps → 61 コマ)', () => {
    const t = clipFrameTimes(0, 2, 30);
    expect(t.length).toBe(61);
    expect(t[0]).toBe(0);
    expect(t[1]).toBeCloseTo(1 / 30, 9);
    expect(t.at(-1)).toBe(2);
  });

  it('整数倍でない長さ: 1/fps ごとに並べ、最後に「終わりちょうど」のコマを 1 つ足す(1.01 秒 × 30 fps → 32 コマ)', () => {
    const t = clipFrameTimes(0, 1.01, 30);
    expect(t.length).toBe(32);
    expect(t[30]).toBeCloseTo(1.0, 9);
    expect(t[31]).toBe(1.01);
    t.slice(0, 31).forEach((v, k) => expect(v).toBeCloseTo(k / 30, 9)); // 足した 1 コマ以外は等間隔
  });

  it('途中から始まる範囲(0.5〜1.2 秒 × 24 fps)でも、先頭は始まり・最後は終わりちょうど', () => {
    const t = clipFrameTimes(0.5, 1.2, 24);
    expect(t[0]).toBe(0.5);
    expect(t.at(-1)).toBe(1.2);
    expect(t.length).toBe(Math.floor(0.7 * 24 + 1e-6) + 1 + 1); // 16.8 → 17 コマ + 終わり
  });

  it('浮動小数点の誤差があっても、整数倍なら余計なコマを足さない(0.3 秒 × 10 fps)', () => {
    expect(clipFrameTimes(0, 0.3, 10).length).toBe(4);
  });

  it('範囲が 1 コマより短ければ、始まりと終わりの 2 コマ。始まり = 終わりなら 1 コマ', () => {
    expect(clipFrameTimes(1, 1.01, 30)).toEqual([1, 1.01]);
    expect(clipFrameTimes(1, 1, 30)).toEqual([1]);
    expect(clipFrameTimes(2, 1, 30)).toEqual([]);
  });

  it('助走の時刻: 範囲の前にデータがあればその時間(0.5 秒ぶん)、なければ 0 のまま', () => {
    const fps = 30;
    const a = clipRunUpTimes(2, fps);
    expect(a.length).toBe(15);
    expect(a[0]).toBeCloseTo(2 - 0.5, 9);
    expect(a.at(-1)).toBeCloseTo(2 - 1 / fps, 9);
    expect(clipRunUpTimes(0, fps).every((v) => v === 0)).toBe(true);
    const part = clipRunUpTimes(0.2, fps); // 0.2 秒ぶんだけデータがある
    expect(part[0]).toBe(0);
    expect(part.at(-1)).toBeCloseTo(0.2 - 1 / fps, 9);
    expect(part.filter((v) => v > 1e-9).length).toBe(5); // 0.2 秒 = 6 コマ前が 0、そのあとの 5 コマが本物のデータ
  });
});

describe('evalClipAt(時刻を指定した姿勢)', () => {
  /** 1 本の骨('bone')が、0 秒で 0°、1 秒で 90°(Z 軸)になるクリップ(ループ再生) */
  function setup() {
    const bone = new Object3D();
    bone.name = 'bone';
    const q0 = new Quaternion();
    const q1 = new Quaternion().setFromEuler(new Euler(0, 0, Math.PI / 2));
    const clip = new AnimationClip('c', 1, [new QuaternionKeyframeTrack('bone.quaternion', [0, 1], [...q0.toArray(), ...q1.toArray()])]);
    const mixer = new AnimationMixer(bone);
    const action = mixer.clipAction(clip).play();
    const deg = () => (2 * Math.acos(Math.min(1, Math.abs(bone.quaternion.w))) * 180) / Math.PI;
    return { mixer, action, deg };
  }

  it('指定した時刻の姿勢になる(0.5 秒で 45°)。ミキサーはリアルタイムで進めない', () => {
    const { mixer, action, deg } = setup();
    evalClipAt(action, mixer, 0.5, 1);
    expect(deg()).toBeCloseTo(45, 3);
    evalClipAt(action, mixer, 0.25, 1); // 戻っても、時刻どおり
    expect(deg()).toBeCloseTo(22.5, 3);
    expect(mixer.time).toBe(0);
  });

  it('最後のコマ(時刻 = クリップの長さ)は、最後の姿勢(約 90°)で、0 秒の姿勢(0°)に戻らない', () => {
    const { mixer, action, deg } = setup();
    evalClipAt(action, mixer, 0, 1);
    expect(deg()).toBeCloseTo(0, 3);
    evalClipAt(action, mixer, 1, 1);
    expect(deg()).toBeGreaterThan(89.9);
    expect(deg()).toBeLessThan(90.01);
  });

  it('一時停止中(timeScale 0)でも、指定した時刻の姿勢になる', () => {
    const { mixer, action, deg } = setup();
    mixer.timeScale = 0;
    evalClipAt(action, mixer, 0.75, 1);
    expect(deg()).toBeCloseTo(67.5, 3);
  });

  it('コマの時刻の列で全部を取ると、角度が時刻に比例し、最後は 90° になる', () => {
    const { mixer, action, deg } = setup();
    const times = clipFrameTimes(0, 1, 24);
    const angles = times.map((t) => (evalClipAt(action, mixer, t, 1), deg()));
    angles.forEach((a, k) => expect(a).toBeCloseTo(times[k] * 90, 1));
    expect(angles.at(-1)!).toBeGreaterThan(89.9);
  });
});

describe('samePose / dropLoopEnd(ループするクリップの最後のコマ)', () => {
  const rest = (): MotionFrame => ({ t: 0, rotations: Object.fromEntries(SOLVED_BONES.map((b) => [b, [0, 0, 0, 1]])) as Record<VrmBoneName, Quat>, hipsPosition: [0, 0.9, 0], confidence: 1 });
  const rotated = (deg: number): MotionFrame => {
    const f = rest();
    const h = (deg * Math.PI) / 360;
    f.rotations.leftUpperArm = [0, 0, Math.sin(h), Math.cos(h)];
    return f;
  };

  it('同じ姿勢・回転が 1° 未満の差・q と -q は同じ姿勢', () => {
    expect(samePose(rest(), rest())).toBe(true);
    expect(samePose(rest(), rotated(0.9))).toBe(true);
    const neg = rest();
    neg.rotations.hips = [0, 0, 0, -1];
    expect(samePose(rest(), neg)).toBe(true);
  });

  it('1° 以上違う骨が 1 本でもあれば違う姿勢', () => {
    expect(samePose(rest(), rotated(1.1))).toBe(false);
    expect(samePose(rest(), rotated(45))).toBe(false);
  });

  it('腰の位置が 1 cm 以上違えば違う姿勢(1 cm 未満なら同じ)', () => {
    const a = rest();
    const near = { ...rest(), hipsPosition: [0.005, 0.9, 0.005] as [number, number, number] };
    const far = { ...rest(), hipsPosition: [0, 0.92, 0] as [number, number, number] };
    expect(samePose(a, near)).toBe(true);
    expect(samePose(a, far)).toBe(false);
  });

  it('最初と最後が同じなら最後のコマを省き、違えば省かない', () => {
    const times = clipFrameTimes(0, 1, 10); // 11 コマ
    const same = dropLoopEnd(times, rest(), rotated(0.5));
    expect(same.dropped).toBe(true);
    expect(same.times).toEqual(times.slice(0, -1));
    const diff = dropLoopEnd(times, rest(), rotated(30));
    expect(diff.dropped).toBe(false);
    expect(diff.times).toBe(times);
  });

  it('省くと 2 コマ未満になるときは省かない', () => {
    expect(dropLoopEnd([0, 1], rest(), rest()).dropped).toBe(false);
  });
});
