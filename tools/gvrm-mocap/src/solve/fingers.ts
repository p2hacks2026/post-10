// 手のランドマーク(Hand Landmarker の world 21 点) → 手のひらの向きと、指 15 本の回転。
//
// 手の座標系(VRM 1.0 の T ポーズ): 左手は指が +X、手のひらが下(-Y)、親指側が +Z(前)。右手は指が -X。
// 親指は水平で、X 軸と +Z の間 45° を向く。回転 0 がこの形(開いた手)で、各骨の回転は親の骨から見たローカル回転。
//
// 指の自由度は、MCP(Proximal)が「曲げ + 開き」の 2 軸、Intermediate と Distal は曲げの 1 軸だけ(ねじれ・開きは 0)。
// 親指は根元(Metacarpal)が「向き」の 2 自由度(ねじれなし)、Proximal と Distal は曲げの 1 軸。
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { FingerBoneName, Landmark, Quat } from '../types';

export type Side = 'left' | 'right';

const toAvatar = (p: Landmark) => new Vector3(p.x, -p.y, -p.z);
const DEG = Math.PI / 180;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const q2a = (q: Quaternion): Quat => [q.x, q.y, q.z, q.w];

const Y = new Vector3(0, 1, 0);
const Z = new Vector3(0, 0, 1);
const NEG_Y = new Vector3(0, -1, 0);

/** 左 +1・右 -1(指の向きは左 +X・右 -X) */
const sign = (side: Side) => (side === 'left' ? 1 : -1);

/** 動く範囲(度)。計測の誤りで指があり得ない形にならないようにする */
const RANGE = {
  abduction: [-35, 35],
  proximal: [-25, 100],
  intermediate: [-10, 120],
  distal: [-10, 90],
  thumbSwing: 70,
  thumbProximal: [-20, 80],
  thumbDistal: [-20, 90],
} as const;

/** 4 本の指(人差し指〜小指)の順番と、ランドマークの付け根の番号 */
const FINGERS = [
  { name: 'Index', mcp: 5 },
  { name: 'Middle', mcp: 9 },
  { name: 'Ring', mcp: 13 },
  { name: 'Little', mcp: 17 },
] as const;

/** params の並び: 4 本 × [開き(正 = 親指の側へ), 曲げ1, 曲げ2, 曲げ3](ラジアン。曲げは正で手のひら側)+ 親指 [向きの x, y, z(開いた手との差), 曲げ2, 曲げ3] */
export const HAND_PARAM_COUNT = 4 * 4 + 5;

/** 親指の開いた手での向き(手の座標系) */
const thumbRest = (side: Side) => new Vector3(sign(side) * Math.SQRT1_2, 0, Math.SQRT1_2);
/** 親指の曲げの軸: 手のひら側(-Y)へ曲がる回転。正の角度で親指が手のひらに向かう */
const thumbAxis = (side: Side) => thumbRest(side).cross(NEG_Y).normalize();

const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

const rotY = (a: number) => new Quaternion().setFromAxisAngle(Y, a);
const rotZ = (a: number) => new Quaternion().setFromAxisAngle(Z, a);

export interface MeasuredHand {
  /** 手のひらのワールド回転(アバター空間。開いた手 = 0) */
  palm: Quaternion;
  /** 指の角度(HAND_PARAM_COUNT 個)。0 が開いた手 */
  params: number[];
}

/** 開いた手の座標軸(指・手のひらの向き・親指側) */
function restBasis(side: Side): Matrix4 {
  return new Matrix4().makeBasis(new Vector3(sign(side), 0, 0), NEG_Y, Z);
}

/**
 * 手のランドマークから、手のひらの向きと指の角度を求める。
 * 手のひらの向き: 手首→付け根 4 点の重心 = 指の向き、人差し指の付け根 − 小指の付け根 = 親指側。
 * 計算できない(点が足りない・つぶれている)ときは null。
 */
export function measureHand(world: Landmark[], side: Side): MeasuredHand | null {
  if (world.length < 21) return null;
  const p = world.map(toAvatar);
  if (!p.every((v) => Number.isFinite(v.x + v.y + v.z))) return null;
  const s = sign(side);

  const center = p[5].clone().add(p[9]).add(p[13]).add(p[17]).multiplyScalar(0.25);
  const f = center.sub(p[0]);
  const a = p[5].clone().sub(p[17]);
  if (f.length() < 1e-4 || a.length() < 1e-4) return null;
  f.normalize();
  const t = a.sub(f.clone().multiplyScalar(a.dot(f)));
  if (t.length() < 1e-4) return null;
  t.normalize();
  // 手のひらの向き(曲げる側)は、開いた手で -Y。左右で外積の向きが逆になる
  const n = new Vector3().crossVectors(f, t).multiplyScalar(s);
  const rot = new Matrix4().makeBasis(f, n, t).multiply(restBasis(side).invert());
  const palm = new Quaternion().setFromRotationMatrix(rot);
  const inv = palm.clone().invert();

  const local = (i: number, j: number) => p[j].clone().sub(p[i]).normalize().applyQuaternion(inv);
  const params: number[] = [];

  for (const { mcp } of FINGERS) {
    const d1 = local(mcp, mcp + 1);
    const d2raw = local(mcp + 1, mcp + 2);
    // d = (s cosβ cosα, s sinβ, -s cosβ sinα) = Ry(α)·Rz(β)·(s,0,0)。曲げ φ = -s·β。
    // 付け根の曲げは 90° を越えうる(握ったとき)ので、cosβ の符号は x 成分の符号から決める
    const u = s * d1.x;
    const v = -s * d1.z;
    const h = Math.hypot(u, v);
    const sg = u >= 0 ? 1 : -1;
    const beta = Math.atan2(s * d1.y, sg * h);
    const alphaDir = Math.atan2(v * sg, u * sg);
    // 真下を向く(握る)と向きから開きが決まらない(ジンバルロック)ので、曲がる面の法線(= Ry(α)·Z)からも求めて、cosβ² で混ぜる
    const nrm = new Vector3().crossVectors(d1, d2raw);
    const sz = nrm.z >= 0 ? 1 : -1;
    const alphaPlane = Math.atan2(nrm.x * sz, nrm.z * sz);
    const wPlane = smoothstep(0.08, 0.25, nrm.length());
    const wDir = Math.max(h * h, 1 - wPlane);
    const range = [RANGE.abduction[0] * DEG, RANGE.abduction[1] * DEG] as const;
    const alpha = wDir * clamp(alphaDir, ...range) + (1 - wDir) * clamp(alphaPlane, ...range);
    const phi1 = clamp(-s * beta, RANGE.proximal[0] * DEG, RANGE.proximal[1] * DEG);
    const q1 = rotY(alpha).multiply(rotZ(-s * phi1));
    const d2 = d2raw.clone().applyQuaternion(q1.clone().invert());
    const phi2 = clamp(-s * Math.atan2(s * d2.y, s * d2.x), RANGE.intermediate[0] * DEG, RANGE.intermediate[1] * DEG);
    const q2 = q1.clone().multiply(rotZ(-s * phi2));
    const d3 = local(mcp + 2, mcp + 3).applyQuaternion(q2.invert());
    const phi3 = clamp(-s * Math.atan2(s * d3.y, s * d3.x), RANGE.distal[0] * DEG, RANGE.distal[1] * DEG);
    params.push(-s * alpha, phi1, phi2, phi3); // 開きは、正が親指の側(左右で Y 軸まわりの向きが逆)
  }

  // 親指
  const rest = thumbRest(side);
  const axis = thumbAxis(side);
  const d1 = local(1, 2);
  // 開いた手の向きから離れすぎないようにする
  const swing = new Quaternion().setFromUnitVectors(rest, d1);
  const limit = RANGE.thumbSwing * DEG;
  const swingAngle = 2 * Math.acos(clamp(swing.w, -1, 1));
  if (swingAngle > limit) swing.slerp(new Quaternion(), 1 - limit / swingAngle);
  const dir = rest.clone().applyQuaternion(swing);
  const bend = (v: Vector3) => Math.atan2(v.dot(NEG_Y), v.dot(rest));
  const d2 = local(2, 3).applyQuaternion(swing.clone().invert());
  const phi2 = clamp(bend(d2), RANGE.thumbProximal[0] * DEG, RANGE.thumbProximal[1] * DEG);
  const q2 = swing.clone().multiply(new Quaternion().setFromAxisAngle(axis, phi2));
  const d3 = local(3, 4).applyQuaternion(q2.invert());
  const phi3 = clamp(bend(d3), RANGE.thumbDistal[0] * DEG, RANGE.thumbDistal[1] * DEG);
  params.push(dir.x - rest.x, dir.y - rest.y, dir.z - rest.z, phi2, phi3);

  return { palm, params };
}

/** 指の角度 → 指の骨 15 本のローカル回転。params がすべて 0 なら、全部 0 回転(開いた手) */
export function fingersFromParams(params: number[], side: Side): Record<FingerBoneName, Quat> {
  const s = sign(side);
  const out = {} as Record<FingerBoneName, Quat>;
  FINGERS.forEach(({ name }, i) => {
    const [alpha, phi1, phi2, phi3] = params.slice(i * 4, i * 4 + 4);
    out[`${side}${name}Proximal` as FingerBoneName] = q2a(rotY(-s * alpha).multiply(rotZ(-s * phi1)));
    out[`${side}${name}Intermediate` as FingerBoneName] = q2a(rotZ(-s * phi2));
    out[`${side}${name}Distal` as FingerBoneName] = q2a(rotZ(-s * phi3));
  });
  const rest = thumbRest(side);
  const axis = thumbAxis(side);
  const [dx, dy, dz, phi2, phi3] = params.slice(16, 21);
  const dir = new Vector3(rest.x + dx, rest.y + dy, rest.z + dz).normalize();
  out[`${side}ThumbMetacarpal` as FingerBoneName] = q2a(new Quaternion().setFromUnitVectors(rest, dir));
  out[`${side}ThumbProximal` as FingerBoneName] = q2a(new Quaternion().setFromAxisAngle(axis, phi2));
  out[`${side}ThumbDistal` as FingerBoneName] = q2a(new Quaternion().setFromAxisAngle(axis, phi3));
  return out;
}

/** 手のひらの回転 → 前腕から見た回転を、前腕の軸まわりのひねり(回内・回外)と、残り(掌屈・背屈・橈屈・尺屈)に分ける */
export function splitTwist(local: Quaternion): { twist: Quaternion; swing: Quaternion } {
  // 前腕の軸は左右とも X 軸(向きが違うだけ)。q = twist · swing で、swing の x 成分が 0 になる twist を選ぶ
  const q = local.w < 0 ? new Quaternion(-local.x, -local.y, -local.z, -local.w) : local.clone();
  const twist = new Quaternion(q.x, 0, 0, q.w);
  if (twist.lengthSq() < 1e-12) twist.set(0, 0, 0, 1);
  twist.normalize();
  const swing = twist.clone().invert().multiply(q);
  return { twist, swing };
}
