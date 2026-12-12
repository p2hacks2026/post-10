// Mixamo 形式の FBX を、VRMA と同じ形のデータ(three-vrm-animation の VRMAnimation)に変換する。
// こうすると、GVRM 以外(VRM・棒人間・FBX アバター)でも VRMA と同じ流れで再生でき、読み込み再生中の書き出しもそのまま動く。
// 回転の計算は three-vrm の公式サンプル loadMixamoAnimation(MIT)と同じ(GVRM の changeFBX も同じ計算)。
import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { VRMAnimation } from '@pixiv/three-vrm-animation';
import type { VRMHumanBoneName } from '@pixiv/three-vrm';
import { buildBoneMap } from './boneMap';

/** Mixamo の指の名前(Thumb1〜3 など)→ VRM の指の骨(Thumb1 は metacarpal) */
const FINGERS: Record<string, string[]> = {
  thumb: ['ThumbMetacarpal', 'ThumbProximal', 'ThumbDistal'],
  index: ['IndexProximal', 'IndexIntermediate', 'IndexDistal'],
  middle: ['MiddleProximal', 'MiddleIntermediate', 'MiddleDistal'],
  ring: ['RingProximal', 'RingIntermediate', 'RingDistal'],
  pinky: ['LittleProximal', 'LittleIntermediate', 'LittleDistal'],
};
const FINGER_RE = /(left|right)[_\s]?hand[_\s]?(thumb|index|middle|ring|pinky)[_\s]?([123])$/i;

/** FBX の単位(Mixamo・このツールの書き出しは cm)→ m。受け取る側は restHipsPosition との比しか使わないので、単位が違っても見た目は変わらない */
const CM = 0.01;

/** ノード名 → VRM の骨。体は boneMap.ts の推測(mixamorig: / mixamorig1: / 接頭辞なしに対応)、指は Mixamo の命名 */
function humanBones(root: THREE.Object3D): Map<string, VRMHumanBoneName> {
  const names: string[] = [];
  root.traverse((o) => o.name && names.push(o.name));
  const out = new Map<string, VRMHumanBoneName>();
  for (const [bone, name] of buildBoneMap(names)) out.set(name, bone as VRMHumanBoneName);
  for (const name of names) {
    const m = FINGER_RE.exec(name);
    if (m) out.set(name, `${m[1].toLowerCase()}${FINGERS[m[2].toLowerCase()][Number(m[3]) - 1]}` as VRMHumanBoneName);
  }
  return out;
}

export interface MixamoAnimation {
  anim: VRMAnimation;
  /** 腰の位置のトラックがあったか(なければ移動なしで再生される) */
  hasHips: boolean;
}

/**
 * 読み込んだ FBX(休め姿勢のまま)とそのクリップを VRMAnimation にする。
 * - 回転: 親の休め姿勢のワールド回転 × キー × 自分の休め姿勢のワールド回転の逆 = VRM 1.0 の正規化された骨の空間(正面 +Z)の回転。
 *   VRM 0.x の向きの違いは createVRMAnimationClip が直すので、ここではしない(二重にしない)
 * - 腰の位置: キーと restHipsPosition の両方に、親の休め姿勢のワールド変換を掛ける(Blender で書き出し直して Armature に回転・拡大縮小が
 *   入っていても、ワールドの向きにそろう。拡大縮小は比で打ち消し合う)。体格の換算は受け取る側に任せる
 */
export function mixamoToVRMAnimation(root: THREE.Object3D, clip: THREE.AnimationClip): MixamoAnimation {
  root.updateMatrixWorld(true);
  const bones = humanBones(root);
  const anim = new VRMAnimation();
  anim.duration = clip.duration;
  const parentQ = new THREE.Quaternion();
  const selfInv = new THREE.Quaternion();
  const q = new THREE.Quaternion();
  const v = new THREE.Vector3();
  let hasHips = false;
  for (const track of clip.tracks) {
    const dot = track.name.lastIndexOf('.');
    const [nodeName, prop] = [track.name.slice(0, dot), track.name.slice(dot + 1)];
    const bone = bones.get(nodeName);
    const node = root.getObjectByName(nodeName);
    if (!bone || !node?.parent) continue;
    if (prop === 'quaternion') {
      node.parent.getWorldQuaternion(parentQ);
      node.getWorldQuaternion(selfInv).invert();
      const values = new Float32Array(track.values.length);
      for (let i = 0; i < values.length; i += 4) q.fromArray(track.values, i).premultiply(parentQ).multiply(selfInv).toArray(values, i);
      anim.humanoidTracks.rotation.set(bone, new THREE.QuaternionKeyframeTrack(`${bone}.quaternion`, track.times, values));
    } else if (prop === 'position' && bone === 'hips') {
      const values = new Float32Array(track.values.length);
      for (let i = 0; i < values.length; i += 3) v.fromArray(track.values, i).applyMatrix4(node.parent.matrixWorld).multiplyScalar(CM).toArray(values, i);
      anim.humanoidTracks.translation.set('hips', new THREE.VectorKeyframeTrack('hips.position', track.times, values));
      hasHips = true;
    }
  }
  if (anim.humanoidTracks.rotation.size === 0) throw new Error('この FBX には、VRM の骨に対応する回転のトラックがありません(Mixamo などの人型の骨の名前が必要です)');
  const hipsNode = [...bones].find(([, b]) => b === 'hips')?.[0];
  if (hipsNode) root.getObjectByName(hipsNode)!.getWorldPosition(anim.restHipsPosition).multiplyScalar(CM);
  return { anim, hasHips };
}

/** FBX のファイルを読んで変換する。アニメーションは 'mixamo.com'、なければ最初のもの */
export function loadMixamoAnimation(data: ArrayBuffer): MixamoAnimation {
  const group = new FBXLoader().parse(data, '');
  const clip = THREE.AnimationClip.findByName(group.animations, 'mixamo.com') ?? group.animations[0];
  if (!clip) throw new Error('この FBX にはアニメーションがありません');
  return mixamoToVRMAnimation(group, clip);
}
