// フットロック(接地の固定): 接地している足が滑らないように、足を固定して脚の回転(2 ボーン IK)と腰の高さを直す。
// MotionFrame は足の位置を持たないので、書き出しと同じ基準骨格(SKELETON を hipHeight に合わせて拡大)で
// 前進運動学(FK)をして足の位置を求める。同じ骨格で計算すれば、書き出したファイルでも足が滑らない。
// 先のコマを見ないと接地の終わりが分からないので、録画・解析済みのデータと書き出しだけに使う(ライブには使わない)。
import { Quaternion, Vector3 } from 'three';
import { SKELETON, SKELETON_HIP_HEIGHT } from '../export/skeleton';
import type { MotionFrame, Quat, Vec3, VrmBoneName } from '../types';
import { childLocal, limbRootWorld } from './solver';

/**
 * 接地判定などの閾値。足の高さ = 足裏(かかと側とつま先)の低い方の、地面からの高さ。
 * 初期値は目安で、実データの分布(足の高さと水平速度)を見て決め直す前提。
 */
export const FOOT_LOCK = {
  /** 接地に入る: 高さ < 地面 + hOn かつ 水平速度 < vOn */
  hOn: 0.04,
  vOn: 0.25,
  /** 離れる: 高さ > 地面 + hOff または 水平速度 > vOff(入るより緩くして、境目でちらつかないようにする) */
  hOff: 0.07,
  vOff: 0.5,
  /** これより短い接地は捨てる(秒) */
  minContact: 0.1,
  /** 固定する位置 = 接地区間の最初のこの秒数の平均 */
  averageSeconds: 0.1,
  /** 区間の入り・出のこの秒数は、固定を徐々に効かせる */
  blendSeconds: 0.1,
  /** 地面が分からないとき、足の高さの下からこの割合の値を地面とする */
  groundPercentile: 0.05,
  /** アバター側: 固定する足の高さがアバターの地面の足首の高さからこの距離(m、腰の高さ 0.9 のとき)以内なら、地面に合わせる */
  snapBand: 0.08,
  /** 脚をこの割合までしか伸ばさない(完全に伸ばすと膝の向きが決まらない)。1 に近いのは、まっすぐ立った脚を動かさないため */
  reach: 0.999,
  /** 腰を下げる量の上限(m、hipHeight 0.9 のとき)と、急に変わらないようにならす幅(秒) */
  maxDrop: 0.1,
  dropSmoothSeconds: 0.15,
};

export interface FootLockOptions {
  /** 本人の腰の高さ(m)。書き出しと同じ値を渡す */
  hipHeight: number;
  /** キャリブレーション済み。地面を y = 0 とする。未実施なら、足の高さの下から 5% の値を地面とする */
  calibrated: boolean;
  /** In Place: 前後左右は固定せず、上下の補正だけにする(腰の前後左右の移動を消すので、足を水平に固定すると脚が破綻するため) */
  inPlace?: boolean;
}

export type Side = 'left' | 'right';
const SIDES: Side[] = ['left', 'right'];
const bone = (name: VrmBoneName) => SKELETON.find((b) => b.name === name)!;
const quat = (q: Quat) => new Quaternion(...q);
const toQuat = (q: Quaternion): Quat => [q.x, q.y, q.z, q.w];

export interface LegPose {
  hipJoint: Vector3;
  knee: Vector3;
  ankle: Vector3;
  /** 足首の真下の足裏の点(かかと側)とつま先の先 */
  heel: Vector3;
  toe: Vector3;
  upperW: Quaternion;
  lowerW: Quaternion;
  footW: Quaternion;
}

/**
 * 脚の寸法(アバターの大きさのまま)。各値は親の骨の座標系で、T ポーズ(脚が真下)のときの位置。
 * 書き出しの基準骨格なら skeletonLegModel、アバターなら読み込んだモデルから測る。
 */
export interface LegModel {
  /** 腰の骨 → 太ももの付け根 */
  upper: Record<Side, Vec3>;
  /** 太もも → ひざ */
  lower: Record<Side, Vec3>;
  /** ひざ → 足首 */
  foot: Record<Side, Vec3>;
  /** 足首 → 足裏(かかと側)・つま先の先(足の座標系)。接地の判定にだけ使う */
  heel: Vec3;
  toe: Vec3;
}

/** 書き出しと同じ基準骨格の脚(腰の高さ hipHeight に合わせて拡大) */
export function skeletonLegModel(hipHeight: number): LegModel {
  const s = hipHeight / SKELETON_HIP_HEIGHT;
  const sc = (v: readonly number[]) => v.map((x) => x * s) as Vec3;
  const end = bone('leftFoot').end ?? [0, -0.06, 0.15];
  return {
    upper: { left: sc(bone('leftUpperLeg').offset), right: sc(bone('rightUpperLeg').offset) },
    lower: { left: sc(bone('leftLowerLeg').offset), right: sc(bone('rightLowerLeg').offset) },
    foot: { left: sc(bone('leftFoot').offset), right: sc(bone('rightFoot').offset) },
    heel: sc([0, end[1], 0]),
    toe: sc(end),
  };
}

/** 1 フレームの脚の FK(アバター空間)。モデルの寸法と、フレームの腰の位置・回転から */
export function legPoseOf(f: MotionFrame, side: Side, model: LegModel): LegPose {
  const hips = quat(f.rotations.hips);
  const at = (from: Vector3, rot: Quaternion, off: readonly number[]) => new Vector3(...off).applyQuaternion(rot).add(from);
  const hipJoint = at(new Vector3(...f.hipsPosition), hips, model.upper[side]);
  const upperW = hips.clone().multiply(quat(f.rotations[`${side}UpperLeg`]));
  const knee = at(hipJoint, upperW, model.lower[side]);
  const lowerW = upperW.clone().multiply(quat(f.rotations[`${side}LowerLeg`]));
  const ankle = at(knee, lowerW, model.foot[side]);
  const footW = lowerW.clone().multiply(quat(f.rotations[`${side}Foot`]));
  return { hipJoint, knee, ankle, upperW, lowerW, footW, heel: at(ankle, footW, model.heel), toe: at(ankle, footW, model.toe) };
}

/** 書き出しの基準骨格での脚の FK(m)。書き出したファイルと同じ計算 */
export function legPose(f: MotionFrame, side: Side, hipHeight: number): LegPose {
  return legPoseOf(f, side, skeletonLegModel(hipHeight));
}

const footHeight = (p: LegPose) => Math.min(p.heel.y, p.toe.y);

/** 接地判定(ヒステリシス → 短い接地を捨てる) */
function detectContact(poses: LegPose[], t: number[], ground: number): boolean[] {
  const n = poses.length;
  const F = FOOT_LOCK;
  const speed = poses.map((_, i) => {
    const a = poses[Math.max(0, i - 1)].ankle;
    const b = poses[Math.min(n - 1, i + 1)].ankle;
    const dt = t[Math.min(n - 1, i + 1)] - t[Math.max(0, i - 1)];
    return dt > 0 ? Math.hypot(b.x - a.x, b.z - a.z) / dt : 0;
  });
  const on: boolean[] = [];
  let state = false;
  for (let i = 0; i < n; i++) {
    const h = footHeight(poses[i]) - ground;
    state = state ? !(h > F.hOff || speed[i] > F.vOff) : h < F.hOn && speed[i] < F.vOn;
    on.push(state);
  }
  const dt = n > 1 ? (t[n - 1] - t[0]) / (n - 1) : 0;
  for (const [i0, i1] of runsOf(on)) {
    if (t[i1] - t[i0] + dt < F.minContact - 1e-9) for (let i = i0; i <= i1; i++) on[i] = false;
  }
  return on;
}

/** true が続く区間 [始まり, 終わり] の一覧 */
function runsOf(on: boolean[]): [number, number][] {
  const runs: [number, number][] = [];
  for (let i = 0; i < on.length; i++) {
    if (!on[i]) continue;
    let j = i;
    while (j + 1 < on.length && on[j + 1]) j++;
    runs.push([i, j]);
    i = j;
  }
  return runs;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export interface LockFeetOptions {
  inPlace?: boolean;
  /** 体の大きさ(腰の高さ / 基準骨格の腰の高さ)。腰を下げる上限・地面に合わせる幅に使う */
  scale: number;
  /** 足首の地面での高さ。あれば、固定する足の高さがこの近く(8 cm × scale 以内)のとき、ちょうどこの高さに合わせる */
  snapY?: number;
}

/**
 * 接地中(contact)の足を固定し、脚の回転と腰の高さを直した MotionFrame[] を返す(入力は変えない)。
 * 接地の判定は呼び出し側が決める(モーション側では footLock、アバター側ではモーションが持つ footContact)。
 */
export function lockFeet(frames: MotionFrame[], model: LegModel, contact: Record<Side, boolean[]>, opt: LockFeetOptions): MotionFrame[] {
  const n = frames.length;
  if (n === 0) return [];
  const F = FOOT_LOCK;
  const s = opt.scale;
  const L1 = { left: Math.hypot(...model.lower.left), right: Math.hypot(...model.lower.right) };
  const L2 = { left: Math.hypot(...model.foot.left), right: Math.hypot(...model.foot.right) };
  const t = frames.map((f) => f.t);
  const poses = { left: frames.map((f) => legPoseOf(f, 'left', model)), right: frames.map((f) => legPoseOf(f, 'right', model)) };

  // In Place は腰の前後左右を消すので、その空間(腰の x・z を 0 にした空間)で IK する
  const shift = (i: number) => (opt.inPlace ? new Vector3(frames[i].hipsPosition[0], 0, frames[i].hipsPosition[2]) : new Vector3());

  // 固定の重み(入り・出で徐々に)と、足首の目標位置
  const weight = { left: new Array<number>(n).fill(0), right: new Array<number>(n).fill(0) };
  const target = { left: new Array<Vector3 | null>(n).fill(null), right: new Array<Vector3 | null>(n).fill(null) };
  for (const side of SIDES) {
    for (const [i0, i1] of runsOf(contact[side])) {
      const first = poses[side].slice(i0, i1 + 1).filter((_, k) => t[i0 + k] < t[i0] + F.averageSeconds);
      const lock = first.reduce((sum, p) => sum.add(p.ankle), new Vector3()).divideScalar(first.length);
      if (opt.snapY !== undefined && Math.abs(lock.y - opt.snapY) < F.snapBand * s) lock.y = opt.snapY;
      for (let i = i0; i <= i1; i++) {
        const w = clamp01(Math.min((t[i] - t[i0]) / F.blendSeconds, (t[i1] - t[i]) / F.blendSeconds));
        weight[side][i] = w;
        const a = poses[side][i].ankle;
        const to = new Vector3().lerpVectors(a, lock, w);
        if (opt.inPlace) (to.x = a.x), (to.z = a.z);
        target[side][i] = to.sub(shift(i));
      }
    }
  }

  // 固定した足に脚が届かないフレームは腰を下げる。急に変わらないよう、広げてから平均でならす
  // (広げた最大値の平均は、各フレームの必要量以上になる)
  const reach = { left: (L1.left + L2.left) * F.reach, right: (L1.right + L2.right) * F.reach };
  const need = frames.map((_, i) => {
    let drop = 0;
    for (const side of SIDES) {
      const to = target[side][i];
      if (!to || weight[side][i] <= 0) continue;
      const v = to.clone().sub(poses[side][i].hipJoint.clone().sub(shift(i)));
      if (v.length() <= reach[side]) continue;
      const horizontal = Math.hypot(v.x, v.z);
      drop = Math.max(drop, Math.abs(v.y) - Math.sqrt(Math.max(0, reach[side] * reach[side] - horizontal * horizontal)));
    }
    return Math.min(drop, F.maxDrop * s);
  });
  const within = (i: number, f: (j: number) => void) => {
    for (let j = i; j >= 0 && t[i] - t[j] <= F.dropSmoothSeconds + 1e-9; j--) f(j);
    for (let j = i + 1; j < n && t[j] - t[i] <= F.dropSmoothSeconds + 1e-9; j++) f(j);
  };
  const spread = need.map((_, i) => {
    let m = 0;
    within(i, (j) => (m = Math.max(m, need[j])));
    return m;
  });
  const drop = spread.map((_, i) => {
    let sum = 0, count = 0;
    within(i, (j) => ((sum += spread[j]), count++));
    return sum / count;
  });

  const lastPole: Record<Side, Vector3 | null> = { left: null, right: null };
  return frames.map((f, i) => {
    const out: MotionFrame = { ...f, rotations: { ...f.rotations }, footContact: { left: contact.left[i], right: contact.right[i] } };
    if (drop[i] > 0) out.hipsPosition = [f.hipsPosition[0], f.hipsPosition[1] - drop[i], f.hipsPosition[2]];
    const hips = quat(f.rotations.hips);
    for (const side of SIDES) {
      const to = target[side][i];
      const p = poses[side][i];
      if (!to || weight[side][i] <= 0) continue;
      // 膝の向き(ポールベクトル): 元の膝が、腰の関節〜足首の線から外れている向き。まっすぐなときは直前の向き、なければ腰の正面
      const axis = p.ankle.clone().sub(p.hipJoint).normalize();
      let pole = p.knee.clone().sub(p.hipJoint);
      pole.sub(axis.clone().multiplyScalar(pole.dot(axis)));
      if (pole.length() < 1e-4) pole = lastPole[side]?.clone() ?? new Vector3(0, 0, 1).applyQuaternion(hips);
      else lastPole[side] = pole.clone();

      const H = p.hipJoint.clone().sub(shift(i));
      H.y -= drop[i];
      const v = to.clone().sub(H);
      const d = Math.min(v.length(), reach[side]);
      if (d < 1e-6) continue;
      const dir = v.normalize();
      let perp = pole.clone().sub(dir.clone().multiplyScalar(pole.dot(dir)));
      if (perp.length() < 1e-4) {
        const forward = new Vector3(0, 0, 1).applyQuaternion(hips);
        perp = forward.sub(dir.clone().multiplyScalar(forward.dot(dir)));
      }
      perp.normalize();
      const a = (L1[side] * L1[side] - L2[side] * L2[side] + d * d) / (2 * d);
      const knee = H.clone().add(dir.clone().multiplyScalar(a)).add(perp.multiplyScalar(Math.sqrt(Math.max(0, L1[side] * L1[side] - a * a))));
      const ankle = H.clone().add(dir.multiplyScalar(d));

      const upperDir = knee.clone().sub(H);
      const lowerDir = ankle.clone().sub(knee);
      // 休め姿勢の骨の向き(基準骨格は真下。開いた休め姿勢のモデルは、その向き)
      const upperW = limbRootWorld(hips, new Vector3(...model.lower[side]).normalize(), upperDir, lowerDir, 'leg');
      const lowerL = childLocal(upperW, new Vector3(...model.foot[side]).normalize(), lowerDir);
      const lowerW = upperW.clone().multiply(lowerL);
      // 足首から先のワールドの向きは元のまま
      const footL = lowerW.clone().invert().multiply(p.footW);
      const next: [VrmBoneName, Quaternion][] = [
        [`${side}UpperLeg`, hips.clone().invert().multiply(upperW)],
        [`${side}LowerLeg`, lowerL],
        [`${side}Foot`, footL],
      ];
      for (const [name, q] of next) {
        const o = f.rotations[name];
        const flip = q.x * o[0] + q.y * o[1] + q.z * o[2] + q.w * o[3] < 0 ? -1 : 1; // 元と同じ側の符号にそろえる
        out.rotations[name] = toQuat(q).map((v) => v * flip) as Quat;
      }
    }
    return out;
  });
}

/**
 * 接地中の足を固定し、脚の回転と腰の高さを直した MotionFrame[] を返す(入力は変えない)。
 * 接地の判定結果は footContact に入れる。
 */
export function footLock(frames: MotionFrame[], opt: FootLockOptions): MotionFrame[] {
  const n = frames.length;
  if (n === 0) return [];
  const model = skeletonLegModel(opt.hipHeight);
  const t = frames.map((f) => f.t);
  const poses = { left: frames.map((f) => legPoseOf(f, 'left', model)), right: frames.map((f) => legPoseOf(f, 'right', model)) };
  const heights = SIDES.flatMap((side) => poses[side].map(footHeight)).sort((a, b) => a - b);
  const ground = opt.calibrated ? 0 : heights[Math.floor(FOOT_LOCK.groundPercentile * (heights.length - 1))];
  const contact = { left: detectContact(poses.left, t, ground), right: detectContact(poses.right, t, ground) };
  return lockFeet(frames, model, contact, { inPlace: opt.inPlace, scale: opt.hipHeight / SKELETON_HIP_HEIGHT });
}
