// ボーン当てはめ(F4)・ルート移動(F5)・奥行き推定(仕様書の「奥行き推定」節)
//
// 座標の約束:
//   MediaPipe world: x = 画面右、y = 下、z = カメラから遠ざかる向き(m、腰の中点が原点)
//   アバター空間(VRM 1.0 正規化ボーン): x = 本人の左、y = 上、z = 正面(カメラ側)
//   カメラに向かって立った人の左肩は画面の右に映るので、 A = (x, -y, -z) で変換できる。
//
// 回転はすべて「T ポーズを 0 とした、親ボーンに対するローカル回転」。

import { Matrix4, Quaternion, Vector3 } from 'three';
import { LM, LANDMARK_COUNT, MIRROR_PAIRS } from '../pose/landmarks';
import { OneEuroFilter, VectorFilter } from '../pose/oneEuro';
import { blendExpressions, blendFingers, HandFaceState, mirrorHandFace, type HandSolved } from './handFace';
import { splitTwist } from './fingers';
import { correctBackFrame, detectBackFacing, type BackMode } from './facing';
import type {
  Calibration,
  Landmark,
  MotionFrame,
  Quat,
  RawFrame,
  SolverOptions,
  Vec3,
  VrmBoneName,
} from '../types';

const X = new Vector3(1, 0, 0);
const NEG_X = new Vector3(-1, 0, 0);
const NEG_Y = new Vector3(0, -1, 0);
const Z = new Vector3(0, 0, 1);
const IDENTITY = new Quaternion();

/** 見えていないとみなす visibility の閾値 */
const VISIBILITY_MIN = 0.35;
/** 奥行きの1フレームあたりの最大変化(m)。30fps で約 3.6 m/s まで追従する */
const MAX_DEPTH_STEP = 0.12;
/** キャリブレーションしていないときの腰の高さ(m) */
export const DEFAULT_HIP_HEIGHT = 0.9;

// ---------- 小さな道具 ----------

const toAvatar = (p: Landmark) => new Vector3(p.x, -p.y, -p.z);
const mid = (a: Vector3, b: Vector3) => a.clone().add(b).multiplyScalar(0.5);
const q2a = (q: Quaternion): Quat => [q.x, q.y, q.z, q.w];

/** 3本の直交軸からワールド回転を作る(x, y は正規直交化する) */
function basisQuat(xAxis: Vector3, upHint: Vector3): Quaternion {
  const x = xAxis.clone().normalize();
  const y = upHint.clone().sub(x.clone().multiplyScalar(upHint.dot(x))).normalize();
  const z = new Vector3().crossVectors(x, y);
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * 2 本のボーン(上腕+前腕、太もも+すね)のうち、根元側のワールド回転を求める。
 * 曲がっているときは「肘・膝が蝶番として曲がる面」から骨のねじれまで決め、
 * まっすぐに近いときは最小回転(ねじれなし)に滑らかに切り替える。
 */
export function limbRootWorld(
  parentWorld: Quaternion,
  restDir: Vector3,
  upper: Vector3,
  lower: Vector3,
  kind: 'leftArm' | 'rightArm' | 'leg',
): Quaternion {
  const u = upper.clone().normalize();
  const l = lower.clone().normalize();
  // 最小回転: 親の座標系で rest 方向 → 現在の方向
  const localDir = u.clone().applyQuaternion(parentWorld.clone().invert());
  const minimal = parentWorld.clone().multiply(new Quaternion().setFromUnitVectors(restDir, localDir));

  const n = new Vector3().crossVectors(u, l); // 曲げの法線
  const bend = n.length(); // sin(曲げ角)
  if (bend < 0.1) return minimal;

  let hinge: Quaternion;
  if (kind === 'leftArm') {
    // T ポーズの左腕: 骨軸 +X、肘を曲げると前腕が +Z へ → 法線 = -Y
    hinge = basisQuat(u, n.clone().negate());
  } else if (kind === 'rightArm') {
    // 右腕: 骨軸 -X、前腕が +Z へ → 法線 = +Y
    hinge = basisQuat(u.clone().negate(), n);
  } else {
    // 脚: 骨軸 -Y、すねが -Z へ → 法線 = +X
    hinge = basisQuat(n, u.clone().negate());
  }
  // 上の hinge は、骨が標準の軸(腕は ±X、脚は -Y)を向いた休め姿勢が前提。休め姿勢の向き(restDir)がずれているモデルでは、
  // 先に restDir を標準の軸へ回してから掛けて、骨が必ず u を向くようにする(標準なら恒等で、結果は変わらない)
  const axis = kind === 'leg' ? NEG_Y : kind === 'leftArm' ? X : NEG_X;
  hinge.multiply(new Quaternion().setFromUnitVectors(restDir, axis));
  const w = smoothstep(0.1, 0.35, bend);
  return minimal.slerp(hinge, w);
}

/** 子ボーンのローカル回転: 親ワールドから見た rest 方向 → 現在の方向 */
export function childLocal(parentWorld: Quaternion, restDir: Vector3, dir: Vector3): Quaternion {
  const local = dir.clone().normalize().applyQuaternion(parentWorld.clone().invert());
  return new Quaternion().setFromUnitVectors(restDir, local);
}

const half = (q: Quaternion) => IDENTITY.clone().slerp(q, 0.5);

/** 頭のワールド回転(耳の左右・鼻の前後から) */
function headWorld(a: Vector3[]): Quaternion {
  const earL = a[LM.leftEar];
  const earR = a[LM.rightEar];
  const xAxis = earL.clone().sub(earR);
  const forward = a[LM.nose].clone().sub(mid(earL, earR));
  const up = new Vector3().crossVectors(forward, xAxis); // forward × x = 上
  return basisQuat(xAxis, up);
}

/** 平均クォータニオン(向きをそろえてから足して正規化) */
export function averageQuat(qs: Quaternion[]): Quaternion {
  if (qs.length === 0) return new Quaternion();
  const ref = qs[0];
  const acc = new Quaternion(0, 0, 0, 0);
  for (const q of qs) {
    const s = ref.dot(q) < 0 ? -1 : 1;
    acc.set(acc.x + s * q.x, acc.y + s * q.y, acc.z + s * q.z, acc.w + s * q.w);
  }
  return acc.normalize();
}

// ---------- 入力の前処理 ----------

/** 鏡写し: 左右の点を入れ替え、x を反転する */
export function mirrorFrame(frame: RawFrame): RawFrame {
  const swap = (pts: Landmark[], flip: (p: Landmark) => Landmark) => {
    const out = pts.map(flip);
    for (const [a, b] of MIRROR_PAIRS) {
      const tmp = out[a];
      out[a] = out[b];
      out[b] = tmp;
    }
    return out;
  };
  return {
    ...frame,
    image: swap(frame.image, (p) => ({ ...p, x: 1 - p.x })),
    world: swap(frame.world, (p) => ({ ...p, x: -p.x })),
    ...mirrorHandFace(frame),
  };
}

/** 頭の後ろの手を補正しているか(左右それぞれ。ちらつき防止のヒステリシスで前のフレームの結果を持つ) */
export interface HandsBehindHeadState {
  left: boolean;
  right: boolean;
}

// 以下の値は、実際の動画(1920x1080・30fps。頭の後ろで手を組む場面と、胸〜顔の前で親指を立てる場面。最初の 14 秒・420 コマ)で測ったもの。

/**
 * 顔(鼻・両目)が見えているとみなす visibility の平均。
 * 測定では、後ろを向いたコマも含めて全コマ 1.00 だったので、頭の後ろの手と顔の前の手の区別の決め手にはならない。
 * 顔が手で隠れて visibility が下がったときの保険として残している。
 */
const FACE_VISIBLE_MIN = 0.6;
/**
 * 手(手首と指の中点)が頭の範囲に入る・出る距離(耳幅の何倍か)。
 * 頭の後ろで組んだ手は、画面上で耳の中点から耳幅 × 0.8〜1.2 の位置に来る(× 0.9 以内では 43% しか拾えなかった)。
 */
const HAND_ENTER_EARS = 1.5;
const HAND_EXIT_EARS = 1.8;
/**
 * 手首の visibility が、これ未満なら入る・これ以上なら出る。頭の後ろの手は中央値 0.69(90% 点 0.83)、
 * 胸〜顔の前の手は中央値 0.96(10% 点 0.90)で、手首が頭に隠れているかどうかはここで区別できる。
 */
const WRIST_HIDDEN_BELOW = 0.88;
const WRIST_SHOWN_FROM = 0.93;
/** 耳の画面上の間隔(px)がこれ未満(真横を向いて耳が重なった)のときは判定しない。距離 / 耳幅 が大きく振れて誤動作するため */
const EAR_PIXELS_MIN = 15;
/**
 * 補正した手首は、耳の z より「耳と耳の距離(world)× これ」だけ後ろに置く。
 * 耳は頭の前後の真ん中で、後頭部はそこから約 10 cm 後ろ。耳幅 14 cm の 0.85 倍 = 約 12 cm で後頭部の外側になる
 * (固定の 5 cm では、書き出した FBX で手首が頭の中心とほぼ同じ深さに埋まった)。
 * 体格や推定の大きさに合わせるため、固定値ではなく耳幅に比例させる。
 */
const BEHIND_EAR_RATIO = 0.85;

/**
 * 頭の後ろで組んだ手が、顔の前にあると推定される問題の補正。
 * 手首が頭に隠れて見えないとき、MediaPipe は「手は体の前にある」という傾向で手の奥行きを推測してしまう。
 * 手が画面上で頭の近く(肩の線より上)にあり、手首の visibility が低い(頭に隠れて見えにくい)のに、
 * 手首の z が耳より手前と推定されているときは、手は頭の後ろにあるとみなして、手の奥行き(world の z)だけを耳より後ろへ動かす。
 * 画面上の位置(x, y)は信頼できるので変えない。平滑化の前に直すのは、直した値も含めて滑らかにするため。
 */
export function fixHandsBehindHead(frame: RawFrame, state: HandsBehindHeadState): RawFrame {
  const { image, world } = frame;
  const vis = (i: number) => image[i]?.visibility ?? world[i]?.visibility ?? 1;
  // 画面の縦横比が違うので、距離はピクセルで測る
  const px = (i: number) => ({ x: image[i].x * frame.width, y: image[i].y * frame.height });
  const earL = px(LM.leftEar);
  const earR = px(LM.rightEar);
  const earPixels = Math.hypot(earL.x - earR.x, earL.y - earR.y);
  // 顔が見えないとき(手で覆った)・耳が重なっているとき(真横)は、判定できないので補正しない
  if ((vis(LM.nose) + vis(LM.leftEye) + vis(LM.rightEye)) / 3 < FACE_VISIBLE_MIN || earPixels < EAR_PIXELS_MIN) {
    state.left = state.right = false;
    return frame;
  }
  const center = { x: (earL.x + earR.x) / 2, y: (earL.y + earR.y) / 2 };
  const earZ = (world[LM.leftEar].z + world[LM.rightEar].z) / 2;
  const earWorld = Math.hypot(
    world[LM.leftEar].x - world[LM.rightEar].x,
    world[LM.leftEar].y - world[LM.rightEar].y,
    world[LM.leftEar].z - world[LM.rightEar].z,
  );
  // 左右の肩を結んだ線の、手と同じ x での y(画面座標。小さいほど上)。胸の前の手を外すために使う
  const shL = px(LM.leftShoulder);
  const shR = px(LM.rightShoulder);
  const shoulderY = (x: number) => (Math.abs(shR.x - shL.x) < 1 ? (shL.y + shR.y) / 2 : shL.y + ((x - shL.x) * (shR.y - shL.y)) / (shR.x - shL.x));

  let out: Landmark[] | null = null;
  for (const side of ['left', 'right'] as const) {
    const L = side === 'left';
    const wrist = L ? LM.leftWrist : LM.rightWrist;
    const hand = [wrist, ...(L ? [LM.leftIndex, LM.leftPinky] : [LM.rightIndex, LM.rightPinky]).filter((i) => vis(i) >= VISIBILITY_MIN)];
    // 手首と、見えている人差し指・小指の付け根の真ん中
    const pts = hand.map(px);
    const hx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const hy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    const dist = Math.hypot(hx - center.x, hy - center.y);
    const aboveShoulders = hy < shoulderY(hx);
    if (state[side]) {
      if (dist > earPixels * HAND_EXIT_EARS || !aboveShoulders || vis(wrist) >= WRIST_SHOWN_FROM) state[side] = false;
    } else if (dist <= earPixels * HAND_ENTER_EARS && aboveShoulders && vis(wrist) < WRIST_HIDDEN_BELOW && world[wrist].z < earZ) {
      // z は大きいほどカメラから遠い。耳より手前(小さい)の手首だけが、誤りの疑いがある
      state[side] = true;
    }
    if (!state[side]) continue;
    out ??= world.slice();
    const fingers = L ? [LM.leftIndex, LM.leftPinky, LM.leftThumb] : [LM.rightIndex, LM.rightPinky, LM.rightThumb];
    for (const i of [wrist, ...fingers]) out[i] = { ...out[i], z: Math.max(out[i].z, earZ + earWorld * BEHIND_EAR_RATIO) };
  }
  return out ? { ...frame, world: out } : frame;
}

/** 胴体長(ピクセル、前後の傾きを補正したもの)と腰の画面位置 */
export function measureTorso(frame: RawFrame) {
  const im = frame.image;
  const sh = { x: (im[LM.leftShoulder].x + im[LM.rightShoulder].x) / 2, y: (im[LM.leftShoulder].y + im[LM.rightShoulder].y) / 2 };
  const hp = { x: (im[LM.leftHip].x + im[LM.rightHip].x) / 2, y: (im[LM.leftHip].y + im[LM.rightHip].y) / 2 };
  const pixels = Math.hypot((sh.x - hp.x) * frame.width, (sh.y - hp.y) * frame.height);

  // world landmarks の胴体ベクトルから、画面に対する前後の傾き θ を求める
  const w = frame.world;
  const tx = (w[LM.leftShoulder].x + w[LM.rightShoulder].x - w[LM.leftHip].x - w[LM.rightHip].x) / 2;
  const ty = (w[LM.leftShoulder].y + w[LM.rightShoulder].y - w[LM.leftHip].y - w[LM.rightHip].y) / 2;
  const tz = (w[LM.leftShoulder].z + w[LM.rightShoulder].z - w[LM.leftHip].z - w[LM.rightHip].z) / 2;
  const len = Math.hypot(tx, ty, tz) || 1;
  const cos = Math.max(0.5, Math.hypot(tx, ty) / len); // 60°以上の傾きは補正しすぎないよう制限
  return { pixels: pixels / cos, hipU: hp.x, hipV: hp.y };
}

/** 画面上の腰の位置と距離から、カメラ座標(m、x右・y下・z前)を求める */
export function cameraPosition(u: number, v: number, distance: number, frame: RawFrame, fovDeg: number): Vec3 {
  const tanH = Math.tan(((fovDeg * Math.PI) / 180) / 2);
  return [(u - 0.5) * 2 * tanH * distance, (v - 0.5) * 2 * tanH * distance * (frame.height / frame.width), distance];
}

// ---------- 姿勢(回転)の計算 ----------

export interface SolvedPose {
  rotations: Record<VrmBoneName, Quat>;
  /** キャリブレーション前の頭のローカル回転(キャリブレーションで使う) */
  headRaw: Quaternion;
}

/**
 * 手のひらの向きを採用する条件。体の推定の手の向き(ひねりなし)との食い違いが、この角度(度)の間でなめらかに採用をやめる(中央 60°)。
 * ひねり(前腕の軸まわり)は体の推定に入っていないので、比べるのは「ひねりを除いた部分」だけ。
 */
const HAND_DEVIATION_DEG = [50, 70] as const;
/** 手首の曲げ・振り(ひねりを除いた部分)の最大の角度(度) */
const WRIST_MAX_DEG = 80;
const RAD2DEG = 180 / Math.PI;

/** world landmarks(メートル)から全ボーンのローカル回転を求める。hands は、手のひらの向きが分かっているとき(手がオン) */
export function solveRotations(
  world: Landmark[],
  headOffset: Quaternion = IDENTITY,
  hands?: { left: HandSolved | null; right: HandSolved | null } | null,
): SolvedPose {
  const a = world.map(toAvatar);
  const lSh = a[LM.leftShoulder], rSh = a[LM.rightShoulder];
  const lHip = a[LM.leftHip], rHip = a[LM.rightHip];
  const shMid = mid(lSh, rSh), hipMid = mid(lHip, rHip);
  const up = shMid.clone().sub(hipMid);

  // 腰と胸のワールド回転
  // 腰の前後の傾きは 2 点(左右の腰)からは分からない。立っている間は「上 = 真上」として、
  // 前屈は背骨と胸に任せる。寝転ぶなど胴体が 45° 以上倒れたときだけ胴体の向きを使う。
  const worldUp = new Vector3(0, 1, 0);
  const upright = up.clone().normalize().dot(worldUp);
  const hipsUp = worldUp.clone().lerp(up.clone().normalize(), 1 - smoothstep(0.3, 0.7, upright));
  const hipsW = basisQuat(lHip.clone().sub(rHip), hipsUp);
  const chestW = basisQuat(lSh.clone().sub(rSh), up);
  const torso = hipsW.clone().invert().multiply(chestW);
  const spine = half(torso); // 背骨と胸で半分ずつ曲げる
  const chest = spine.clone();

  // 首と頭(キャリブレーションのずれを右から打ち消す)
  const headRaw = chestW.clone().invert().multiply(headWorld(a));
  const headTotal = headRaw.clone().multiply(headOffset.clone().invert());
  const neck = half(headTotal);
  const head = neck.clone();

  // 腕
  const arm = (side: 'left' | 'right') => {
    const L = side === 'left';
    const rest = L ? X : NEG_X;
    const s = a[L ? LM.leftShoulder : LM.rightShoulder];
    const e = a[L ? LM.leftElbow : LM.rightElbow];
    const w = a[L ? LM.leftWrist : LM.rightWrist];
    const handTip = mid(a[L ? LM.leftIndex : LM.rightIndex], a[L ? LM.leftPinky : LM.rightPinky]);
    const upperDir = e.clone().sub(s);
    const lowerDir = w.clone().sub(e);
    const upperW = limbRootWorld(chestW, rest, upperDir, lowerDir, L ? 'leftArm' : 'rightArm');
    const upperL = chestW.clone().invert().multiply(upperW);
    const lowerL = childLocal(upperW, rest, lowerDir);
    const lowerW = upperW.clone().multiply(lowerL);
    // 手首はポーズ推定だと揺れやすいので、半分だけ反映する
    const poseHand = childLocal(lowerW, rest, handTip.sub(w));
    let handL = half(poseHand);
    let lowerOut = lowerL;
    const hs = hands?.[side];
    if (hs && hs.weight > 0) {
      // 手のひらの向きが分かるとき: 前腕から見た回転を、前腕の軸まわりのひねり(→ lowerArm)と、残りの曲げ・振り(→ hand)に分ける。
      // 全部 hand に入れると手首のメッシュがねじれる
      const { twist, swing } = splitTwist(lowerW.clone().invert().multiply(hs.palm));
      const deviation = swing.angleTo(poseHand) * RAD2DEG;
      const g = hs.weight * (1 - smoothstep(HAND_DEVIATION_DEG[0], HAND_DEVIATION_DEG[1], deviation));
      const angle = swing.angleTo(IDENTITY) * RAD2DEG;
      const limited = angle > WRIST_MAX_DEG ? IDENTITY.clone().slerp(swing, WRIST_MAX_DEG / angle) : swing;
      handL = handL.clone().slerp(limited, g);
      lowerOut = lowerL.clone().multiply(IDENTITY.clone().slerp(twist, g));
    }
    return [upperL, lowerOut, handL];
  };

  // 脚
  const leg = (side: 'left' | 'right') => {
    const L = side === 'left';
    const h = a[L ? LM.leftHip : LM.rightHip];
    const k = a[L ? LM.leftKnee : LM.rightKnee];
    const an = a[L ? LM.leftAnkle : LM.rightAnkle];
    const heel = a[L ? LM.leftHeel : LM.rightHeel];
    const toe = a[L ? LM.leftFootIndex : LM.rightFootIndex];
    const upperDir = k.clone().sub(h);
    const lowerDir = an.clone().sub(k);
    const upperW = limbRootWorld(hipsW, NEG_Y, upperDir, lowerDir, 'leg');
    const upperL = hipsW.clone().invert().multiply(upperW);
    const lowerL = childLocal(upperW, NEG_Y, lowerDir);
    const lowerW = upperW.clone().multiply(lowerL);
    const footL = childLocal(lowerW, Z, toe.sub(heel));
    return [upperL, lowerL, footL];
  };

  const [lUA, lLA, lH] = arm('left');
  const [rUA, rLA, rH] = arm('right');
  const [lUL, lLL, lF] = leg('left');
  const [rUL, rLL, rF] = leg('right');

  return {
    headRaw,
    rotations: {
      hips: q2a(hipsW),
      spine: q2a(spine),
      chest: q2a(chest),
      neck: q2a(neck),
      head: q2a(head),
      leftUpperArm: q2a(lUA),
      leftLowerArm: q2a(lLA),
      leftHand: q2a(lH),
      rightUpperArm: q2a(rUA),
      rightLowerArm: q2a(rLA),
      rightHand: q2a(rH),
      leftUpperLeg: q2a(lUL),
      leftLowerLeg: q2a(lLL),
      leftFoot: q2a(lF),
      rightUpperLeg: q2a(rUL),
      rightLowerLeg: q2a(rLL),
      rightFoot: q2a(rF),
    },
  };
}

// ---------- キャリブレーション ----------

/**
 * 決めた距離に正面を向いて立った数秒分のフレームから、奥行きと頭の向きの基準を作る。
 * 胴体長は距離に反比例するので、この基準があれば Z = Z0 × L0 / L で距離が求まる。
 */
export function computeCalibration(frames: RawFrame[], distance: number, options: SolverOptions): Calibration {
  if (frames.length === 0) throw new Error('キャリブレーション用のフレームがありません');
  const use = frames.map((f) => (options.mirror ? mirrorFrame(f) : f));
  let pixels = 0, u = 0, v = 0, hipH = 0;
  const heads: Quaternion[] = [];
  for (const f of use) {
    const m = measureTorso(f);
    pixels += m.pixels;
    u += m.hipU;
    v += m.hipV;
    const w = f.world;
    const hipY = (w[LM.leftHip].y + w[LM.rightHip].y) / 2;
    const ankleY = (w[LM.leftAnkle].y + w[LM.rightAnkle].y) / 2;
    hipH += Math.abs(ankleY - hipY) + 0.08; // 足首から床までおよそ 8cm
    heads.push(solveRotations(f.world).headRaw);
  }
  const n = use.length;
  const origin = cameraPosition(u / n, v / n, distance, use[0], options.horizontalFov);
  return {
    distance,
    torsoPixels: pixels / n,
    origin,
    hipHeight: hipH / n,
    headOffset: q2a(averageQuat(heads)),
  };
}

// ---------- パイプライン(平滑化 → 当てはめ → 移動) ----------

/**
 * 1 フレームずつ処理する。ライブでも、録画の書き出しでも同じクラスを使うので、
 * プレビューと書き出し結果が同じ計算になる。
 */
/** 平滑化の強さ。「中」は従来の固定値。minCutoff を下げると静止時が滑らか、beta を上げると速い動きへの遅れが減る */
export const SMOOTH_PRESETS = {
  weak: { minCutoff: 2.4, beta: 3.0 },
  mid: { minCutoff: 1.2, beta: 1.5 },
  strong: { minCutoff: 0.6, beta: 1.5 },
};
/** image は 0〜1 単位で world(m)より動きが小さいので、beta を 2 倍にする(従来の 1.5 : 3.0) */
const IMAGE_BETA_RATIO = 2;

/** 設定から world の (minCutoff, beta) を決める。null は平滑化なし。custom の変な値は止まらない範囲に収める */
export function smoothParams(o: SolverOptions): { minCutoff: number; beta: number } | null {
  if (o.smoothing === false) return null;
  if (o.smoothPreset !== 'custom') return SMOOTH_PRESETS[o.smoothPreset ?? 'mid'] ?? SMOOTH_PRESETS.mid;
  const num = (v: number | undefined, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  // minCutoff が 0 だと動かなくなる
  return { minCutoff: Math.max(0.05, num(o.smoothMinCutoff, 1.2)), beta: Math.max(0, num(o.smoothBeta, 1.5)) };
}

export class MotionPipeline {
  private params: ReturnType<typeof smoothParams>;
  private worldFilter: VectorFilter | null;
  private imageFilter: VectorFilter | null;
  private depthFilter = new OneEuroFilter(0.8, 0.6);
  private handFace = new HandFaceState();
  private lastGood: (Landmark | null)[] = new Array(LANDMARK_COUNT).fill(null);
  private lastDepth: number | null = null;
  /** 直前のフレームで、頭の後ろの手を補正したか(プレビューの色分け用) */
  readonly handsBehindHead: HandsBehindHeadState = { left: false, right: false };

  constructor(public options: SolverOptions) {
    this.params = smoothParams(options);
    [this.worldFilter, this.imageFilter] = this.makeFilters();
  }

  /** world / image の平滑化フィルター。平滑化なしのときは作らない */
  private makeFilters(): [VectorFilter, VectorFilter] | [null, null] {
    const p = this.params;
    if (!p) return [null, null];
    return [
      new VectorFilter(LANDMARK_COUNT * 3, p.minCutoff, p.beta),
      new VectorFilter(LANDMARK_COUNT * 2, p.minCutoff, p.beta * IMAGE_BETA_RATIO),
    ];
  }

  reset() {
    this.worldFilter?.reset();
    this.imageFilter?.reset();
    this.depthFilter.reset();
    this.lastGood.fill(null);
    this.lastDepth = null;
    this.handFace.reset();
    this.handsBehindHead.left = this.handsBehindHead.right = false;
  }

  /** 見えていない点は直前の値で保持する */
  private holdInvisible(frame: RawFrame): RawFrame {
    const world = frame.world.map((p, i) => {
      const vis = frame.image[i]?.visibility ?? p.visibility ?? 1;
      if (vis >= VISIBILITY_MIN || this.lastGood[i] === null) {
        this.lastGood[i] = p;
        return p;
      }
      return this.lastGood[i]!;
    });
    return { ...frame, world };
  }

  /**
   * 鏡写し → 後ろ向きの補正 → 見えない点の保持 → 頭の後ろの手の補正(平滑化の前に済ませる)。
   * back は録画・解析済みのデータの後ろ向きの判定(ライブでは使わない)。1 = 後ろ向きの区間、2 = そのうち左右と z を反転するコマ。
   * 後ろ向きでは顔が見えている前提の「頭の後ろの手の補正」はかけない
   */
  private prepare(input: RawFrame, back: BackMode = 0): RawFrame {
    let frame = this.options.mirror ? mirrorFrame(input) : input;
    if (back === 2) frame = correctBackFrame(frame);
    frame = this.holdInvisible(frame);
    // 古いプロジェクトなど値がないときは、補正あり(既定)として扱う
    if (this.options.fixHandsBehindHead !== false && back === 0) frame = fixHandsBehindHead(frame, this.handsBehindHead);
    else this.handsBehindHead.left = this.handsBehindHead.right = false;
    return frame;
  }

  /** 平滑化(F3)。フィルターがない(なし)ときはそのまま */
  private static smooth(frame: RawFrame, wFilter: VectorFilter | null, iFilter: VectorFilter | null): RawFrame {
    if (!wFilter || !iFilter) return frame;
    const wf = wFilter.filter(frame.world.flatMap((p) => [p.x, p.y, p.z]), frame.t);
    const imf = iFilter.filter(frame.image.flatMap((p) => [p.x, p.y]), frame.t);
    const world: Landmark[] = frame.world.map((p, i) => ({ ...p, x: wf[i * 3], y: wf[i * 3 + 1], z: wf[i * 3 + 2] }));
    const image: Landmark[] = frame.image.map((p, i) => ({ ...p, x: imf[i * 2], y: imf[i * 2 + 1] }));
    return { ...frame, world, image };
  }

  /** 奥行き(胴体の見かけの大きさから)。平滑化のあと・フィルターの前の値 */
  private static rawDepth(smooth: RawFrame, calib: Calibration) {
    const m = measureTorso(smooth);
    return { m, z: calib.distance * (calib.torsoPixels / Math.max(1, m.pixels)) };
  }

  /** 奥行きの平滑化と、1 フレームあたりの変化量の制限(順方向) */
  private stepDepth(z: number, t: number): number {
    z = this.depthFilter.filter(z, t);
    if (this.lastDepth !== null) {
      z = Math.min(this.lastDepth + MAX_DEPTH_STEP, Math.max(this.lastDepth - MAX_DEPTH_STEP, z));
    }
    this.lastDepth = z;
    return z;
  }

  /** 平滑化済みの点 → 骨の回転と腰の位置。zOverride は、奥行きを先に決めてあるとき(遅れなし) */
  private solve(input: RawFrame, smooth: RawFrame, calib: Calibration | null, zOverride?: number): MotionFrame {
    const headOffset = calib ? new Quaternion(...calib.headOffset) : IDENTITY;
    // 手・顔(オンのときだけ。オフのときは状態も出力も今までと同じ)。保存済みの観測は、オフでも消さず使わないだけ
    const useHands = this.options.hands === true;
    const useFace = this.options.face === true;
    const hf = useHands || useFace ? this.handFace.update(smooth.t, useHands ? smooth.hands : 'off', useFace ? smooth.face : 'off') : null;
    const { rotations } = solveRotations(smooth.world, headOffset, hf?.hands);

    // 腰の位置(F5)
    const hipHeight = calib?.hipHeight ?? DEFAULT_HIP_HEIGHT;
    let hipsPosition: Vec3 = [0, hipHeight, 0];
    if (calib) {
      const { m, z: raw } = MotionPipeline.rawDepth(smooth, calib);
      const z = zOverride ?? this.stepDepth(raw, smooth.t);
      const p = cameraPosition(m.hipU, m.hipV, z, smooth, this.options.horizontalFov);
      const d = [p[0] - calib.origin[0], p[1] - calib.origin[1], p[2] - calib.origin[2]];
      // カメラ座標(x右・y下・z奥)→ アバター空間(x左・y上・z手前)
      hipsPosition = [d[0], hipHeight - d[1], -d[2]];
    }

    const keys = [LM.leftShoulder, LM.rightShoulder, LM.leftHip, LM.rightHip, LM.leftElbow, LM.rightElbow, LM.leftKnee, LM.rightKnee];
    const confidence = keys.reduce((s, i) => s + (input.image[i]?.visibility ?? 1), 0) / keys.length;

    return {
      t: smooth.t,
      hipsPosition,
      rotations,
      confidence,
      ...(hf?.fingers ? { fingers: hf.fingers } : {}),
      ...(hf?.expressions ? { expressions: hf.expressions } : {}),
    };
  }

  process(input: RawFrame, calib: Calibration | null, back: BackMode = 0): MotionFrame {
    const frame = this.prepare(input, back);
    return this.solve(input, MotionPipeline.smooth(frame, this.worldFilter, this.imageFilter), calib);
  }

  /**
   * 遅れなし: 点と奥行きを、時間の順方向 → 逆方向の順に 2 回平滑化して、遅れを打ち消す。
   * 先のフレームを使うので、録画・解析済みのデータでしか使えない(ライブでは使えない)。
   */
  processZeroLag(inputs: RawFrame[], calib: Calibration | null, fixBack?: BackMode[]): MotionFrame[] {
    if (inputs.length === 0) return [];
    const forward = inputs.map((f, i) => MotionPipeline.smooth(this.prepare(f, fixBack?.[i] ?? 0), this.worldFilter, this.imageFilter));
    const [bw, bi] = this.makeFilters();
    const tEnd = forward[forward.length - 1].t;
    // 逆向きは、時間を tEnd から引いて(増えていく時間にして)かける
    const back = forward.map((f) => ({ ...f, t: tEnd - f.t })).reverse();
    const smooth = back.map((f) => MotionPipeline.smooth(f, bw, bi)).reverse().map((f, i) => ({ ...f, t: forward[i].t }));

    let zs: number[] | null = null;
    if (calib) {
      const fwd = smooth.map((f) => this.stepDepth(MotionPipeline.rawDepth(f, calib).z, f.t));
      const df = new OneEuroFilter(0.8, 0.6);
      zs = fwd.map((z, i) => [z, tEnd - smooth[i].t] as const).reverse().map(([z, t]) => df.filter(z, t)).reverse();
    }
    return smooth.map((f, i) => this.solve(inputs[i], f, calib, zs?.[i]));
  }
}

/** 録画したフレーム列をまとめて処理する(書き出し・範囲再生用)。back は、コマごとの後ろ向きの補正のしかた */
function runSequence(frames: RawFrame[], calib: Calibration | null, options: SolverOptions, back?: BackMode[]): MotionFrame[] {
  const pipe = new MotionPipeline(options);
  // 平滑化なしのときは、遅れなしにする意味がない
  if (options.smoothZeroLag && options.smoothing !== false) return pipe.processZeroLag(frames, calib, back);
  return frames.map((f, i) => pipe.process(f, calib, back?.[i] ?? 0));
}

/** 録画・解析済みのフレーム列の後ろ向きの判定(鏡写しの設定を反映したあとのフレームで判定する) */
export function backFacingOf(frames: RawFrame[], options: SolverOptions) {
  return detectBackFacing(options.mirror ? frames.map(mirrorFrame) : frames);
}

/** 静止したクリップの慣らしの長さ(秒)。指・表情は開いた手・無表情から立ち上がり、平滑化もかかるので、落ち着くまで回す */
export const STILL_WARMUP_SECONDS = 2;

/**
 * 静止したクリップ: 先頭のコマを慣らしの間くり返し当てはめ、落ち着いた結果を全部の時刻に写す。
 * そのまま並べて当てはめると、最初の 0.2 秒ほど指が開いた形から動いてしまい、書き出しの先頭のポーズがずれるため
 */
function solveStill(frames: RawFrame[], calib: Calibration | null, options: SolverOptions): MotionFrame[] {
  const pipe = new MotionPipeline(options);
  const back: BackMode = options.still?.back ? 2 : 0;
  const n = Math.round(STILL_WARMUP_SECONDS * 30);
  let settled = pipe.process({ ...frames[0], t: 0 }, calib, back);
  for (let i = 1; i <= n; i++) settled = pipe.process({ ...frames[0], t: i / 30 }, calib, back);
  // 後の処理(フットロックなど)がコマごとに書き換えても混ざらないよう、コマごとに別のオブジェクトにする
  return frames.map((f) => ({ ...structuredClone(settled), t: f.t }));
}

export function solveSequence(frames: RawFrame[], calib: Calibration | null, options: SolverOptions): MotionFrame[] {
  if (options.still && frames.length > 0) return solveStill(frames, calib, options);
  if (options.backFacing === true) {
    // 区間の両端は、生のヨーが 90° に近いコマ(反転あり・なしの向きがほぼ一致する)まで広げてあり、反転するのは 90° 未満のコマだけなので、混ぜ合わせはいらない
    const det = backFacingOf(frames, options);
    if (det.mode.some((m) => m !== 0)) return runSequence(frames, calib, options, det.mode);
  }
  return runSequence(frames, calib, options);
}

/** 「選択範囲だけに平滑化」の、境目の前後で混ぜる幅(秒) */
export const SMOOTH_BLEND_SECONDS = 0.2;

/**
 * 平滑化あり(smooth)と なし(plain)の結果を、範囲の内側は smooth・外側は plain にして、境目だけ混ぜる。
 * 混ぜ方は、境目の前後 SMOOTH_BLEND_SECONDS ずつで 0→1(境目ちょうどが半分)。回転は slerp、位置は線形。
 * 2 つは同じフレーム列から作ったもの(同じ長さ・同じ時刻)であること。
 */
export function blendSmoothedRange(smooth: MotionFrame[], plain: MotionFrame[], start: number, end: number): MotionFrame[] {
  const W = SMOOTH_BLEND_SECONDS;
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  return blendByWeight(plain, smooth, smooth.map((s) => Math.min(clamp01((s.t - (start - W)) / (2 * W)), clamp01((end + W - s.t) / (2 * W)))));
}

/** コマごとの重み w(0 = a、1 = b)で、2 つの結果を混ぜる。回転は slerp、位置は線形、表情は線形 */
export function blendByWeight(a: MotionFrame[], b: MotionFrame[], weights: number[]): MotionFrame[] {
  return b.map((s, i) => {
    const p = a[i];
    const w = weights[i];
    if (w >= 1) return s;
    if (w <= 0) return p;
    const rotations = {} as Record<VrmBoneName, Quat>;
    for (const bone of Object.keys(s.rotations) as VrmBoneName[]) {
      const q = new Quaternion(...p.rotations[bone]).slerp(new Quaternion(...s.rotations[bone]), w);
      rotations[bone] = [q.x, q.y, q.z, q.w];
    }
    const hipsPosition = p.hipsPosition.map((v, k) => v + (s.hipsPosition[k] - v) * w) as Vec3;
    const fingers = blendFingers(p.fingers, s.fingers, w);
    const expressions = blendExpressions(p.expressions, s.expressions, w);
    return { ...s, hipsPosition, rotations, ...(fingers ? { fingers } : {}), ...(expressions ? { expressions } : {}) };
  });
}
