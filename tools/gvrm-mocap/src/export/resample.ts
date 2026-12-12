// 書き出し前の下ごしらえ(F9): 範囲の切り出し、固定フレームレートへの変換、移動の扱い。
import { Quaternion } from 'three';
import { FINGER_BONES, SOLVED_BONES, type MotionFrame, type Quat, type Vec3, type VrmBoneName } from '../types';
import { blendExpressions, blendFingers } from '../solve/handFace';

export type RootMode = 'move' | 'inplace';

export interface BakeOptions {
  fps: number;
  /** 'move' = 最初のフレームの位置を原点に移動を含める、'inplace' = 前後左右の移動を消す */
  rootMode: RootMode;
  /** 録画の中の秒で指定する範囲 */
  start?: number;
  end?: number;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function interpolate(a: MotionFrame, b: MotionFrame, t: number): MotionFrame {
  const k = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
  const rotations = {} as Record<VrmBoneName, Quat>;
  for (const bone of SOLVED_BONES) {
    const q = new Quaternion(...a.rotations[bone]).slerp(new Quaternion(...b.rotations[bone]), k);
    rotations[bone] = [q.x, q.y, q.z, q.w];
  }
  const hipsPosition = a.hipsPosition.map((v, i) => lerp(v, b.hipsPosition[i], k)) as Vec3;
  // 接地の判定は補間できないので、近い方のコマの値にする
  const contact = (k < 0.5 ? a : b).footContact;
  // 指は slerp、表情は線形に補間する(片方にしかなければ、ある方をそのまま使う)
  const fingers = blendFingers(a.fingers, b.fingers, k);
  const expressions = blendExpressions(a.expressions, b.expressions, k);
  return {
    t,
    rotations,
    hipsPosition,
    confidence: lerp(a.confidence, b.confidence, k),
    ...(contact ? { footContact: contact } : {}),
    ...(fingers ? { fingers } : {}),
    ...(expressions ? { expressions } : {}),
  };
}

/** 範囲(秒)を fps で区切ったときのコマ数。範囲が 1 コマより短ければ 1、終わりが始まりより前なら 0 */
export function frameCount(start: number, end: number, fps: number): number {
  return end < start ? 0 : Math.floor((end - start) / (1 / fps) + 1e-6) + 1;
}

/**
 * カメラのフレーム間隔はばらつくので、一定間隔(1/fps 秒ごと)の値を補間で作る。
 * 出力の t は 0 から始まる。
 */
export function bake(frames: MotionFrame[], opt: BakeOptions): MotionFrame[] {
  if (frames.length === 0) return [];
  const start = Math.max(opt.start ?? frames[0].t, frames[0].t);
  const end = Math.min(opt.end ?? frames[frames.length - 1].t, frames[frames.length - 1].t);
  if (end < start) return [];

  const out: MotionFrame[] = [];
  const step = 1 / opt.fps;
  const count = frameCount(start, end, opt.fps);
  let i = 0;
  for (let k = 0; k < count; k++) {
    const t = start + k * step;
    while (i < frames.length - 2 && frames[i + 1].t < t) i++;
    const a = frames[i];
    const b = frames[Math.min(i + 1, frames.length - 1)];
    const f = t <= a.t ? { ...a, t } : t >= b.t ? { ...b, t } : interpolate(a, b, t);
    out.push({ ...f, t: k * step });
  }

  // 移動の扱い
  const [x0, , z0] = out[0].hipsPosition;
  for (const f of out) {
    const [x, y, z] = f.hipsPosition;
    f.hipsPosition = opt.rootMode === 'inplace' ? [0, y, 0] : [x - x0, y, z - z0];
  }

  // クォータニオンの符号をそろえる(q と -q は同じ回転だが、補間で遠回りしないように)
  for (const bone of SOLVED_BONES) {
    for (let k = 1; k < out.length; k++) {
      const p = out[k - 1].rotations[bone];
      const q = out[k].rotations[bone];
      if (p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3] < 0) {
        out[k].rotations[bone] = [-q[0], -q[1], -q[2], -q[3]];
      }
    }
  }
  // 指も同じように符号をそろえる(手がオンのときだけ)
  for (let k = 1; k < out.length; k++) {
    const prev = out[k - 1].fingers;
    const cur = out[k].fingers;
    if (!prev || !cur) continue;
    for (const bone of FINGER_BONES) {
      const p = prev[bone];
      const q = cur[bone];
      if (p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3] < 0) cur[bone] = [-q[0], -q[1], -q[2], -q[3]];
    }
  }
  return out;
}
