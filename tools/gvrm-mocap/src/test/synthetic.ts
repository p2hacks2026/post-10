// テスト用: 既知のボーン回転から人形の関節位置を作り、MediaPipe と同じ形式の点にする。
import { Quaternion, Vector3 } from 'three';
import type { Landmark, RawFrame, VrmBoneName } from '../types';
import { LM } from '../pose/landmarks';

type Local = Partial<Record<VrmBoneName, Quaternion>>;

interface Options {
  /** 腰の位置(アバター空間、m) */
  hips?: Vector3;
  /** カメラから腰(キャリブ位置)までの距離 */
  cameraDistance?: number;
  cameraHeight?: number;
  fov?: number;
  width?: number;
  height?: number;
  t?: number;
}

/** 前進運動学: ボーン回転 → アバター空間の関節位置(33点) */
export function forwardKinematics(local: Local, hipsPos = new Vector3(0, 0.9, 0)): Vector3[] {
  const q = (b: VrmBoneName) => local[b] ?? new Quaternion();
  const pts: Vector3[] = new Array(33).fill(null).map(() => new Vector3());

  const hipsW = q('hips');
  const at = (pos: Vector3, rot: Quaternion, off: [number, number, number]) =>
    pos.clone().add(new Vector3(...off).applyQuaternion(rot));

  pts[LM.leftHip] = at(hipsPos, hipsW, [0.1, 0, 0]);
  pts[LM.rightHip] = at(hipsPos, hipsW, [-0.1, 0, 0]);

  const spinePos = at(hipsPos, hipsW, [0, 0.1, 0]);
  const spineW = hipsW.clone().multiply(q('spine'));
  const chestPos = at(spinePos, spineW, [0, 0.2, 0]);
  const chestW = spineW.clone().multiply(q('chest'));
  pts[LM.leftShoulder] = at(chestPos, chestW, [0.18, 0.2, 0]);
  pts[LM.rightShoulder] = at(chestPos, chestW, [-0.18, 0.2, 0]);
  const neckPos = at(chestPos, chestW, [0, 0.22, 0]);
  const neckW = chestW.clone().multiply(q('neck'));
  const headPos = at(neckPos, neckW, [0, 0.1, 0]);
  const headW = neckW.clone().multiply(q('head'));
  const headCenter = at(headPos, headW, [0, 0.08, 0]);
  pts[LM.leftEar] = at(headCenter, headW, [0.08, 0, 0]);
  pts[LM.rightEar] = at(headCenter, headW, [-0.08, 0, 0]);
  pts[LM.nose] = at(headCenter, headW, [0, 0, 0.1]);

  for (const side of ['left', 'right'] as const) {
    const s = side === 'left' ? 1 : -1;
    const sh = pts[side === 'left' ? LM.leftShoulder : LM.rightShoulder];
    const uaW = chestW.clone().multiply(q(`${side}UpperArm`));
    const elbow = at(sh, uaW, [0.28 * s, 0, 0]);
    const laW = uaW.clone().multiply(q(`${side}LowerArm`));
    const wrist = at(elbow, laW, [0.25 * s, 0, 0]);
    const hW = laW.clone().multiply(q(`${side}Hand`));
    pts[side === 'left' ? LM.leftElbow : LM.rightElbow] = elbow;
    pts[side === 'left' ? LM.leftWrist : LM.rightWrist] = wrist;
    pts[side === 'left' ? LM.leftIndex : LM.rightIndex] = at(wrist, hW, [0.08 * s, 0, 0.02]);
    pts[side === 'left' ? LM.leftPinky : LM.rightPinky] = at(wrist, hW, [0.08 * s, 0, -0.02]);

    const hip = pts[side === 'left' ? LM.leftHip : LM.rightHip];
    const ulW = hipsW.clone().multiply(q(`${side}UpperLeg`));
    const knee = at(hip, ulW, [0, -0.42, 0]);
    const llW = ulW.clone().multiply(q(`${side}LowerLeg`));
    const ankle = at(knee, llW, [0, -0.4, 0]);
    const fW = llW.clone().multiply(q(`${side}Foot`));
    pts[side === 'left' ? LM.leftKnee : LM.rightKnee] = knee;
    pts[side === 'left' ? LM.leftAnkle : LM.rightAnkle] = ankle;
    pts[side === 'left' ? LM.leftHeel : LM.rightHeel] = at(ankle, fW, [0, -0.06, -0.05]);
    pts[side === 'left' ? LM.leftFootIndex : LM.rightFootIndex] = at(ankle, fW, [0, -0.06, 0.15]);
  }
  // 使わない点は近くの点で埋める
  for (const i of [1, 2, 3, 4, 5, 6, 9, 10]) pts[i] = pts[LM.nose].clone();
  pts[LM.leftThumb] = pts[LM.leftIndex].clone();
  pts[LM.rightThumb] = pts[LM.rightIndex].clone();
  return pts;
}

/** アバター空間の点 → MediaPipe 形式の RawFrame(カメラはアバターの正面に置く) */
export function toRawFrame(pts: Vector3[], opt: Options = {}): RawFrame {
  const D = opt.cameraDistance ?? 2.0;
  const camH = opt.cameraHeight ?? 1.0;
  const fov = opt.fov ?? 60;
  const W = opt.width ?? 1280;
  const H = opt.height ?? 720;
  const tanH = Math.tan((fov * Math.PI) / 360);
  const hipMid = pts[LM.leftHip].clone().add(pts[LM.rightHip]).multiplyScalar(0.5);

  const world: Landmark[] = pts.map((p) => ({
    x: p.x - hipMid.x,
    y: -(p.y - hipMid.y),
    z: -(p.z - hipMid.z),
    visibility: 1,
  }));
  const image: Landmark[] = pts.map((p) => {
    const cx = p.x;
    const cy = -(p.y - camH);
    const cz = D - p.z;
    return {
      x: 0.5 + cx / (2 * tanH * cz),
      y: 0.5 + cy / (2 * tanH * cz * (H / W)),
      z: 0,
      visibility: 1,
    };
  });
  return { t: opt.t ?? 0, image, world, width: W, height: H };
}

// ---------- 歩行(アバター側の足の固定のテスト用) ----------
import type { MotionFrame, Quat } from '../types';
import { SOLVED_BONES } from '../types';

/** 脚の平面(前後・上下)の 2 ボーン IK(基準骨格の太もも 0.4 m・すね 0.38 m)。膝は前(+Z)に曲がる。足は地面と平行 */
function planarLeg(hip: Vector3, ankle: Vector3) {
  const [L1, L2] = [0.4, 0.38];
  const v = ankle.clone().sub(hip);
  const d = v.length();
  const dir = v.clone().divideScalar(d);
  const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d);
  const perp = new Vector3(0, -dir.z, dir.y);
  if (perp.z < 0) perp.negate();
  const knee = hip.clone().add(dir.multiplyScalar(a)).add(perp.normalize().multiplyScalar(Math.sqrt(L1 * L1 - a * a)));
  const down = new Vector3(0, -1, 0);
  const upperW = new Quaternion().setFromUnitVectors(down, knee.clone().sub(hip).normalize());
  const lowerW = new Quaternion().setFromUnitVectors(down, ankle.clone().sub(knee).normalize());
  const arr = (q: Quaternion): Quat => [q.x, q.y, q.z, q.w];
  return { upper: arr(upperW), lower: arr(upperW.clone().invert().multiply(lowerW)), foot: arr(lowerW.clone().invert()) };
}

/**
 * 合成の歩行(基準骨格・腰の高さ 0.9 m)。腰が 1 m/s で前へ進み、左右の足が 0.5 秒ずつ交互に接地する。
 * 接地中の足は動かない(slide を与えると、区間の終わりで最大 slide m だけ前へ滑る)。footContact は付けない。
 */
export function plantedWalk(seconds = 4, slide = 0, fps = 30): MotionFrame[] {
  return Array.from({ length: Math.round(seconds * fps) }, (_, i) => {
    const t = i / fps;
    const rotations = Object.fromEntries(SOLVED_BONES.map((b) => [b, [0, 0, 0, 1] as Quat])) as MotionFrame['rotations'];
    const k = Math.floor(t);
    const phase = t - k;
    for (const side of ['left', 'right'] as const) {
      const sx = side === 'left' ? 1 : -1;
      // 左は前半(0〜0.5 秒)、右は後半が接地。接地の位置は、左 k + 0.25・右 k + 0.75
      const stance = side === 'left' ? phase < 0.5 : phase >= 0.5;
      let z: number, y = 0.06;
      if (stance) {
        z = k + (side === 'left' ? 0.25 : 0.75) + slide * ((phase - (side === 'left' ? 0 : 0.5)) / 0.5);
      } else {
        const u = (side === 'left' ? phase - 0.5 : phase) / 0.5;
        const from = side === 'left' ? k + 0.25 : k - 0.25;
        z = from + u;
        y += 0.08 * Math.sin(Math.PI * u);
      }
      const r = planarLeg(new Vector3(0.09 * sx, 0.78, t), new Vector3(0.09 * sx, y, z));
      rotations[`${side}UpperLeg`] = r.upper;
      rotations[`${side}LowerLeg`] = r.lower;
      rotations[`${side}Foot`] = r.foot;
    }
    return { t, hipsPosition: [0, 0.84, t], rotations, confidence: 1 };
  });
}
