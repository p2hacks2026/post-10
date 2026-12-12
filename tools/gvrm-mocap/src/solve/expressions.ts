// 顔のブレンドシェイプ(Face Landmarker)→ VRM の表情プリセット・視線。
//
// 向き: ARKit と同じ名前の Left は「本人の左」。アバターの左(blinkLeft)へそのまま対応させる(鏡写しのときは入口の mirrorFrame で入れ替え済み)。
//   実機での Left の向きの確認が要るので、反転が必要なら BLEND_LEFT_IS_PERSONS_LEFT だけを直す。
// 視線は lookAt ノード(VRMA)・vrm.lookAt(プレビュー)で動かす度(lookYaw: 正 = アバターの左、lookPitch: 正 = 下)にして、
// look 系のプリセット(lookUp など)は出さない。表情で視線を動かすアバターで二重にかかるため。
import { OneEuroFilter } from '../pose/oneEuro';
import { EXPRESSION_KEYS, type ExpressionKey, type FaceObservation } from '../types';

/** MediaPipe / ARKit の「Left」が本人の左なら true。違った(本人の右だった)ときは false にすると、左右が入れ替わる */
export const BLEND_LEFT_IS_PERSONS_LEFT = true;

/** 保存・変換に使うブレンドシェイプの名前(これ以外は保存しない) */
export const BLEND_USED = [
  'eyeBlinkLeft', 'eyeBlinkRight',
  'eyeLookUpLeft', 'eyeLookUpRight', 'eyeLookDownLeft', 'eyeLookDownRight',
  'eyeLookInLeft', 'eyeLookInRight', 'eyeLookOutLeft', 'eyeLookOutRight',
  'eyeWideLeft', 'eyeWideRight', 'eyeSquintLeft', 'eyeSquintRight',
  'jawOpen', 'mouthFunnel', 'mouthPucker',
  'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft', 'mouthStretchRight', 'mouthLowerDownLeft', 'mouthLowerDownRight',
  'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight',
  'noseSneerLeft', 'noseSneerRight',
] as const;

/** 目線の最大の角度(度)。ブレンドシェイプ 1.0 = この角度 */
export const GAZE_RANGE = { yaw: 35, pitch: 25 };
/** 眉の感情(surprised / angry)の最大値。1.0 にすると顔が崩れるアバターが多い */
export const EMOTION_MAX = 0.6;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const remap = (v: number, lo: number, hi: number) => clamp01((v - lo) / (hi - lo));

/** 名前の Left / Right を入れ替える(鏡写し) */
export function mirrorBlend(b: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(b)) out[k.endsWith('Left') ? `${k.slice(0, -4)}Right` : k.endsWith('Right') ? `${k.slice(0, -5)}Left` : k] = v;
  return out;
}

/** Face Landmarker の結果(全ブレンドシェイプ)から、使うものだけを小数 3 桁で取り出す */
export function pickBlend(all: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of BLEND_USED) out[k] = Math.round((all[k] ?? 0) * 1000) / 1000;
  return out;
}

/** ブレンドシェイプ → 表情の値(平滑化・保持の前の、瞬間の変換) */
export function mapExpressions(raw: Record<string, number>): Record<ExpressionKey, number> {
  const b = BLEND_LEFT_IS_PERSONS_LEFT ? raw : mirrorBlend(raw);
  const g = (k: string) => b[k] ?? 0;
  const avg = (k: string) => (g(`${k}Left`) + g(`${k}Right`)) / 2;

  // まばたき: 閉じていない目の値 0.2〜0.7 を 0〜1 に伸ばす。両目の共通部分が blink、片目だけの分が blinkLeft / blinkRight
  const bl = remap(g('eyeBlinkLeft'), 0.2, 0.7);
  const br = remap(g('eyeBlinkRight'), 0.2, 0.7);
  const blink = Math.min(bl, br);

  // 口: 開き(jawOpen)と、丸め(funnel / pucker)・横広がり(smile / stretch)の組み合わせで母音にする
  const jaw = g('jawOpen');
  const open = remap(jaw, 0.05, 0.6);
  const rounded = remap(Math.max(g('mouthFunnel'), g('mouthPucker')), 0.1, 0.7);
  const wide = remap(Math.max(avg('mouthSmile'), avg('mouthStretch')), 0.15, 0.7);
  const openS = Math.min(1, open * 1.5);
  const gate = clamp01(jaw / 0.08); // 口を閉じた笑顔で ee / ih が出ないようにする
  const mouth = {
    aa: open * (1 - rounded) * (1 - 0.5 * wide),
    oh: rounded * openS,
    ou: rounded * (1 - openS),
    ee: wide * (1 - Math.min(1, open * 2.5)) * gate,
    ih: wide * Math.min(1, open * 2.5) * (1 - open) * gate,
  };
  const sum = mouth.aa + mouth.oh + mouth.ou + mouth.ee + mouth.ih;
  const norm = sum > 1 ? 1 / sum : 1; // 口の表情は互いに打ち消し合うので、合計 1 以下にそろえる

  // 視線: 本人の左を見る = 左目は外(Out)・右目は内(In)。まばたきで目が閉じていくと LookDown が上がるので、目の開き具合を掛ける
  const eyeOpen = 1 - Math.max(bl, br);
  const left = (g('eyeLookOutLeft') + g('eyeLookInRight')) / 2;
  const right = (g('eyeLookInLeft') + g('eyeLookOutRight')) / 2;
  const lookYaw = (left - right) * GAZE_RANGE.yaw * eyeOpen;
  const lookPitch = (avg('eyeLookDown') - avg('eyeLookUp')) * GAZE_RANGE.pitch * eyeOpen;

  // 眉・目まわり: VRM に眉だけのプリセットはないので、驚き・怒りで表す
  const surprise = remap(0.4 * g('browInnerUp') + 0.3 * avg('browOuterUp') + 0.3 * avg('eyeWide'), 0.25, 0.8);
  const anger = remap(0.5 * avg('browDown') + 0.25 * avg('eyeSquint') + 0.25 * avg('noseSneer'), 0.25, 0.75);

  return {
    blink,
    blinkLeft: bl - blink,
    blinkRight: br - blink,
    aa: mouth.aa * norm,
    ih: mouth.ih * norm,
    ou: mouth.ou * norm,
    ee: mouth.ee * norm,
    oh: mouth.oh * norm,
    surprised: surprise * (1 - anger) * EMOTION_MAX,
    angry: anger * (1 - surprise) * EMOTION_MAX,
    lookYaw,
    lookPitch,
  };
}

/** 顔が見えなくなってから、直前の表情を保つ秒数と、そのあと無表情に戻す秒数 */
export const FACE_HOLD_SECONDS = 0.3;
export const FACE_FADE_SECONDS = 0.5;

/**
 * 平滑化(One Euro Filter)の固定値。「補正」欄の平滑化の強さには連動させない。
 * まばたきは 0.1〜0.2 秒しかないので、ほとんど平滑化しない(30 fps の 0.15 秒のまばたきで blink が 0.8 以上に届く)。
 */
const FILTER_PARAMS = {
  blink: { minCutoff: 10, beta: 2 },
  gaze: { minCutoff: 2, beta: 0.5 },
  mouth: { minCutoff: 3, beta: 1 },
  other: { minCutoff: 1.5, beta: 0.5 },
};
const groupOf = (name: string) =>
  name.startsWith('eyeBlink') ? 'blink' : name.startsWith('eyeLook') ? 'gaze' : name.startsWith('jaw') || name.startsWith('mouth') ? 'mouth' : 'other';

/** 時刻順に顔を 1 コマずつ受け取り、平滑化・保持・無表情へのフェードをかけた表情を返す */
export class ExpressionState {
  private filters = new Map<string, OneEuroFilter>();
  private last: Record<string, number> | null = null;
  private lastSeen = -Infinity;

  reset() {
    this.filters.clear();
    this.last = null;
    this.lastSeen = -Infinity;
  }

  /** 一度も顔が映っていないときは null */
  update(t: number, face: FaceObservation | undefined): Record<ExpressionKey, number> | null {
    if (face) {
      // 長く途切れたあとの最初の 1 コマは、古い値に引きずられないよう、フィルターを作り直す
      if (t - this.lastSeen > FACE_HOLD_SECONDS + FACE_FADE_SECONDS) this.filters.clear();
      const filtered: Record<string, number> = {};
      for (const k of BLEND_USED) {
        let f = this.filters.get(k);
        if (!f) this.filters.set(k, (f = new OneEuroFilter(FILTER_PARAMS[groupOf(k)].minCutoff, FILTER_PARAMS[groupOf(k)].beta)));
        filtered[k] = f.filter(face.blend[k] ?? 0, t);
      }
      this.last = filtered;
      this.lastSeen = t;
    }
    if (!this.last) return null;
    const age = t - this.lastSeen;
    const fade = age <= FACE_HOLD_SECONDS ? 1 : clamp01(1 - (age - FACE_HOLD_SECONDS) / FACE_FADE_SECONDS);
    const m = mapExpressions(this.last);
    for (const k of EXPRESSION_KEYS) m[k] *= fade;
    return m;
  }
}
