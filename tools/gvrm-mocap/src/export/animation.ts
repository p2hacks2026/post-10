// アニメーション(動画・GIF・連番 PNG)の書き出しの、ブラウザに依存しない計算。
// 描画は AvatarView の captureFrames、符号化は encoders.ts にあり、ここは数値の決め方だけを持つ(テストできるように分けている)。
import type { AnimationAction, AnimationMixer } from 'three';
import { SOLVED_BONES, type MotionFrame } from '../types';
import { SNAPSHOT_PRESETS, type Size } from '../avatar/snapshot';
import { bake, frameCount, type BakeOptions } from './resample';

export { frameCount };

export type AnimKind = 'png' | 'mp4' | 'webm' | 'gif' | 'zip';
export type Quality = 'high' | 'mid' | 'low';

export const KIND_LABEL: Record<AnimKind, string> = {
  png: '画像(PNG・今のコマ)',
  mp4: '動画 MP4(H.264)',
  webm: '動画 WebM(VP9)',
  gif: 'GIF',
  zip: '連番 PNG(zip・透過できます)',
};

/** 括弧の説明を除いた名前(ボタン・メッセージ用。例: 動画 MP4) */
export const kindName = (kind: AnimKind) => KIND_LABEL[kind].replace(/\(.*$/, '');

export const KIND_EXT: Record<AnimKind, string> = { png: 'png', mp4: 'mp4', webm: 'webm', gif: 'gif', zip: 'zip' };

/** 形式ごとに選べる fps(先頭が既定)。GIF は遅延が 1/100 秒単位で、速すぎると再生側が遅くするので 30 まで */
export const KIND_FPS: Record<AnimKind, number[]> = { png: [], mp4: [30, 24, 60], webm: [30, 24, 60], gif: [15, 24, 30], zip: [30, 24, 60] };

/** 形式ごとの既定のサイズ(GIF は大きいと重いので小さめ) */
export const KIND_DEFAULT_SIZE: Record<AnimKind, string> = { png: 'sq1080', mp4: 'land1080', webm: 'land1080', gif: 'sq480', zip: 'sq1080' };

export const QUALITY_LABEL: Record<Quality, string> = { high: '高画質', mid: '標準', low: '軽量' };

/** 画像・動画のサイズの選択肢(画像の選択肢に、GIF 向けの小さいサイズを足したもの) */
export const ANIM_PRESETS: { id: string; label: string; size: Size | null }[] = [
  SNAPSHOT_PRESETS[0],
  { id: 'sq480', label: '正方形 480×480(GIF 向け)', size: { w: 480, h: 480 } },
  { id: 'land720', label: '横 1280×720(HD)', size: { w: 1280, h: 720 } },
  ...SNAPSHOT_PRESETS.slice(1),
];

/** 揺れ物の助走(範囲の前から更新だけ回す秒数)。範囲の最初のコマで髪が急に落ちないように */
export const RUN_UP_SECONDS = 0.5;
/** 並べ替え(ソート)待ちの時間切れ(ミリ秒)。これを超えたコマはそのまま描いて、書き出しを止めない */
export const SORT_TIMEOUT_MS = 2000;
/** キーフレームの間隔(秒)。SNS・編集ソフトでシークしやすい間隔 */
export const KEYFRAME_SECONDS = 2;
/** GIF の透明にするしきい値(alpha がこれ未満の画素は透明、以上は背景色と混ぜて不透明) */
export const GIF_ALPHA_THRESHOLD = 128;

/**
 * H.264・VP9 は 4:2:0 なので幅・高さが偶数でないと符号化できない。奇数なら 1 小さくする
 * (描く側も同じサイズで描くので、縦横比の違いは 1 画素分だけ)
 */
export function evenSize(s: Size): Size {
  return { w: Math.max(2, s.w - (s.w % 2)), h: Math.max(2, s.h - (s.h % 2)) };
}

/**
 * 範囲を fps で焼き、範囲の前の助走(RUN_UP_SECONDS)も用意する。
 * 助走は描かず、揺れ物を動かすだけに使う。録画に範囲の前のデータが足りなければ、足りない分は一番前のコマ(範囲の前に何もなければ範囲の最初のコマ)の姿勢を繰り返す。
 * 移動(move)の原点は、助走ではなく範囲の最初のコマ(通常の書き出しと同じ)
 */
export function bakeWithRunUp(frames: MotionFrame[], opt: BakeOptions): { runUp: MotionFrame[]; frames: MotionFrame[] } {
  if (frames.length === 0) return { runUp: [], frames: [] };
  const step = 1 / opt.fps;
  const want = Math.ceil(RUN_UP_SECONDS * opt.fps - 1e-6);
  const start = Math.max(opt.start ?? frames[0].t, frames[0].t);
  const have = Math.max(0, Math.min(want, Math.floor((start - frames[0].t) / step + 1e-6)));
  const baked = bake(frames, { ...opt, start: start - have * step });
  if (baked.length <= have) return { runUp: [], frames: [] };
  const [x0, , z0] = baked[have].hipsPosition;
  const shifted = opt.rootMode === 'inplace' ? baked : baked.map((f) => ({ ...f, hipsPosition: [f.hipsPosition[0] - x0, f.hipsPosition[1], f.hipsPosition[2] - z0] as MotionFrame['hipsPosition'] }));
  const out = shifted.slice(have);
  return { runUp: [...Array<MotionFrame>(want - have).fill(shifted[0]), ...shifted.slice(0, have)], frames: out };
}

const BPP: Record<Quality, number> = { high: 0.2, mid: 0.12, low: 0.06 };

/** 動画のビットレート(bps)。1 画素・1 コマあたりのビット数 × 画素数 × fps。解像度と fps が上がるほど増える */
export function videoBitrate(size: Size, fps: number, quality: Quality): number {
  return Math.round(Math.min(100e6, Math.max(500e3, size.w * size.h * fps * BPP[quality])));
}

/** 画面サイズ(マクロブロック数)と 1 秒あたりの数から選ぶ H.264 のレベル。[level_idc, 最大 MB 数/コマ, 最大 MB 数/秒] */
const AVC_LEVELS: [number, number, number][] = [
  [0x1e, 1620, 40500],
  [0x1f, 3600, 108000],
  [0x20, 5120, 216000],
  [0x28, 8192, 245760],
  [0x2a, 8704, 522240],
  [0x32, 22080, 589824],
  [0x33, 36864, 983040],
  [0x34, 36864, 2073600],
];

/** WebCodecs に渡す H.264 のコーデック文字列を、使える順(High → Main → Baseline)に返す。レベルは解像度と fps から決める */
export function avcCodecs(size: Size, fps: number): string[] {
  const mb = Math.ceil(size.w / 16) * Math.ceil(size.h / 16);
  const level = (AVC_LEVELS.find(([, fs, mbps]) => mb <= fs && mb * fps <= mbps) ?? AVC_LEVELS.at(-1)!)[0];
  const hex = level.toString(16).padStart(2, '0');
  return ['64', '4d', '42'].map((p) => `avc1.${p}00${hex}`);
}

/** VP9 のコーデック文字列(プロファイル 0・8bit)。レベルは画素数と 1 秒あたりの画素数から決める */
export function vp9Codec(size: Size, fps: number): string {
  const px = size.w * size.h;
  const levels: [number, number, number][] = [
    [30, 552960, 20736000],
    [31, 983040, 36864000],
    [40, 2228224, 83558400],
    [41, 2228224, 160432128],
    [50, 8912896, 311951360],
    [51, 8912896, 588251136],
    [52, 8912896, 1176502272],
  ];
  const level = (levels.find(([, ps, sps]) => px <= ps && px * fps <= sps) ?? levels.at(-1)!)[0];
  return `vp09.00.${level}.08`;
}

/**
 * GIF の各コマの表示時間(1/100 秒)。GIF は 1/100 秒単位なので、コマごとに丸めると 30 fps(3.33)で全体が短くなる。
 * 累計を丸めて差を取るので、3 と 4 が混ざり、全体の長さが合う(30 fps × 3 秒 = 300)
 */
export function gifDelays(count: number, fps: number): number[] {
  const at = (i: number) => Math.round((i * 100) / fps);
  return Array.from({ length: count }, (_, i) => at(i + 1) - at(i));
}

/**
 * GIF の画素に直す(RGBA を直接書き換える)。GIF の透明は 0/1 しかないので、半透明の画素を先に処理する:
 * 透明にするか(alpha < しきい値)、背景色と混ぜて不透明にするか。混ぜることで、透過 PNG をそのまま 1 ビットにしたときの縁の白・黒のにじみを避ける。
 * transparent が false なら、すべて背景色と混ぜて不透明にする。data は getImageData の値(straight alpha)
 */
export function flattenForGif(data: Uint8ClampedArray, bg: [number, number, number], transparent: boolean, threshold = GIF_ALPHA_THRESHOLD): void {
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (transparent && a < threshold) {
      data[i] = data[i + 1] = data[i + 2] = data[i + 3] = 0;
      continue;
    }
    if (a !== 255) {
      for (let c = 0; c < 3; c++) data[i + c] = Math.round((data[i + c] * a + bg[c] * (255 - a)) / 255);
      data[i + 3] = 255;
    }
  }
}

/** 連番 PNG のファイル名(0001.png から)。桁は 4 桁以上で、コマ数に合わせて増やす */
export function sequenceName(index: number, count: number): string {
  return `${String(index + 1).padStart(Math.max(4, String(count).length), '0')}.png`;
}

/** 出力サイズの目安(バイト)。実際は絵柄で大きく変わるので、確認の目安にだけ使う */
export function estimateBytes(kind: AnimKind, size: Size, frames: number, fps: number, quality: Quality): number {
  const px = size.w * size.h;
  if (kind === 'mp4' || kind === 'webm') return Math.round((videoBitrate(size, fps, quality) * frames) / fps / 8);
  if (kind === 'gif') return Math.round(px * frames * 0.2);
  if (kind === 'zip') return Math.round(px * frames * 0.5);
  return Math.round(px * 0.5);
}

export function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

// ---------- 読み込んだクリップ(VRMA・FBX)の書き出し ----------

/** クリップの終わりの時刻は、ループ再生だと 0 に戻るので、評価する時刻をこれだけ手前に寄せる(1/60 秒の 1% 未満で、見た目は最後の姿勢) */
export const CLIP_END_EPS = 1e-4;

/** 書き出す範囲をクリップの長さに収める(はみ出しは切り詰める)。数でない・終わりが始まりより前なら null */
export function clipRange(duration: number, start: number, end: number): { start: number; end: number } | null {
  if (![duration, start, end].every(Number.isFinite) || duration <= 0) return null;
  const a = Math.min(Math.max(0, start), duration);
  const b = Math.min(Math.max(0, end), duration);
  return b < a ? null : { start: a, end: b };
}

/**
 * 書き出すコマの、姿勢を取る時刻(秒)。start から 1/fps ごと、最後のコマは終わりちょうど
 * (1/fps の整数倍でなければ、終わりのコマを 1 つ足す)。動画のコマの表示時間は、どのコマも 1/fps のまま(時刻は姿勢を取るためだけ)
 */
export function clipFrameTimes(start: number, end: number, fps: number): number[] {
  const n = frameCount(start, end, fps);
  if (n === 0) return [];
  const times = Array.from({ length: n }, (_, k) => start + k / fps);
  if ((end - start) * fps - (n - 1) > 1e-6) times.push(end);
  else times[n - 1] = end; // 整数倍のとき、誤差を残さず終わりちょうどにする
  return times;
}

/**
 * 最初と最後のコマの姿勢がほぼ同じ(ループするクリップ)なら、最後のコマを省く(GIF のループで同じ絵が 2 コマ続かないように)。
 * 省いて 2 コマ未満になるときは省かない
 */
export function dropLoopEnd(times: number[], first: Pose, last: Pose): { times: number[]; dropped: boolean } {
  return times.length > 2 && samePose(first, last) ? { times: times.slice(0, -1), dropped: true } : { times, dropped: false };
}

/** 揺れ物の助走の時刻(古い順)。範囲の前にクリップのデータがあればその時間、なければ(0 より前は)最初の姿勢のまま */
export function clipRunUpTimes(start: number, fps: number): number[] {
  const n = Math.ceil(RUN_UP_SECONDS * fps - 1e-6);
  return Array.from({ length: n }, (_, i) => Math.max(0, start - (n - i) / fps));
}

/** クリップを時刻 t の姿勢にする。ミキサーは進めない(0 秒で更新)ので、リアルタイムに関係なく、指定した時刻の姿勢になる */
export function evalClipAt(action: AnimationAction, mixer: AnimationMixer, t: number, duration: number): void {
  action.time = Math.min(Math.max(0, t), duration - CLIP_END_EPS);
  mixer.update(0);
}

/** 姿勢の比較に使う分(MotionFrame の一部) */
export type Pose = Pick<MotionFrame, 'rotations' | 'hipsPosition'>;

/**
 * 2 つの姿勢がほぼ同じか(全部の骨の回転の差が maxDeg 度未満、腰の位置の差が maxMeters 未満)。
 * クリップの最初と最後が同じなら、ループするクリップとみなす
 */
export function samePose(a: Pose, b: Pose, maxDeg = 1, maxMeters = 0.01): boolean {
  if (Math.hypot(a.hipsPosition[0] - b.hipsPosition[0], a.hipsPosition[1] - b.hipsPosition[1], a.hipsPosition[2] - b.hipsPosition[2]) >= maxMeters) return false;
  return SOLVED_BONES.every((bone) => {
    const [p, q] = [a.rotations[bone], b.rotations[bone]];
    const dot = Math.min(1, Math.abs(p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3])); // q と -q は同じ回転
    return ((2 * Math.acos(dot)) / Math.PI) * 180 < maxDeg;
  });
}
