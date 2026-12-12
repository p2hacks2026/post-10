// 後ろ向き判定の調査(段階 1): 生データのフレームごとに「正面か後ろ向きか」の手がかりを計算する。
// 判定そのものはまだ作らない。どの手がかりが後ろ向きの区間を示すかを、実際の動画で見るための計算だけ。
// 入力は鏡写し(mirrorFrame)をかける前の生データ。
import { LM, MIRROR_PAIRS } from '../pose/landmarks';
import { mirrorHandFace } from './handFace';
import type { Landmark, RawFrame } from '../types';

export interface FacingCue {
  t: number;
  /**
   * 体の向き(ヨー、度)。ラベル上の右肩 → 左肩のベクトル(world の x, z)の向きを、腰も同じに求めて平均したもの。
   * 0 = ラベルどおり正面(左肩が画面の右)、+ = 左肩が奥へ動く向き。±180 で折り返す
   */
  yaw: number | null;
  yawShoulder: number | null;
  yawHip: number | null;
  /** 前のコマからのヨーの変化(度、-180〜180)。最初のコマ・どちらかが測れないコマは 0 */
  dYaw: number;
  /** 鼻・両目・口の visibility の平均 */
  faceVis: number;
  /** 両耳の visibility の平均 */
  earVis: number;
  /** Face Landmarker が顔を見つけたか。この録画に顔の観測が 1 コマもなければ null(「顔」をオンにしていない) */
  faceFound: boolean | null;
  /** 体のラベルで左・右の手首にある手を、Hand Landmarker 自身が左・右のどちらと判定したか(手がなければ null)。正面では体のラベルと同じ側になる */
  handedL: 'Left' | 'Right' | null;
  handedR: 'Left' | 'Right' | null;
  /** つま先 − かかとの world z(m)。負 = つま先のほうがカメラに近い(正面向きの足) */
  toeHeelL: number;
  toeHeelR: number;
  toeHeel: number;
}

const FACE_POINTS = [LM.nose, LM.leftEye, LM.rightEye, LM.mouthLeft, LM.mouthRight];
const EAR_POINTS = [LM.leftEar, LM.rightEar];

const deg = (rad: number) => (rad * 180) / Math.PI;
/** -180〜180 に畳む */
export const wrapDeg = (d: number) => d - 360 * Math.round(d / 360);
const mean = (pts: Landmark[], ids: number[]) => ids.reduce((s, i) => s + (pts[i].visibility ?? 0), 0) / ids.length;

/** 右 → 左のベクトル(x, z)の単位ベクトル。短すぎる(2 点が重なっている)ときは null */
function lateral(world: Landmark[], right: number, left: number): [number, number] | null {
  const x = world[left].x - world[right].x;
  const z = world[left].z - world[right].z;
  const n = Math.hypot(x, z);
  return n < 1e-6 ? null : [x / n, z / n];
}

const yawOf = (v: [number, number] | null) => (v ? deg(Math.atan2(v[1], v[0])) : null);

export function facingCues(frames: RawFrame[]): FacingCue[] {
  const hasFace = frames.some((f) => f.face !== undefined);
  let prev: number | null = null;
  return frames.map((f) => {
    const sh = lateral(f.world, LM.rightShoulder, LM.leftShoulder);
    const hip = lateral(f.world, LM.rightHip, LM.leftHip);
    const both = sh && hip ? ([sh[0] + hip[0], sh[1] + hip[1]] as [number, number]) : (sh ?? hip);
    const yaw = both && Math.hypot(both[0], both[1]) > 1e-6 ? yawOf(both) : null;
    const dYaw = yaw !== null && prev !== null ? wrapDeg(yaw - prev) : 0;
    if (yaw !== null) prev = yaw;
    const toeHeelL = f.world[LM.leftFootIndex].z - f.world[LM.leftHeel].z;
    const toeHeelR = f.world[LM.rightFootIndex].z - f.world[LM.rightHeel].z;
    return {
      t: f.t,
      yaw,
      yawShoulder: yawOf(sh),
      yawHip: yawOf(hip),
      dYaw,
      faceVis: mean(f.image, FACE_POINTS),
      earVis: mean(f.image, EAR_POINTS),
      faceFound: hasFace ? f.face !== undefined : null,
      handedL: f.hands?.left?.handed ?? null,
      handedR: f.hands?.right?.handed ?? null,
      toeHeelL,
      toeHeelR,
      toeHeel: (toeHeelL + toeHeelR) / 2,
    };
  });
}

// ---------- 手がかりごとの「後ろ向きと言えるか」(段階 1 の仮の見方。閾値は決まっていない) ----------

export type CueName = 'yaw' | 'faceVis' | 'faceFound' | 'hand' | 'toeHeel';
export const CUE_LABELS: Record<CueName, string> = {
  yaw: '体の向き |ヨー| > 90°',
  faceVis: '顔の visibility < 0.5',
  faceFound: 'Face Landmarker が顔を見つけない',
  hand: '手のラベルが正面の想定と逆',
  toeHeel: 'つま先がかかとより奥',
};

/**
 * 手がかりごとに「後ろ向き寄り」か。判定できない(手がない・顔をオンにしていない)ときは null。
 * 手: 正面では、体のラベルの左手首の手に 'Left'、右手首の手に 'Right' が付く(実測)。逆なら後ろ向き寄り
 */
export function cueVotes(c: FacingCue): Record<CueName, boolean | null> {
  const wrong = [c.handedL === null ? null : c.handedL === 'Right', c.handedR === null ? null : c.handedR === 'Left'].filter((v): v is boolean => v !== null);
  return {
    yaw: c.yaw === null ? null : Math.abs(c.yaw) > 90,
    faceVis: c.faceVis < 0.5,
    faceFound: c.faceFound === null ? null : !c.faceFound,
    hand: wrong.length === 0 ? null : wrong.some((v) => v),
    toeHeel: c.toeHeel > 0,
  };
}

export interface CueScore {
  /** 後ろ向きの区間のコマ数のうち、「後ろ向き寄り」と出た数 / 出なかった数 / 判定できなかった数 */
  backHit: number;
  backMiss: number;
  backNone: number;
  /** 正面の区間のコマ数のうち、「後ろ向き寄り」と出た数(誤検出)/ 出なかった数 / 判定できなかった数 */
  frontFalse: number;
  frontOk: number;
  frontNone: number;
}

/** 「2.0-5.5, 9-12」のような秒の範囲の文字列を読む。読めない部分は捨てる */
export function parseRanges(text: string): [number, number][] {
  const out: [number, number][] = [];
  for (const part of text.split(/[,、\s]+/)) {
    const m = /^(\d+(?:\.\d+)?)\s*[-~〜]\s*(\d+(?:\.\d+)?)$/.exec(part);
    if (m && Number(m[1]) < Number(m[2])) out.push([Number(m[1]), Number(m[2])]);
  }
  return out;
}

/** 正解の後ろ向きの区間(秒)に対して、手がかりごとの当たり・外れを数える */
export function scoreCues(cues: FacingCue[], backRanges: [number, number][]): Record<CueName, CueScore> {
  const zero = (): CueScore => ({ backHit: 0, backMiss: 0, backNone: 0, frontFalse: 0, frontOk: 0, frontNone: 0 });
  const out = { yaw: zero(), faceVis: zero(), faceFound: zero(), hand: zero(), toeHeel: zero() };
  for (const c of cues) {
    const back = backRanges.some(([a, b]) => c.t >= a && c.t < b);
    const votes = cueVotes(c);
    for (const k of Object.keys(out) as CueName[]) {
      const v = votes[k];
      const s = out[k];
      if (back) v === null ? s.backNone++ : v ? s.backHit++ : s.backMiss++;
      else v === null ? s.frontNone++ : v ? s.frontFalse++ : s.frontOk++;
    }
  }
  return out;
}

/** ヨーが |変化| > threshold 度で跳んだ時刻(区間の境目の目印) */
export function yawJumps(cues: FacingCue[], threshold = 90): number[] {
  return cues.filter((c) => Math.abs(c.dYaw) > threshold).map((c) => c.t);
}

export function cuesToCsv(cues: FacingCue[]): string {
  const f = (v: number | string | boolean | null, d = 4) => (v === null ? '' : typeof v === 'number' ? v.toFixed(d) : String(v));
  const head = 't,yaw,yawShoulder,yawHip,dYaw,jump90,faceVis,earVis,faceFound,handedL,handedR,toeHeelL,toeHeelR,toeHeel';
  const rows = cues.map((c) =>
    [f(c.t, 3), f(c.yaw, 1), f(c.yawShoulder, 1), f(c.yawHip, 1), f(c.dYaw, 1), Math.abs(c.dYaw) > 90 ? 1 : 0, f(c.faceVis, 3), f(c.earVis, 3), f(c.faceFound), f(c.handedL), f(c.handedR), f(c.toeHeelL), f(c.toeHeelR), f(c.toeHeel)].join(','),
  );
  return [head, ...rows].join('\n');
}

// ---------- 後ろ向きの判定(段階 2。録画・解析済みのデータだけ。前後のコマを使う) ----------

/**
 * 判定の定数。ダンス動画 1 本(819 コマ。後ろ向きの正解区間 10.6-12.2 秒・23.8-24.6 秒)の調査と、補正した結果の確認で決めた。
 * - 顔: 後ろ向きでは Face Landmarker が顔を見つけない(見つけた割合 0%)が、正面でも 10% は見つからない(横向き・ジャンプ)。
 *   なので「顔が見つからない」だけでは入らない。
 * - 手: 体のラベルの右手首の手は、後ろ向きで 93% が逆・正面で 86% が正しい。左手首は 67% / 65% と弱いので、左右の平均で見る。
 * - 前後 0.25 秒の窓の平均で「顔が見つからない割合 > 0.5」かつ「手のスコアの平均 < 0」を入る条件にすると、
 *   正面の誤検出 0 コマ・後ろ向きのコマの 85% を検出できた(10.63-12.27 秒、23.87-24.37 秒)。
 * - 出る条件は別にして(ヒステリシス)、窓の揺れで切り替わりを繰り返さないようにする。
 * - 横を通ること: 本物の後ろ向きに入る前は、体が横を通る(生のヨーの絶対値の最大が 98° と 131°)。ジャンプで手の判定が一瞬逆になった
 *   誤検出の前は 24° だった。入る時点の前 sidewaysSeconds 秒に 60° 以上あることを入る条件に加える。
 * - 反転するコマ: 左右が入れ替わっているときは、生のヨーが必ず 90° 未満に折り返す。90° 以上のコマは MediaPipe が正しく出しているので反転しない。
 * - 区間の両端: 90° では反転あり・なしの向きがほぼ一致するので、区間の外側 extendSeconds 秒以内で 90° にいちばん近いコマまで広げる。
 * - ヨー・顔の visibility・つま先とかかとは、後ろ向きかどうかの判定には使えなかった(ヨーは入る条件の「横を通ったか」と、反転するコマの選別だけに使う)。
 */
export const BACK_FACING = {
  /** 窓の前後の幅(秒) */
  windowSec: 0.25,
  /** 窓の中で顔が見つからない割合が、これを超えると入る候補 / これ未満になると出る */
  faceMissEnter: 0.5,
  faceMissExit: 0.3,
  /** 窓の中の手のスコアの平均(左右それぞれ 正しい +1 / 逆 -1 のコマ平均)が、これ未満だと入る / これを超えると出る */
  handEnter: 0,
  handExit: 0.3,
  /** 入る時点の前この秒数のうちに、生のヨーの絶対値がこの角度(度)以上になっていること */
  sidewaysSeconds: 0.6,
  sidewaysDeg: 60,
  /** 反転するのは、区間の中で生のヨーの絶対値がこの角度(度)未満のコマだけ */
  flipBelowDeg: 90,
  /** 区間の両端を広げる最大の幅(秒)。その中で生のヨーの絶対値が 90° にいちばん近いコマまで */
  extendSeconds: 0.4,
  /** これより短い区間は捨てる(秒) */
  minSeconds: 0.2,
};

/** そのコマの手のスコア(体のラベルの左右それぞれ 正しい +1 / 逆 -1 の平均)。手の判定がなければ null */
function handScore(f: RawFrame): number | null {
  const v: number[] = [];
  if (f.hands?.left?.handed) v.push(f.hands.left.handed === 'Left' ? 1 : -1);
  if (f.hands?.right?.handed) v.push(f.hands.right.handed === 'Right' ? 1 : -1);
  return v.length === 0 ? null : v.reduce((a, b) => a + b, 0) / v.length;
}

/** コマごとの補正のしかた: 0 = 何もしない、1 = 後ろ向きの区間(頭の後ろの手の補正だけやめる)、2 = 区間の中で、左右と z を反転する */
export type BackMode = 0 | 1 | 2;

export interface BackFacingResult {
  /** 判定できたか。顔の観測か手のラベルが録画に 1 コマもなければ false(「手」「顔」をオンにして取ったデータが必要) */
  usable: boolean;
  /** コマごとの補正のしかた */
  mode: BackMode[];
  /** 後ろ向きの区間(秒 [開始, 終了))。両端を広げたあと */
  ranges: [number, number][];
}

/** 鏡写しをかけたあとのフレーム列から、後ろ向きのコマを決める(前後のコマを使う) */
export function detectBackFacing(frames: RawFrame[]): BackFacingResult {
  const n = frames.length;
  const mode = new Array<BackMode>(n).fill(0);
  const hasFace = frames.some((f) => f.face !== undefined);
  const hasHand = frames.some((f) => f.hands?.left?.handed || f.hands?.right?.handed);
  if (n === 0 || !hasFace || !hasHand) return { usable: false, mode, ranges: [] };

  const C = BACK_FACING;
  const yaw = facingCues(frames).map((c) => c.yaw);
  const absYaw = (i: number) => (yaw[i] === null ? null : Math.abs(yaw[i]!));
  /** 入る時点(コマ i)の前 sidewaysSeconds 秒に、体が横を通ったか */
  const passedSideways = (i: number) => {
    for (let j = i; j >= 0 && frames[j].t >= frames[i].t - C.sidewaysSeconds; j--) {
      const a = absYaw(j);
      if (a !== null && a >= C.sidewaysDeg) return true;
    }
    return false;
  };

  // 窓の中の合計を、累積和で求める
  const missPre = [0];
  const handPre = [0];
  const handCnt = [0];
  for (const f of frames) {
    const sc = handScore(f);
    missPre.push(missPre.at(-1)! + (f.face === undefined ? 1 : 0));
    handPre.push(handPre.at(-1)! + (sc ?? 0));
    handCnt.push(handCnt.at(-1)! + (sc === null ? 0 : 1));
  }
  const back = new Array<boolean>(n).fill(false);
  let lo = 0;
  let hi = 0; // 窓は [lo, hi)
  let state = false;
  for (let i = 0; i < n; i++) {
    while (frames[lo].t < frames[i].t - C.windowSec) lo++;
    while (hi < n && frames[hi].t <= frames[i].t + C.windowSec) hi++;
    const missRatio = (missPre[hi] - missPre[lo]) / (hi - lo);
    const hands = handCnt[hi] - handCnt[lo];
    const handMean = hands === 0 ? null : (handPre[hi] - handPre[lo]) / hands;
    if (!state) {
      // 手の判定がないコマが続くとき(handMean = null)は入らない: 顔が見つからないだけでは後ろ向きにしない。横を通っていないときも入らない
      if (missRatio > C.faceMissEnter && handMean !== null && handMean < C.handEnter && passedSideways(i)) state = true;
    } else if (missRatio < C.faceMissExit || (handMean !== null && handMean > C.handExit)) {
      // 顔が見つかれば、手が見えなくても出る(後ろ向きでは顔を見つけないので、正面に戻った印)。手の判定がないときは、手では出ない
      state = false;
    }
    back[i] = state;
  }

  // 短い区間を捨て、残った区間の両端を、外側 extendSeconds 秒以内で生のヨーの絶対値が 90° にいちばん近いコマまで広げる
  const dt = n > 1 ? (frames[n - 1].t - frames[0].t) / (n - 1) : 0;
  const closest90 = (from: number, step: 1 | -1) => {
    let best = from;
    let bestD = Infinity;
    for (let k = from; k >= 0 && k < n && Math.abs(frames[k].t - frames[from].t) <= C.extendSeconds; k += step) {
      const a = absYaw(k);
      if (a !== null && Math.abs(a - 90) < bestD) [best, bestD] = [k, Math.abs(a - 90)];
    }
    return best;
  };
  const inRange = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; ) {
    if (!back[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && back[j]) j++;
    if (frames[j - 1].t + dt - frames[i].t >= C.minSeconds) {
      for (let k = closest90(i, -1); k <= closest90(j - 1, 1); k++) inRange[k] = true;
    }
    i = j;
  }

  const ranges: [number, number][] = [];
  for (let i = 0; i < n; ) {
    if (!inRange[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && inRange[j]) j++;
    ranges.push([frames[i].t, frames[j - 1].t + dt]);
    i = j;
  }
  for (let i = 0; i < n; i++) {
    if (!inRange[i]) continue;
    const a = absYaw(i);
    mode[i] = a !== null && a < C.flipBelowDeg ? 2 : 1;
  }
  return { usable: true, mode, ranges };
}

/**
 * 後ろ向きのコマの補正: MediaPipe は後ろ向きの人を正面向きと思い込み、左右のラベルと world の z を一緒に間違える。
 * 左右のラベルを入れ替え(手・顔の観測も。ただし画像は鏡写しにしないので x は反転しない)、world と image の z を腰を基準に反転する。
 * 画面上の位置(image の x, y)は変えない
 */
export function correctBackFrame(frame: RawFrame): RawFrame {
  const fix = (pts: Landmark[]) => {
    const out = pts.slice();
    for (const [a, b] of MIRROR_PAIRS) {
      const tmp = out[a];
      out[a] = out[b];
      out[b] = tmp;
    }
    const zc = (out[LM.leftHip].z + out[LM.rightHip].z) / 2;
    return out.map((p) => ({ ...p, z: 2 * zc - p.z }));
  };
  return { ...frame, image: fix(frame.image), world: fix(frame.world), ...mirrorHandFace(frame, false) };
}
