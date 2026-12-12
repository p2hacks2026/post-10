// 動画ファイルからモーションを作る: 動画を 1 コマずつシークして全フレームを推定する。
// リアルタイム再生と違い、推定が遅くてもフレームを取りこぼさない。
import { PoseTracker, type ModelSize } from '../pose/tracker';
import type { RawFrame } from '../types';

export interface AnalyzeOptions {
  /** 解析するフレームレート。'auto' は元の動画と同じ。元の動画より高く指定しても、元の fps で解析する */
  fps: number | 'auto';
  modelSize: ModelSize;
  signal?: AbortSignal;
  /** 解析する fps が決まったときに 1 回呼ばれる(表示用) */
  onFps?: (info: FpsInfo) => void;
  /** 体の推定のあと、人が見つかったコマごとに呼ばれる。手・顔の推定を足すとき(オフなら渡さない) */
  augment?: (frame: RawFrame, video: HTMLVideoElement) => void;
  /** 1 コマ解析するたびに呼ばれる(プレビュー表示用)。poseMs は体の推定にかかった時間 */
  onProgress?: (p: { done: number; total: number; frame: RawFrame | null; video: HTMLVideoElement; poseMs: number }) => void;
}

/** 'auto' = 元の動画と同じ、'manual' = 指定どおり、'capped' = 元の動画より高いので元の fps にした、'fallback' = 判定できず 30 にした */
export interface FpsInfo {
  fps: number;
  sourceFps: number | null;
  reason: 'auto' | 'manual' | 'capped' | 'fallback';
}

export interface AnalyzeResult {
  frames: RawFrame[];
  fps: number;
  total: number;
  duration: number;
  aborted: boolean;
}

const once = (el: HTMLElement, type: string, timeoutMs = 10000) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`動画の読み込みがタイムアウトしました(${type})`)), timeoutMs);
    el.addEventListener(
      type,
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/** MediaRecorder で作った webm などは長さが Infinity になるので、末尾までシークして確定させる */
async function resolveDuration(video: HTMLVideoElement): Promise<number> {
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
  video.currentTime = 1e7;
  await once(video, 'seeked');
  const d = video.duration;
  video.currentTime = 0;
  await once(video, 'seeked');
  if (!Number.isFinite(d) || d <= 0) throw new Error('動画の長さが分かりませんでした');
  return d;
}

async function seek(video: HTMLVideoElement, t: number) {
  if (Math.abs(video.currentTime - t) < 1e-4) return;
  const done = once(video, 'seeked');
  video.currentTime = t;
  await done;
}

/**
 * 再生中に届いたコマの時刻(mediaTime)から fps を求める。
 * 隣どうしの差の中央値を 1 コマの長さとみなし、コマを落とした所(差が 2 倍など)は何コマ分かを数え直す。
 * 最後に「コマ数 ÷ 全体の長さ」で出すので、webm のミリ秒丸めのような細かいずれは平均されて消える。
 */
export function fpsFromMediaTimes(times: number[]): number | null {
  const diffs = times.slice(1).map((t, i) => t - times[i]).filter((d) => d > 1e-4);
  if (diffs.length < 5) return null;
  const sorted = [...diffs].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const frames = diffs.reduce((s, d) => s + Math.max(1, Math.round(d / median)), 0);
  const fps = frames / diffs.reduce((s, d) => s + d, 0);
  return fps >= 1 && fps <= 240 ? fps : null;
}

/**
 * 動画の fps を調べる。ブラウザは fps を直接教えてくれないので、ミュートで少し再生して
 * requestVideoFrameCallback が教える mediaTime の間隔から求める。求まらなければ null。
 */
export async function detectFrameRate(video: HTMLVideoElement, maxMs = 1000): Promise<number | null> {
  const v = video as HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
    cancelVideoFrameCallback?: (handle: number) => void;
  };
  if (!v.requestVideoFrameCallback) return null;
  const times: number[] = [];
  // 画面に載っていない video ではコマの通知が来ないブラウザがあるので、見えない大きさで一時的に載せる
  const mounted = !video.isConnected;
  if (mounted) {
    video.style.cssText = 'position:fixed;right:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none';
    document.body.append(video);
  }
  try {
    video.muted = true;
    await new Promise<void>((resolve) => {
      let handle = 0;
      const finish = () => {
        clearTimeout(timer);
        video.removeEventListener('ended', finish);
        v.cancelVideoFrameCallback?.(handle);
        resolve();
      };
      const timer = setTimeout(finish, maxMs);
      const onFrame = (_now: number, meta: { mediaTime: number }) => {
        times.push(meta.mediaTime);
        if (times.length >= 30) finish();
        else handle = v.requestVideoFrameCallback!(onFrame);
      };
      video.addEventListener('ended', finish);
      handle = v.requestVideoFrameCallback!(onFrame);
      video.play().catch(finish);
    });
    video.pause();
    await seek(video, 0);
    return fpsFromMediaTimes(times);
  } finally {
    if (mounted) video.remove();
  }
}

/** 解析する fps を決める。元の動画より高い指定は意味がない(同じコマを二度推定するだけ)ので、元の fps に下げる */
export function chooseFps(requested: number | 'auto', sourceFps: number | null): FpsInfo {
  if (requested === 'auto') {
    return sourceFps ? { fps: sourceFps, sourceFps, reason: 'auto' } : { fps: 30, sourceFps, reason: 'fallback' };
  }
  // 29.97 の動画に 30 を指定したような、ほぼ同じ値は下げない
  if (sourceFps && requested > sourceFps * 1.01) return { fps: sourceFps, sourceFps, reason: 'capped' };
  return { fps: requested, sourceFps, reason: 'manual' };
}

/** 1 コマ目が t=0、以降 i/fps 秒。fps が小数(29.97 など)でも、コマの時刻は i/fps のまま */
export function frameGrid(duration: number, fps: number) {
  return { total: Math.max(1, Math.floor(duration * fps + 1e-6)), timeOf: (i: number) => i / fps };
}

export async function analyzeVideo(file: File, opt: AnalyzeOptions): Promise<AnalyzeResult> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  let tracker: PoseTracker | null = null;
  try {
    await once(video, 'loadeddata', 30000);
    if (!video.videoWidth) throw new Error('この形式の動画は読み込めませんでした(mp4 / webm を試してください)');
    const duration = await resolveDuration(video);
    // カメラ用とは別のトラッカーを使う(VIDEO モードは前のフレームの結果を引き継ぐので、混ぜると精度が落ちる)
    tracker = await PoseTracker.create(opt.modelSize);

    const info = chooseFps(opt.fps, await detectFrameRate(video));
    opt.onFps?.(info);
    const { fps } = info;
    const { total, timeOf } = frameGrid(duration, fps);
    const frames: RawFrame[] = [];
    for (let i = 0; i < total; i++) {
      if (opt.signal?.aborted) return { frames, fps, total, duration, aborted: true };
      const t = timeOf(i);
      // フレームの境目ちょうどだと前のコマが出ることがあるので、ほんの少し後ろを指す
      await seek(video, Math.min(t + 1e-3, duration - 1e-3));
      const t0 = performance.now();
      const frame = tracker.detect(video, t);
      const poseMs = performance.now() - t0;
      if (frame) {
        opt.augment?.(frame, video);
        frames.push(frame);
      }
      opt.onProgress?.({ done: i + 1, total, frame, video, poseMs });
      // 画面の更新と中止ボタンの受け付けのために、たまに処理を譲る
      if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
    }
    return { frames, fps, total, duration, aborted: false };
  } finally {
    tracker?.close();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
