// 任意の人型の骨格(FBX など)にモーションを載せ替える。
//
// モーションは「VRM の T ポーズ(正面 +Z、左 +X)を基準にした回転」で持っている。
// モデルごとに違うものを、読み込み時に次のように吸収する:
//   - 向き: 左右の肩(股関節)と腰→頭から、モデルの「左・上・前」の座標系 M を求める
//   - 初期姿勢: A ポーズなど T ポーズでない骨は、骨の向き(関節→次の関節)を T ポーズの向きへ
//     回す補正を求め、「仮想 T ポーズ」の向きを作る
//   - 骨ごとのローカル軸の違い: 回転はワールドで合わせてから、親に対するローカルへ直す
// 各フレームでは、骨のワールド回転 = M・(VRM でのワールド回転)・M⁻¹・(仮想 T ポーズの向き) にする。
import { Object3D, Quaternion, Vector3, Matrix4 } from 'three';
import type { MotionFrame, Quat, VrmBoneName } from '../types';
import type { MappedBone } from './boneMap';
import { bodyFromBones, type AvatarBody } from './calibration';

const Q = (a: Quat) => new Quaternion(a[0], a[1], a[2], a[3]);

/** VRM の T ポーズでの骨の向き(VRM 座標系)と、向きを測る相手の骨 */
const DIRECTIONS: Partial<Record<VrmBoneName, { dir: [number, number, number]; to: MappedBone[] }>> = {
  spine: { dir: [0, 1, 0], to: ['chest', 'upperChest', 'neck'] },
  chest: { dir: [0, 1, 0], to: ['upperChest', 'neck'] },
  neck: { dir: [0, 1, 0], to: ['head'] },
  leftUpperArm: { dir: [1, 0, 0], to: ['leftLowerArm'] },
  leftLowerArm: { dir: [1, 0, 0], to: ['leftHand'] },
  rightUpperArm: { dir: [-1, 0, 0], to: ['rightLowerArm'] },
  rightLowerArm: { dir: [-1, 0, 0], to: ['rightHand'] },
  leftUpperLeg: { dir: [0, -1, 0], to: ['leftLowerLeg'] },
  leftLowerLeg: { dir: [0, -1, 0], to: ['leftFoot'] },
  rightUpperLeg: { dir: [0, -1, 0], to: ['rightLowerLeg'] },
  rightLowerLeg: { dir: [0, -1, 0], to: ['rightFoot'] },
};

/** 動かす骨(親から順に並べる。親のワールド回転を先に確定させるため) */
const DRIVEN: VrmBoneName[] = [
  'hips', 'spine', 'chest', 'neck', 'head',
  'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot',
];

/** VRM の骨の親(モーションのワールド回転を組み立てるため) */
const VRM_PARENT: Record<VrmBoneName, VrmBoneName | null> = {
  hips: null, spine: 'hips', chest: 'spine', neck: 'chest', head: 'neck',
  leftUpperArm: 'chest', leftLowerArm: 'leftUpperArm', leftHand: 'leftLowerArm',
  rightUpperArm: 'chest', rightLowerArm: 'rightUpperArm', rightHand: 'rightLowerArm',
  leftUpperLeg: 'hips', leftLowerLeg: 'leftUpperLeg', leftFoot: 'leftLowerLeg',
  rightUpperLeg: 'hips', rightLowerLeg: 'rightUpperLeg', rightFoot: 'rightLowerLeg',
};

const worldPos = (o: Object3D) => o.getWorldPosition(new Vector3());
const worldQuat = (o: Object3D) => o.getWorldQuaternion(new Quaternion());

/** 骨の位置から、モデルの「左・上・前」の座標系(ワールド)を求める */
export function modelFrame(bones: Map<MappedBone, Object3D>): Quaternion {
  const p = (b: MappedBone) => worldPos(bones.get(b)!);
  const left = bones.has('leftUpperArm') && bones.has('rightUpperArm')
    ? p('leftUpperArm').sub(p('rightUpperArm'))
    : p('leftUpperLeg').sub(p('rightUpperLeg'));
  const up = p('head').sub(p('hips'));
  const x = left.normalize();
  const y = up.sub(x.clone().multiplyScalar(up.dot(x))).normalize();
  const z = new Vector3().crossVectors(x, y);
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
}

export class HumanoidRetarget {
  private frameQ: Quaternion;
  private frameQInv: Quaternion;
  private tpose = new Map<VrmBoneName, Quaternion>();
  private restLocal = new Map<Object3D, Quaternion>();
  private hipsRestWorld: Vector3;
  private hipsRestLocal: Vector3;
  /** モデルの腰の高さ(ワールド単位) */
  readonly hipHeight: number;
  /** 脚の寸法(VRM 空間・ワールド単位)。休め姿勢で測る。アバター側の足の固定(calibration.ts)で使う */
  readonly body: AvatarBody | null;

  /**
   * @param bones 対応表(MappedBone → 骨)
   * @param groundY 足元の高さ(ワールド)
   */
  constructor(private bones: Map<MappedBone, Object3D>, groundY: number) {
    const hips = bones.get('hips')!;
    hips.parent?.updateWorldMatrix(true, true);
    hips.updateWorldMatrix(false, true);
    this.frameQ = modelFrame(bones);
    this.frameQInv = this.frameQ.clone().invert();

    for (const name of DRIVEN) {
      const bone = bones.get(name);
      if (!bone) continue;
      this.restLocal.set(bone, bone.quaternion.clone());
      const rest = worldQuat(bone);
      const spec = DIRECTIONS[name];
      const child = spec?.to.map((c) => bones.get(c)).find(Boolean);
      if (spec && child) {
        // 今の骨の向き → T ポーズでの向き へ回す補正(ねじれは変えない最小の回転)
        const current = worldPos(child).sub(worldPos(bone)).normalize();
        const wanted = new Vector3(...spec.dir).applyQuaternion(this.frameQ);
        this.tpose.set(name, new Quaternion().setFromUnitVectors(current, wanted).multiply(rest));
      } else {
        this.tpose.set(name, rest);
      }
    }
    this.hipsRestWorld = worldPos(hips);
    this.hipsRestLocal = hips.position.clone();
    this.hipHeight = Math.max(1e-3, this.hipsRestWorld.y - groundY);

    // 脚の寸法: 親の骨からの位置を、モデルの座標系からモーションの座標系(VRM)に直す
    const rel = (child: MappedBone, parent: MappedBone) => worldPos(bones.get(child)!).sub(worldPos(bones.get(parent)!)).applyQuaternion(this.frameQInv).toArray();
    // 太もも・すねは、apply で「仮想 T ポーズ」の真下を向くので、休め姿勢で開いていても長さだけを使って真下とする
    const down = (v: number[]) => [0, -Math.hypot(...v), 0];
    const leg = (side: 'left' | 'right') => ({
      upper: rel(`${side}UpperLeg`, 'hips'),
      lower: down(rel(`${side}LowerLeg`, `${side}UpperLeg`)),
      foot: down(rel(`${side}Foot`, `${side}LowerLeg`)),
    });
    // 足の骨は必須ではない(なければ、アバター側の足の固定はしない)
    const hasLegs = (['left', 'right'] as const).every((side) => bones.has(`${side}UpperLeg`) && bones.has(`${side}LowerLeg`) && bones.has(`${side}Foot`));
    if (hasLegs) {
      const [l, r] = [leg('left'), leg('right')];
      this.body = bodyFromBones(this.hipHeight, {
        upper: { left: l.upper, right: r.upper },
        lower: { left: l.lower, right: r.lower },
        foot: { left: l.foot, right: r.foot },
      });
    } else this.body = null;
  }

  /** 骨を読み込み時の姿勢に戻す */
  reset() {
    for (const [bone, q] of this.restLocal) bone.quaternion.copy(q);
    this.bones.get('hips')!.position.copy(this.hipsRestLocal);
  }

  /**
   * 1 フレーム分のモーションを骨に書き込む
   * @param motionHipHeight モーションの元の人の腰の高さ(m)。体格差の換算に使う
   */
  apply(m: MotionFrame, motionHipHeight: number) {
    // モーション側(VRM 座標系)の各骨のワールド回転
    const vw = new Map<VrmBoneName, Quaternion>();
    for (const name of DRIVEN) {
      const parent = VRM_PARENT[name];
      const local = Q(m.rotations[name]);
      vw.set(name, parent ? vw.get(parent)!.clone().multiply(local) : local);
    }

    const parentQ = new Quaternion();
    for (const name of DRIVEN) {
      const bone = this.bones.get(name);
      if (!bone) continue;
      const target = this.frameQ.clone().multiply(vw.get(name)!).multiply(this.frameQInv).multiply(this.tpose.get(name)!);
      if (bone.parent) {
        bone.parent.updateWorldMatrix(true, false);
        bone.parent.getWorldQuaternion(parentQ);
        bone.quaternion.copy(parentQ.invert().multiply(target));
      } else {
        bone.quaternion.copy(target);
      }
    }

    // 腰の位置: 腰の高さの比で体格差を換算し、モデルの向きに合わせてワールドで動かす
    const hips = this.bones.get('hips')!;
    const s = this.hipHeight / motionHipHeight;
    const delta = new Vector3(m.hipsPosition[0], m.hipsPosition[1] - motionHipHeight, m.hipsPosition[2])
      .multiplyScalar(s)
      .applyQuaternion(this.frameQ);
    const world = this.hipsRestWorld.clone().add(delta);
    if (hips.parent) {
      hips.parent.updateWorldMatrix(true, false);
      hips.position.copy(hips.parent.worldToLocal(world));
    } else {
      hips.position.copy(world);
    }
  }
}
