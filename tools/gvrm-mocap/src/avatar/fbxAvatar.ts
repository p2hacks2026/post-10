// FBX の人型モデルを読み込み、モーションを載せ替えられる状態にする。
import { Bone, Box3, Group, LoadingManager, Object3D, SkeletonHelper, SkinnedMesh, Vector3 } from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { buildBoneMap, REQUIRED_BONES, type MappedBone } from './boneMap';
import { HumanoidRetarget, modelFrame } from './retarget';

export interface FbxAvatar {
  root: Group;
  rig: HumanoidRetarget;
  /** メッシュがない(骨だけの)FBX のときの骨の表示 */
  helper: SkeletonHelper | null;
  /** 見つかった対応ボーン(VRM 名 → FBX の骨の名前) */
  mapping: Map<MappedBone, string>;
  hasMesh: boolean;
}

const BONE_LABEL: Partial<Record<MappedBone, string>> = {
  hips: '腰', spine: '背骨', head: '頭',
  leftUpperArm: '左上腕', leftLowerArm: '左前腕', rightUpperArm: '右上腕', rightLowerArm: '右前腕',
  leftUpperLeg: '左太もも', leftLowerLeg: '左すね', rightUpperLeg: '右太もも', rightLowerLeg: '右すね',
};

/**
 * @param url FBX の URL
 * @param resources 一緒に選ばれたファイル(テクスチャなど)。ファイル名(小文字)→ URL
 */
export async function loadFbxAvatar(url: string, resources = new Map<string, string>()): Promise<FbxAvatar> {
  // FBX の中で参照されているテクスチャのパスを、一緒に選ばれたファイルに差し替える
  const manager = new LoadingManager();
  manager.setURLModifier((u) => {
    const base = decodeURIComponent(u.split(/[\\/]/).pop()!.split('?')[0]).toLowerCase();
    return resources.get(base) ?? u;
  });
  const model = await new FBXLoader(manager).loadAsync(url);
  model.animations = []; // モデルに入っているアニメーションは使わない

  let hasMesh = false;
  const boneObjects: Object3D[] = [];
  model.traverse((o) => {
    o.frustumCulled = false;
    if ((o as SkinnedMesh).isSkinnedMesh) hasMesh = true;
    if ((o as Bone).isBone) boneObjects.push(o);
  });
  if (boneObjects.length === 0) throw new Error('ボーン(骨格)が入っていない FBX です');

  const mapping = buildBoneMap(boneObjects.map((o) => o.name));
  const missing = REQUIRED_BONES.filter((b) => !mapping.has(b));
  if (missing.length) {
    throw new Error(`人型のボーンが見つかりませんでした: ${missing.map((b) => BONE_LABEL[b] ?? b).join('、')}`);
  }
  const bones = new Map<MappedBone, Object3D>();
  for (const [k, name] of mapping) bones.set(k, boneObjects.find((o) => o.name === name)!);

  const root = new Group();
  root.add(model);
  root.updateMatrixWorld(true);

  // 単位をそろえる: 背丈が 10 を超えるなら cm で作られているとみなして 1/100 にする
  const extent = () => {
    const box = hasMesh ? new Box3().setFromObject(model) : new Box3();
    if (box.isEmpty()) for (const o of boneObjects) box.expandByPoint(o.getWorldPosition(new Vector3()));
    return box;
  };
  if (extent().getSize(new Vector3()).y > 10) {
    root.scale.setScalar(0.01);
    root.updateMatrixWorld(true);
  }
  // 向きをそろえる: モデルの正面がカメラ側(+Z)を向くように回す
  const forward = new Vector3(0, 0, 1).applyQuaternion(modelFrame(bones));
  if (Math.abs(forward.y) < 0.7) {
    root.rotation.y = -Math.atan2(forward.x, forward.z);
    root.updateMatrixWorld(true);
  }
  // 足元を床(y = 0)に、腰を原点の真上に置く
  const box = extent();
  const hips = bones.get('hips')!.getWorldPosition(new Vector3());
  root.position.set(-hips.x, -box.min.y, -hips.z);
  root.updateMatrixWorld(true);

  const rig = new HumanoidRetarget(bones, 0);
  const helper = hasMesh ? null : new SkeletonHelper(model);
  return { root, rig, helper, mapping, hasMesh };
}

export function disposeObject(root: Object3D) {
  root.traverse((o) => {
    const mesh = o as SkinnedMesh;
    mesh.geometry?.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const m of mats) {
      for (const v of Object.values(m)) if (v && typeof v === 'object' && 'isTexture' in v) (v as { dispose(): void }).dispose();
      m.dispose();
    }
  });
}
