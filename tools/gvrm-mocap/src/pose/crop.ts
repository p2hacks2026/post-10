// 手・顔の切り出し(MediaPipe の旧 Holistic と同じ方式)。
// 全身が映る画角では手や顔は小さすぎる(耳と耳の間が約 50 px、手は数十 px)ので、体の推定結果から手首・頭のまわりを切り出し、
// 拡大してから Hand / Face Landmarker にかける。切り出す範囲は、体の大きさ(肩幅・耳の間隔)に比例させる。
import { LM } from './landmarks';
import type { RawFrame } from '../types';

/** 切り出す正方形。座標は元の映像のピクセル。angle は正方形の傾き(ラジアン。0 で水平) */
export interface CropRect {
  cx: number;
  cy: number;
  size: number;
  angle: number;
}

/** 切り出し範囲の一辺 = 体の大きさ × これ(手): 手の長さ(肩幅の約 0.5 倍)の約 2 倍 */
export const HAND_CROP_RATIO = 1.0;
/** 切り出し範囲の一辺 = 頭の大きさ(耳の間隔)× これ(顔) */
export const FACE_CROP_RATIO = 2.2;
/** 横を向いて耳の間隔が縮んだときの下限(体の大きさ × これ) */
const HEAD_MIN_RATIO = 0.35;
/** 範囲の一辺の下限(px)。小さすぎる範囲は拡大してもぼやけるだけなので、元の映像の解像度に合わせて止める */
const MIN_SIZE = 48;
const VISIBLE = 0.5;

const vis = (f: RawFrame, i: number) => f.image[i]?.visibility ?? 1;
const px = (f: RawFrame, i: number) => ({ x: f.image[i].x * f.width, y: f.image[i].y * f.height });
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
const mean = (...ps: { x: number; y: number }[]) => ({ x: ps.reduce((s, p) => s + p.x, 0) / ps.length, y: ps.reduce((s, p) => s + p.y, 0) / ps.length });

/** 体の大きさ(px): 肩幅と、肩〜腰の長さの 0.6 倍の大きいほう(横を向いて肩幅が縮んでも潰れにくい)。測れなければ null */
export function bodyScale(f: RawFrame): number | null {
  if (vis(f, LM.leftShoulder) < 0.3 || vis(f, LM.rightShoulder) < 0.3) return null;
  const sh = dist(px(f, LM.leftShoulder), px(f, LM.rightShoulder));
  const torso = vis(f, LM.leftHip) > 0.3 && vis(f, LM.rightHip) > 0.3 ? dist(mean(px(f, LM.leftShoulder), px(f, LM.rightShoulder)), mean(px(f, LM.leftHip), px(f, LM.rightHip))) : 0;
  const s = Math.max(sh, 0.6 * torso);
  return s > 1 ? s : null;
}

/** 手の切り出し範囲。手首が見えていない・体の大きさが測れないときは null */
export function handCrop(f: RawFrame, side: 'left' | 'right'): CropRect | null {
  const L = side === 'left';
  const wristI = L ? LM.leftWrist : LM.rightWrist;
  const scale = bodyScale(f);
  if (scale === null || vis(f, wristI) < VISIBLE) return null;
  const w = px(f, wristI);
  // 手首から、人差し指・小指の付け根の真ん中に向かって 0.9 倍進んだところが、手の中心
  const knuckles = [L ? LM.leftIndex : LM.rightIndex, L ? LM.leftPinky : LM.rightPinky].filter((i) => vis(f, i) >= 0.3).map((i) => px(f, i));
  const c = knuckles.length ? mean(...knuckles) : w;
  return { cx: w.x + 0.9 * (c.x - w.x), cy: w.y + 0.9 * (c.y - w.y), size: Math.max(MIN_SIZE, scale * HAND_CROP_RATIO), angle: 0 };
}

/** 顔の切り出し範囲。耳が見えていない・体の大きさが測れないときは null。耳を結ぶ線が水平になるよう傾ける */
export function faceCrop(f: RawFrame): CropRect | null {
  const scale = bodyScale(f);
  if (scale === null || vis(f, LM.leftEar) < 0.3 || vis(f, LM.rightEar) < 0.3 || vis(f, LM.nose) < VISIBLE) return null;
  const earL = px(f, LM.leftEar);
  const earR = px(f, LM.rightEar);
  const head = Math.max(dist(earL, earR), HEAD_MIN_RATIO * scale);
  const mouth = vis(f, LM.mouthLeft) > 0.3 && vis(f, LM.mouthRight) > 0.3 ? mean(px(f, LM.mouthLeft), px(f, LM.mouthRight)) : px(f, LM.nose);
  const c = mean(mean(earL, earR), px(f, LM.nose), mouth);
  // 画像では本人の左耳(7)が右側に映るので、右耳 → 左耳が +x。横向きのときは耳の線が当てにならないので傾けない
  const tilted = dist(earL, earR) >= 0.6 * head;
  const angle = tilted ? Math.atan2(earL.y - earR.y, earL.x - earR.x) : 0;
  return { cx: c.x, cy: c.y, size: Math.max(MIN_SIZE, head * FACE_CROP_RATIO), angle: Math.max(-1, Math.min(1, angle)) };
}

/** 切り出した画像の座標(u, v = 0〜1)→ 元の映像のピクセル */
export function cropToSource(r: CropRect, u: number, v: number): { x: number; y: number } {
  const lx = (u - 0.5) * r.size;
  const ly = (v - 0.5) * r.size;
  const cos = Math.cos(r.angle);
  const sin = Math.sin(r.angle);
  return { x: r.cx + lx * cos - ly * sin, y: r.cy + lx * sin + ly * cos };
}

/** 元の映像の一部(切り出し範囲)を、out × out の canvas に拡大して描く(範囲が映像の外にはみ出した所は黒) */
export function drawCrop(ctx: CanvasRenderingContext2D, source: CanvasImageSource, r: CropRect, out: number) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, out, out);
  const k = out / r.size;
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.translate(r.size / 2, r.size / 2);
  ctx.rotate(-r.angle);
  ctx.translate(-r.cx, -r.cy);
  ctx.drawImage(source, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/** 手首の位置がこれ以内なら同じ手とみなす距離(手の大きさ = 範囲の一辺の半分 × これ) */
export const HAND_MATCH_RATIO = 0.6;

/**
 * 切り出した範囲の中で見つかった手のうち、体の推定の手首にいちばん近いものを選ぶ(Hand Landmarker の左手・右手のラベルは使わない。
 * 鏡写しや、2 つの手が近いときにラベルが入れ替わっても、体の推定の手首との距離で決まるので取り違えない)。
 * wrists は見つかった手の手首(切り出した画像の座標 0〜1)。離れすぎていれば -1。
 */
export function matchWrist(r: CropRect, poseWrist: { x: number; y: number }, wrists: { x: number; y: number }[]): number {
  let best = -1;
  let bestD = HAND_MATCH_RATIO * (r.size / 2);
  wrists.forEach((w, i) => {
    const d = dist(cropToSource(r, w.x, w.y), poseWrist);
    if (d <= bestD) [best, bestD] = [i, d];
  });
  return best;
}
