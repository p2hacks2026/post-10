// FBX などのボーン名から、VRM ヒューマノイドのボーン名を推測する。
// 対応: Mixamo(mixamorig:LeftArm)、VRoid の FBX(J_Bip_L_UpperArm)、Unity / VRM 風(LeftUpperArm)、
//       Unreal(upperarm_l, spine_01)、3ds Max Biped(Bip01 L UpperArm)、Blender / Rigify(upper_arm.L, DEF-thigh.L)
import type { VrmBoneName } from '../types';

export type MappedBone = VrmBoneName | 'upperChest' | 'leftShoulder' | 'rightShoulder' | 'leftToes' | 'rightToes';

/** これらの語を含む骨は補助の骨(ねじれ補助・IK・末端など)なので使わない */
const SKIP = new Set(['twist', 'roll', 'end', 'tip', 'ik', 'pole', 'ctrl', 'mch', 'org', 'nub', 'helper', 'target', 'jnt', 'null', 'top', 'adj', 'sub', 'mid']);
/** 名前の飾り(接頭辞)として捨てる語 */
const NOISE = new Set(['j', 'bip', 'bip01', 'bip001', 'c', 'def', 'cc', 'base', 'mixamorig', 'b', 'bone', 'armature', 'root']);

const SIDELESS: Record<string, MappedBone> = {
  hips: 'hips', hip: 'hips', pelvis: 'hips',
  spine: 'spine', chest: 'chest', upperchest: 'upperChest',
  neck: 'neck', neck01: 'neck', neck1: 'neck',
  head: 'head',
};

const SIDED: Record<string, 'Shoulder' | 'UpperArm' | 'LowerArm' | 'Hand' | 'UpperLeg' | 'LowerLeg' | 'Foot' | 'Toes'> = {
  shoulder: 'Shoulder', clavicle: 'Shoulder', collar: 'Shoulder',
  upperarm: 'UpperArm', arm: 'UpperArm', uparm: 'UpperArm',
  lowerarm: 'LowerArm', forearm: 'LowerArm', elbow: 'LowerArm',
  hand: 'Hand', wrist: 'Hand',
  upperleg: 'UpperLeg', upleg: 'UpperLeg', thigh: 'UpperLeg',
  lowerleg: 'LowerLeg', leg: 'LowerLeg', calf: 'LowerLeg', shin: 'LowerLeg', knee: 'LowerLeg',
  foot: 'Foot', ankle: 'Foot',
  toes: 'Toes', toe: 'Toes', toebase: 'Toes', ball: 'Toes',
};

/** 名前を語に分ける(キャメルケース・区切り記号・名前空間に対応) */
export function tokenize(name: string): string[] {
  let n = name.replace(/^.*[:|]/, ''); // 名前空間 "mixamorig:Hips" → "Hips"
  n = n.replace(/^mixamorig\d*/i, '');
  n = n.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  return n
    .split(/[\s_.\-]+/)
    .map((t) => t.toLowerCase())
    .filter((t) => t.length > 0);
}

export interface Classified {
  bone: MappedBone;
  /** spine の番号付き(spine1, spine_02 など)は後でまとめて決める */
  spineIndex?: number;
}

/** 1 本の骨の名前を分類する。人型の骨でなければ null */
export function classify(name: string): Classified | null {
  const tokens = tokenize(name);
  if (tokens.some((t) => SKIP.has(t))) return null;
  let side: 'left' | 'right' | null = null;
  const rest: string[] = [];
  for (const t of tokens) {
    if (t === 'l' || t === 'left') side = 'left';
    else if (t === 'r' || t === 'right') side = 'right';
    else if (!NOISE.has(t)) rest.push(t);
  }
  const base = rest.join('');
  if (!base) return null;

  const spine = /^spine(\d+)$/.exec(base);
  if (spine && !side) return { bone: 'spine', spineIndex: Number(spine[1]) };
  if (!side && SIDELESS[base]) return { bone: SIDELESS[base], spineIndex: base === 'spine' ? 0 : undefined };
  if (side && SIDED[base]) return { bone: `${side}${SIDED[base]}` as MappedBone };
  return null;
}

/**
 * 骨の名前の一覧から対応表を作る。名前は骨格の根元から順に並んでいる前提(最初に見つかったものを使う)。
 * 番号付きの spine は小さい順に spine → chest → upperChest に割り当てる
 * (Mixamo の Spine / Spine1 / Spine2、Unreal の spine_01 / 02 / 03 など)。
 */
export function buildBoneMap(names: string[]): Map<MappedBone, string> {
  const map = new Map<MappedBone, string>();
  const spines: { name: string; index: number }[] = [];
  for (const name of names) {
    const c = classify(name);
    if (!c) continue;
    if (c.bone === 'spine' && c.spineIndex !== undefined) {
      spines.push({ name, index: c.spineIndex });
      continue;
    }
    if (!map.has(c.bone)) map.set(c.bone, name);
  }
  spines.sort((a, b) => a.index - b.index);
  const order: MappedBone[] = ['spine', 'chest', 'upperChest'];
  for (const s of spines) {
    const slot = order.find((b) => !map.has(b));
    if (slot) map.set(slot, s.name);
  }
  return map;
}

/** プレビューに最低限必要な骨 */
export const REQUIRED_BONES: MappedBone[] = [
  'hips', 'spine', 'head',
  'leftUpperArm', 'leftLowerArm', 'rightUpperArm', 'rightLowerArm',
  'leftUpperLeg', 'leftLowerLeg', 'rightUpperLeg', 'rightLowerLeg',
];
