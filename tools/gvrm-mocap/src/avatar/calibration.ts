// アバターに載せるときの校正(モーションの適用側だけで完結させる。書き出しには手を入れない)。
// モーションの腰の高さの比で換算するだけだと、脚の長さと腰の高さの比が違うアバターでは接地中の足が滑る。
// そこで、モーション側で 1 回だけ決めた接地の判定(footContact)を使い、アバターの脚の寸法で足を固定し直す。
// そのほか、全身の回転オフセットと、腰の移動量の倍率を手で微調整できる。
// MotionFrame[] を変換する関数だけなので、AvatarView(applyMotion)はそのまま使える。OFF は元の配列を渡せば今と同じ。
import { Euler, Quaternion, Vector3 } from 'three';
import { lockFeet, skeletonLegModel, type LegModel, type Side } from '../solve/footLock';
import { SKELETON_HIP_HEIGHT } from '../export/skeleton';
import type { MotionFrame, Quat, Vec3 } from '../types';

/** アバターごとの手動の微調整 */
export interface AvatarCalibration {
  /** 全身の回転オフセット(度)。ヨー = 上から見た向き */
  yaw: number;
  pitch: number;
  roll: number;
  /** 腰の前後左右の移動量の倍率(上下には掛けない。接地と食い違うため) */
  moveScale: number;
}

export const DEFAULT_AVATAR_CALIBRATION: AvatarCalibration = { yaw: 0, pitch: 0, roll: 0, moveScale: 1 };

/** プロジェクトに入れる校正の状態。ON/OFF は全体で 1 つ、値はアバターごと */
export interface AvatarCalibrationStore {
  enabled: boolean;
  byAvatar: Record<string, AvatarCalibration>;
}

/** 読み込んだアバターの体(VRM 空間、アバターの大きさのまま) */
export interface AvatarBody {
  /** 休め姿勢の腰の高さ(床から)。モーションの腰の高さとの比で、動きを換算している */
  hipHeight: number;
  /** 休め姿勢で足が床に着いているときの足首の高さ */
  ankleRestY: number;
  legs: LegModel;
}

/** 棒人間の体(基準骨格そのもの) */
export function stickBody(): AvatarBody {
  const legs = skeletonLegModel(SKELETON_HIP_HEIGHT);
  return { hipHeight: SKELETON_HIP_HEIGHT, ankleRestY: SKELETON_HIP_HEIGHT + legs.upper.left[1] + legs.lower.left[1] + legs.foot.left[1], legs };
}

/**
 * 脚の骨の位置(親からの相対、アバターの大きさ、モーションと同じ向きの約束の VRM 空間)から体を作る。
 * 休め姿勢の脚の向き(開いている・前後にずれている)も、そのまま足の固定の IK に使う。
 */
export function bodyFromBones(hipHeight: number, bones: Record<'upper' | 'lower' | 'foot', Record<Side, readonly number[]>>): AvatarBody {
  const vec = (v: readonly number[]): Vec3 => [v[0], v[1], v[2]];
  const pick = (k: 'upper' | 'lower' | 'foot') => ({ left: vec(bones[k].left), right: vec(bones[k].right) });
  const sk = skeletonLegModel(hipHeight); // 足裏の点(接地の判定にしか使わない)はダミー
  const legs: LegModel = { upper: pick('upper'), lower: pick('lower'), foot: pick('foot'), heel: sk.heel, toe: sk.toe };
  return { hipHeight, ankleRestY: hipHeight + legs.upper.left[1] + legs.lower.left[1] + legs.foot.left[1], legs };
}

/** アバターの見分け方: ファイル名 + ファイルサイズ(読み込んだファイルの URL は毎回変わるため) */
export const avatarKey = (name: string, size: number) => `${name}:${size}`;
export const SAMPLE_AVATAR_KEY = 'sample.gvrm';
export const STICK_AVATAR_KEY = 'stick';

const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

export function normalizeCalibration(raw: Partial<AvatarCalibration> | undefined): AvatarCalibration {
  const d = DEFAULT_AVATAR_CALIBRATION;
  return {
    yaw: num(raw?.yaw, d.yaw, -180, 180),
    pitch: num(raw?.pitch, d.pitch, -90, 90),
    roll: num(raw?.roll, d.roll, -90, 90),
    moveScale: num(raw?.moveScale, d.moveScale, 0.1, 5),
  };
}

/** プロジェクトから読んだ値を整える。値がない(古いプロジェクト)は null */
export function normalizeStore(raw: unknown): AvatarCalibrationStore | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<AvatarCalibrationStore>;
  const byAvatar: Record<string, AvatarCalibration> = {};
  for (const [k, v] of Object.entries(r.byAvatar ?? {})) byAvatar[k] = normalizeCalibration(v);
  return { enabled: r.enabled === true, byAvatar };
}

/**
 * プロジェクトを開いたときの合成: ON/OFF はプロジェクトの値、アバターごとの値は「今の値 + プロジェクトの値(同じキーはプロジェクト優先)」。
 * セッション中に調整した、プロジェクトにないアバターの値を消さないため。プロジェクトに値がなければ(古いプロジェクト)今のまま
 */
export function mergeStore(current: AvatarCalibrationStore, project: AvatarCalibrationStore | null): AvatarCalibrationStore {
  if (!project) return current;
  return { enabled: project.enabled, byAvatar: { ...current.byAvatar, ...project.byAvatar } };
}

const isIdentity = (c: AvatarCalibration) => c.yaw === 0 && c.pitch === 0 && c.roll === 0 && c.moveScale === 1;
const rad = (d: number) => (d * Math.PI) / 180;

/** 1 フレームに、回転オフセットと移動の倍率だけをかける(ライブ・解析中のプレビューにも使える) */
export function calibrateFrame(m: MotionFrame, c: AvatarCalibration, motionHipHeight: number): MotionFrame {
  if (isIdentity(c)) return m;
  const R = new Quaternion().setFromEuler(new Euler(rad(c.pitch), rad(c.yaw), rad(c.roll), 'YXZ'));
  const hips = R.clone().multiply(new Quaternion(...m.rotations.hips));
  // 全身を、立っているときの腰の位置を支点に回す(ヨーだけなら、上下は変わらない)
  const pivot = new Vector3(0, motionHipHeight, 0);
  const p = new Vector3(m.hipsPosition[0] * c.moveScale, m.hipsPosition[1], m.hipsPosition[2] * c.moveScale);
  p.sub(pivot).applyQuaternion(R).add(pivot);
  return { ...m, hipsPosition: [p.x, p.y, p.z], rotations: { ...m.rotations, hips: [hips.x, hips.y, hips.z, hips.w] as Quat } };
}

export interface CalibrateOptions {
  /** モーションの元の人の腰の高さ(m)。アバターの動きへの換算に使う(applyMotion と同じ) */
  motionHipHeight: number;
  /** 書き出しの「In Place」。前後左右は固定せず、上下だけ直す */
  inPlace?: boolean;
}

/**
 * フレーム列(範囲の再生用に焼いたもの)をアバターに合わせて校正する。c が null なら OFF で、元の配列をそのまま返す。
 * 1. 回転オフセットと移動の倍率  2. footContact があれば、アバターの脚の寸法で接地中の足を固定(IK・届かなければ腰を下げる)
 */
export function calibrateMotion(frames: MotionFrame[], body: AvatarBody | null, c: AvatarCalibration | null, opt: CalibrateOptions): MotionFrame[] {
  if (!c) return frames;
  const H = opt.motionHipHeight;
  const moved = frames.map((f) => calibrateFrame(f, c, H));
  if (!body || !moved.some((f) => f.footContact)) return moved;

  // アバターの大きさの座標へ(applyMotion と同じ換算: 休め姿勢の腰の高さ + 比 × (モーションの腰 − 本人の腰の高さ))
  const k = body.hipHeight / H;
  const toAvatar = (f: MotionFrame): MotionFrame => ({ ...f, hipsPosition: [f.hipsPosition[0] * k, body.hipHeight + (f.hipsPosition[1] - H) * k, f.hipsPosition[2] * k] });
  const contact = {
    left: moved.map((f) => f.footContact?.left === true),
    right: moved.map((f) => f.footContact?.right === true),
  };
  const locked = lockFeet(moved.map(toAvatar), body.legs, contact, {
    inPlace: opt.inPlace,
    scale: body.hipHeight / SKELETON_HIP_HEIGHT,
    // ピッチ・ロールで傾けたときは、床の高さが分からないので合わせない
    snapY: c.pitch === 0 && c.roll === 0 ? body.ankleRestY : undefined,
  });
  return locked.map((f, i) => ({ ...f, hipsPosition: [moved[i].hipsPosition[0], H + (f.hipsPosition[1] - body.hipHeight) / k, moved[i].hipsPosition[2]], footContact: moved[i].footContact }));
}
