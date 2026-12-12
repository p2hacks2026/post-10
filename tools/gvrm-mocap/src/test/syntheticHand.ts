// テスト用: 既知の手のひらの回転と指の回転から、Hand Landmarker と同じ形式の 21 点(world)を作る。
import { Quaternion, Vector3 } from 'three';
import { FINGER_BONES, type FingerBoneName, type HandObservation, type Landmark, type Quat } from '../types';
import { fingerBone } from '../export/skeleton';
import { fingersFromParams, HAND_PARAM_COUNT, type Side } from '../solve/fingers';

export const OPEN_HAND = new Array(HAND_PARAM_COUNT).fill(0) as number[];

/** 指の角度(params)を作る。flex = 指ごとの曲げ(度)。thumb = [曲げ2, 曲げ3](度) */
export function handParams(opt: { flex?: Partial<Record<'Index' | 'Middle' | 'Ring' | 'Little', [number, number, number]>>; abduction?: number; thumb?: [number, number] }): number[] {
  const p = [...OPEN_HAND];
  (['Index', 'Middle', 'Ring', 'Little'] as const).forEach((n, i) => {
    const f = opt.flex?.[n];
    p[i * 4] = ((opt.abduction ?? 0) * Math.PI) / 180;
    if (f) f.forEach((d, k) => (p[i * 4 + 1 + k] = (d * Math.PI) / 180));
  });
  if (opt.thumb) {
    p[19] = (opt.thumb[0] * Math.PI) / 180;
    p[20] = (opt.thumb[1] * Math.PI) / 180;
  }
  return p;
}

/** 指の骨のワールド位置と、MediaPipe の 21 点の並び */
export function handLandmarks(side: Side, palm: Quaternion, fingers: Record<FingerBoneName, Quat>, center = new Vector3()): Landmark[] {
  const pos = new Map<string, Vector3>();
  const rot = new Map<string, Quaternion>();
  pos.set(`${side}Hand`, new Vector3());
  rot.set(`${side}Hand`, new Quaternion());
  const order = FINGER_BONES.filter((b) => b.startsWith(side));
  for (const name of order) {
    const b = fingerBone(name);
    const pr = rot.get(b.parent)!;
    pos.set(name, pos.get(b.parent)!.clone().add(new Vector3(...b.offset).applyQuaternion(pr)));
    rot.set(name, pr.clone().multiply(new Quaternion(...fingers[name])));
  }
  const tip = (name: FingerBoneName) => pos.get(name)!.clone().add(new Vector3(...fingerBone(name).end).applyQuaternion(rot.get(name)!));
  const pts: Vector3[] = [new Vector3()];
  for (const f of ['Thumb', 'Index', 'Middle', 'Ring', 'Little']) {
    const segs = f === 'Thumb' ? ['Metacarpal', 'Proximal', 'Distal'] : ['Proximal', 'Intermediate', 'Distal'];
    for (const s of segs) pts.push(pos.get(`${side}${f}${s}`)!.clone());
    pts.push(tip(`${side}${f}Distal` as FingerBoneName));
  }
  // 手のひらを回して、MediaPipe の向き(y 下・z 奥)にする
  return pts.map((p) => {
    const a = p.applyQuaternion(palm).add(center);
    return { x: a.x, y: -a.y, z: -a.z };
  });
}

export function handObservation(side: Side, palm: Quaternion, params: number[], score = 0.95, center?: Vector3): HandObservation {
  return { world: handLandmarks(side, palm, fingersFromParams(params, side), center), score };
}
