// 手・顔の推定結果を、コマごとの手のひらの回転・指の回転・表情にする(時刻順に 1 コマずつ)。
// 検出できなかったコマ・信頼度の低いコマは直前の値を保ち(HOLD)、長く途切れたら開いた手・無表情に戻す(FADE)。
// 指・手のひら・表情の平滑化は固定値(「補正」欄の平滑化の強さには連動しない。まばたきを消さないため)。
import { Quaternion } from 'three';
import { VectorFilter } from '../pose/oneEuro';
import { FINGER_BONES, type ExpressionKey, EXPRESSION_KEYS, type FaceObservation, type FingerBoneName, type HandObservation, type Quat, type RawFrame } from '../types';
import { ExpressionState, mirrorBlend } from './expressions';
import { fingersFromParams, HAND_PARAM_COUNT, measureHand, type Side } from './fingers';

/** 手として採用する信頼度の下限 */
export const HAND_SCORE_MIN = 0.5;
/** 手が見えなくなってから、直前の値を保つ秒数と、そのあと開いた手に戻す秒数 */
export const HAND_HOLD_SECONDS = 0.3;
export const HAND_FADE_SECONDS = 0.5;
/** 手が映り始めてから、手の向きを手のひらから求めた値に切り替えきるまでの秒数(急に切り替わって跳ねないように) */
const WEIGHT_IN_SECONDS = 0.15;
/** 1 秒あたりに動ける最大の変化。誤検出で暴れるときは、これで頭打ちにして追いつかせない */
const MAX_ANGLE_RATE = 25; // 指の角度(rad/s)。30 fps で 1 コマあたり約 48°
const MAX_PALM_RATE = 20; // 手のひらの回転(rad/s)
/** 指・手のひらの平滑化(One Euro Filter)の固定値 */
const FINGER_FILTER = { minCutoff: 2.5, beta: 0.6 };
const PALM_FILTER = { minCutoff: 1.5, beta: 1.0 };

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const IDENTITY_QUAT: Quat = [0, 0, 0, 1];

export interface HandSolved {
  /** 手のひらのワールド回転(アバター空間) */
  palm: Quaternion;
  /** 手のひらの向きを体の推定の代わりに使う割合 0〜1(映り始めと途切れでなめらかに変わる) */
  weight: number;
  fingers: Record<FingerBoneName, Quat>;
}

class HandState {
  private paramFilter = new VectorFilter(HAND_PARAM_COUNT, FINGER_FILTER.minCutoff, FINGER_FILTER.beta);
  private palmFilter = new VectorFilter(4, PALM_FILTER.minCutoff, PALM_FILTER.beta);
  private params: number[] = new Array(HAND_PARAM_COUNT).fill(0);
  private palm = new Quaternion();
  private lastSeen = -Infinity;
  private lastT: number | null = null;
  private weightIn = 0;

  constructor(private side: Side) {}

  reset() {
    this.paramFilter.reset();
    this.palmFilter.reset();
    this.params.fill(0);
    this.palm.identity();
    this.lastSeen = -Infinity;
    this.lastT = null;
    this.weightIn = 0;
  }

  /** 一度も手が映っていないときは null */
  update(t: number, obs: HandObservation | undefined): HandSolved | null {
    const dt = this.lastT === null ? 1 / 30 : Math.max(1e-3, t - this.lastT);
    this.lastT = t;
    const m = obs && obs.score >= HAND_SCORE_MIN ? measureHand(obs.world, this.side) : null;
    if (m) {
      const fresh = t - this.lastSeen > HAND_HOLD_SECONDS + HAND_FADE_SECONDS;
      if (fresh) {
        // 長く途切れたあとは、古い値に引きずられないよう作り直す(ふつうの手の再検出は、開いた手からなめらかにつなぐ)
        this.paramFilter.reset();
        this.palmFilter.reset();
        this.params.fill(0);
        this.weightIn = 0;
      }
      const limit = MAX_ANGLE_RATE * dt;
      const limited = m.params.map((v, i) => this.params[i] + Math.min(limit, Math.max(-limit, v - this.params[i])));
      this.params = this.paramFilter.filter(limited, t);

      let target = m.palm;
      if (!fresh) {
        const ang = this.palm.angleTo(target);
        if (ang > MAX_PALM_RATE * dt) target = this.palm.clone().slerp(target, (MAX_PALM_RATE * dt) / ang);
      }
      const prev = this.palm;
      const sign = prev.dot(target) < 0 ? -1 : 1; // q と -q は同じ回転なので、符号をそろえてから平滑化する
      const f = this.palmFilter.filter([sign * target.x, sign * target.y, sign * target.z, sign * target.w], t);
      this.palm = new Quaternion(f[0], f[1], f[2], f[3]).normalize();
      this.lastSeen = t;
      this.weightIn = clamp01(this.weightIn + dt / WEIGHT_IN_SECONDS);
    }
    if (this.lastSeen === -Infinity) return null;
    const age = t - this.lastSeen;
    const fade = age <= HAND_HOLD_SECONDS ? 1 : clamp01(1 - (age - HAND_HOLD_SECONDS) / HAND_FADE_SECONDS);
    return {
      palm: this.palm.clone(),
      weight: this.weightIn * fade,
      fingers: fingersFromParams(this.params.map((p) => p * fade), this.side),
    };
  }
}

export interface HandFaceFrame {
  hands: { left: HandSolved | null; right: HandSolved | null } | null;
  /** 指の骨 30 本(片方の手しか映っていないときも 30 本。映っていない側は開いた手) */
  fingers: Record<FingerBoneName, Quat> | null;
  expressions: Record<ExpressionKey, number> | null;
}

export class HandFaceState {
  private left = new HandState('left');
  private right = new HandState('right');
  private face = new ExpressionState();

  reset() {
    this.left.reset();
    this.right.reset();
    this.face.reset();
  }

  /** 'off'(使わない)のときは、状態も更新しない。undefined は「オンだが、このコマには観測がない」 */
  update(t: number, hands: RawFrame['hands'] | 'off', face: FaceObservation | undefined | 'off'): HandFaceFrame {
    let handsOut: HandFaceFrame['hands'] = null;
    let fingers: HandFaceFrame['fingers'] = null;
    if (hands !== 'off') {
      const l = this.left.update(t, hands?.left);
      const r = this.right.update(t, hands?.right);
      if (l || r) {
        handsOut = { left: l, right: r };
        fingers = {} as Record<FingerBoneName, Quat>;
        for (const b of FINGER_BONES) fingers[b] = (b.startsWith('left') ? l : r)?.fingers[b] ?? IDENTITY_QUAT;
      }
    }
    const expressions = face === 'off' ? null : this.face.update(t, face);
    return { hands: handsOut, fingers, expressions };
  }
}

/**
 * 鏡写し: 左右の手を入れ替え、x を反転する。顔は Left / Right の名前を入れ替える。
 * flipX が false のときは、画像は鏡写しにせず、左右のラベルの付け替えだけ(後ろ向きの補正)。手の形も向きもそのまま
 */
export function mirrorHandFace(frame: RawFrame, flipX = true): Pick<RawFrame, 'hands' | 'face'> {
  const flip = (h?: HandObservation): HandObservation | undefined =>
    h && (flipX ? { ...h, world: h.world.map((p) => ({ ...p, x: -p.x })), ...(h.handed ? { handed: h.handed === 'Left' ? ('Right' as const) : ('Left' as const) } : {}) } : h);
  const out: Pick<RawFrame, 'hands' | 'face'> = {};
  if (frame.hands) {
    const hands: NonNullable<RawFrame['hands']> = {};
    const l = flip(frame.hands.right);
    const r = flip(frame.hands.left);
    if (l) hands.left = l;
    if (r) hands.right = r;
    out.hands = hands;
  }
  if (frame.face) out.face = { blend: mirrorBlend(frame.face.blend) };
  return out;
}

// ---------- 補間(固定 fps への変換・範囲だけ平滑化の混ぜ合わせで使う) ----------

/** 指の回転を混ぜる(slerp)。片方にしかなければ、ある方をそのまま使う */
export function blendFingers(a: Record<FingerBoneName, Quat> | undefined, b: Record<FingerBoneName, Quat> | undefined, k: number) {
  if (!a || !b) return a ?? b;
  const out = {} as Record<FingerBoneName, Quat>;
  for (const bone of FINGER_BONES) {
    const q = new Quaternion(...a[bone]).slerp(new Quaternion(...b[bone]), k);
    out[bone] = [q.x, q.y, q.z, q.w];
  }
  return out;
}

/** 表情を混ぜる(線形)。片方にしかなければ、ある方をそのまま使う */
export function blendExpressions(a: Record<ExpressionKey, number> | undefined, b: Record<ExpressionKey, number> | undefined, k: number) {
  if (!a || !b) return a ?? b;
  const out = {} as Record<ExpressionKey, number>;
  for (const key of EXPRESSION_KEYS) out[key] = a[key] + (b[key] - a[key]) * k;
  return out;
}
