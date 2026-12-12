// 書き出し用の基準骨格(T ポーズ、m)。
// VRMA では腰の高さだけが使われる(アバターの大きさへの換算)。BVH では骨の長さとして表示される。
import type { FingerBoneName, VrmBoneName } from '../types';

export interface SkeletonBone {
  name: VrmBoneName;
  /** BVH に書く名前(Mixamo と同じ名前にしておくと、Blender 経由で Mixamo 形式の FBX にしやすい) */
  bvhName: string;
  parent: VrmBoneName | null;
  /** 親からの位置(腰の高さ 0.9 m の体型での値) */
  offset: [number, number, number];
  /** 末端の骨の先端(BVH の End Site) */
  end?: [number, number, number];
}

export const SKELETON: SkeletonBone[] = [
  { name: 'hips', bvhName: 'Hips', parent: null, offset: [0, 0, 0] },
  { name: 'spine', bvhName: 'Spine', parent: 'hips', offset: [0, 0.1, 0] },
  { name: 'chest', bvhName: 'Spine1', parent: 'spine', offset: [0, 0.13, 0] },
  { name: 'neck', bvhName: 'Neck', parent: 'chest', offset: [0, 0.24, 0] },
  { name: 'head', bvhName: 'Head', parent: 'neck', offset: [0, 0.1, 0], end: [0, 0.18, 0] },
  { name: 'leftUpperArm', bvhName: 'LeftArm', parent: 'chest', offset: [0.17, 0.19, 0] },
  { name: 'leftLowerArm', bvhName: 'LeftForeArm', parent: 'leftUpperArm', offset: [0.27, 0, 0] },
  { name: 'leftHand', bvhName: 'LeftHand', parent: 'leftLowerArm', offset: [0.25, 0, 0], end: [0.17, 0, 0] },
  { name: 'rightUpperArm', bvhName: 'RightArm', parent: 'chest', offset: [-0.17, 0.19, 0] },
  { name: 'rightLowerArm', bvhName: 'RightForeArm', parent: 'rightUpperArm', offset: [-0.27, 0, 0] },
  { name: 'rightHand', bvhName: 'RightHand', parent: 'rightLowerArm', offset: [-0.25, 0, 0], end: [-0.17, 0, 0] },
  { name: 'leftUpperLeg', bvhName: 'LeftUpLeg', parent: 'hips', offset: [0.09, -0.06, 0] },
  { name: 'leftLowerLeg', bvhName: 'LeftLeg', parent: 'leftUpperLeg', offset: [0, -0.4, 0] },
  { name: 'leftFoot', bvhName: 'LeftFoot', parent: 'leftLowerLeg', offset: [0, -0.38, 0], end: [0, -0.06, 0.15] },
  { name: 'rightUpperLeg', bvhName: 'RightUpLeg', parent: 'hips', offset: [-0.09, -0.06, 0] },
  { name: 'rightLowerLeg', bvhName: 'RightLeg', parent: 'rightUpperLeg', offset: [0, -0.4, 0] },
  { name: 'rightFoot', bvhName: 'RightFoot', parent: 'rightLowerLeg', offset: [0, -0.38, 0], end: [0, -0.06, 0.15] },
];

/** 基準骨格の腰の高さ(m)。体型の拡大率 = 本人の腰の高さ / これ */
export const SKELETON_HIP_HEIGHT = 0.9;

export const childrenOf = (name: VrmBoneName | null) => SKELETON.filter((b) => b.parent === name);

// ---------- 指(手がオンのときだけ書き出す) ----------
// VRM 1.0 の T ポーズ: 左手は指が +X、手のひらが下(-Y)、親指は水平で X と +Z(前)の間 45°(右手は x を反転)。
// 回転 0 でこの形なので、指の回転はそのまま正規化ボーンのローカル回転になる。

export interface FingerSkeletonBone {
  name: FingerBoneName;
  /** Mixamo の名前(mixamorig: を除く)。1〜3 が動く骨で、4 は末端 */
  mixamoName: string;
  parent: VrmBoneName | FingerBoneName;
  /** 親からの位置(腰の高さ 0.9 m の体型での値) */
  offset: [number, number, number];
  /** 先端(Mixamo の 4 番の骨・BVH の End Site) */
  end: [number, number, number];
}

const R2 = Math.SQRT1_2;
/** [VRM の名前, Mixamo の名前, 付け根の位置(左手), 各節の長さ, 指の向き] */
const FINGER_DEFS: [string, string, [number, number, number], number[], [number, number, number]][] = [
  ['Thumb', 'Thumb', [0.018, -0.004, 0.022], [0.04, 0.03, 0.026], [R2, 0, R2]],
  ['Index', 'Index', [0.088, 0, 0.022], [0.04, 0.024, 0.02], [1, 0, 0]],
  ['Middle', 'Middle', [0.091, 0, 0.007], [0.044, 0.027, 0.022], [1, 0, 0]],
  ['Ring', 'Ring', [0.086, 0, -0.007], [0.04, 0.025, 0.02], [1, 0, 0]],
  ['Little', 'Pinky', [0.078, 0, -0.022], [0.032, 0.018, 0.017], [1, 0, 0]],
];
const SEGMENTS = (thumb: boolean) => (thumb ? ['Metacarpal', 'Proximal', 'Distal'] : ['Proximal', 'Intermediate', 'Distal']);

export const FINGER_SKELETON: FingerSkeletonBone[] = (['left', 'right'] as const).flatMap((side) => {
  const sx = side === 'left' ? 1 : -1;
  const hand: VrmBoneName = side === 'left' ? 'leftHand' : 'rightHand';
  const Side = side === 'left' ? 'Left' : 'Right';
  return FINGER_DEFS.flatMap(([vrm, mixamo, root, lengths, dir]) => {
    const d = [dir[0] * sx, dir[1], dir[2]];
    return SEGMENTS(vrm === 'Thumb').map((seg, i) => {
      const at = (k: number): [number, number, number] => [d[0] * lengths[k], d[1] * lengths[k], d[2] * lengths[k]];
      return {
        name: `${side}${vrm}${seg}` as FingerBoneName,
        mixamoName: `${Side}Hand${mixamo}${i + 1}`,
        parent: i === 0 ? hand : (`${side}${vrm}${SEGMENTS(vrm === 'Thumb')[i - 1]}` as FingerBoneName),
        offset: i === 0 ? [root[0] * sx, root[1], root[2]] : at(i - 1),
        end: at(i),
      };
    });
  });
});

/** 指の骨の、手(hand)から見た付け根の位置(左手、体型 0.9 m。テストと、手のランドマークの再現に使う) */
export const fingerBone = (name: FingerBoneName) => FINGER_SKELETON.find((b) => b.name === name)!;
