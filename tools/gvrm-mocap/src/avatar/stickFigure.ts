// アバターを読み込んでいないときの棒人間。書き出し用の基準骨格(skeleton.ts)と同じ形。
import * as THREE from 'three';
import type { VRMAnimation } from '@pixiv/three-vrm-animation';
import { FINGER_SKELETON, SKELETON, SKELETON_HIP_HEIGHT } from '../export/skeleton';
import { SOLVED_BONES, type FingerBoneName, type MotionFrame, type VrmBoneName } from '../types';

export class StickFigure extends THREE.Group {
  private bones = new Map<VrmBoneName, THREE.Object3D>();
  private hipHeight = SKELETON_HIP_HEIGHT;
  /** 指(手がオンで手が映ったときだけ見せる) */
  private fingerNodes = new Map<FingerBoneName, THREE.Object3D>();
  private fingerMeshes: THREE.Object3D[] = [];
  /** 顔の目・口・眉(顔がオンで顔が映ったときだけ見せる) */
  private face = new THREE.Group();
  private eyes = { left: new THREE.Mesh(), right: new THREE.Mesh() };
  private brows = { left: new THREE.Mesh(), right: new THREE.Mesh() };
  private mouth = new THREE.Mesh();

  constructor() {
    super();
    const jointMat = new THREE.MeshStandardMaterial({ color: 0xe8b04b });
    const boneMat = new THREE.MeshStandardMaterial({ color: 0xd0d4dc });
    const jointGeo = new THREE.SphereGeometry(0.03, 12, 8);

    for (const def of SKELETON) {
      const node = new THREE.Object3D();
      node.name = def.name;
      node.position.fromArray(def.name === 'hips' ? [0, SKELETON_HIP_HEIGHT, 0] : def.offset);
      node.add(new THREE.Mesh(jointGeo, jointMat));
      (def.parent ? this.bones.get(def.parent)! : this).add(node);
      this.bones.set(def.name, node);
    }
    // 親子の関節をつなぐ棒(末端は先端まで)
    const link = (parent: THREE.Object3D, to: THREE.Vector3) => {
      const len = to.length();
      if (len < 1e-4) return;
      const geo = new THREE.CylinderGeometry(0.015, 0.015, len, 8);
      geo.translate(0, len / 2, 0);
      const mesh = new THREE.Mesh(geo, boneMat);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().normalize());
      parent.add(mesh);
    };
    for (const def of SKELETON) {
      if (def.parent) link(this.bones.get(def.parent)!, new THREE.Vector3(...def.offset));
      if (def.end) link(this.bones.get(def.name)!, new THREE.Vector3(...def.end));
    }
    // 頭の目印(正面がわかるように鼻をつける)
    const head = this.bones.get('head')!;
    const face = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 12), boneMat);
    face.position.set(0, 0.1, 0);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.025, 0.06, 8), jointMat);
    nose.rotation.x = Math.PI / 2;
    nose.position.set(0, 0.1, 0.1);
    head.add(face, nose);

    // 指: 手の骨の子として、関節をつなぐ細い棒(手がオンのときだけ見せる)
    const fingerMat = new THREE.MeshStandardMaterial({ color: 0xd0d4dc });
    for (const def of FINGER_SKELETON) {
      const node = new THREE.Object3D();
      node.name = def.name;
      node.position.fromArray(def.offset);
      (this.fingerNodes.get(def.parent as FingerBoneName) ?? this.bones.get(def.parent as VrmBoneName)!).add(node);
      this.fingerNodes.set(def.name, node);
      const to = new THREE.Vector3(...def.end);
      const geo = new THREE.CylinderGeometry(0.006, 0.006, to.length(), 6);
      geo.translate(0, to.length() / 2, 0);
      const mesh = new THREE.Mesh(geo, fingerMat);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().normalize());
      mesh.visible = false;
      node.add(mesh);
      this.fingerMeshes.push(mesh);
    }

    // 顔: 目・口・眉。頭の球の表面に置く(アバターの左 = +X)
    const dark = new THREE.MeshStandardMaterial({ color: 0x15171c });
    const makeEye = () => new THREE.Mesh(new THREE.SphereGeometry(0.012, 10, 8), dark);
    this.eyes = { left: makeEye(), right: makeEye() };
    this.eyes.left.position.set(0.035, 0.12, 0.08);
    this.eyes.right.position.set(-0.035, 0.12, 0.08);
    const makeBrow = () => new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.006, 0.006), dark);
    this.brows = { left: makeBrow(), right: makeBrow() };
    this.brows.left.position.set(0.035, 0.145, 0.077);
    this.brows.right.position.set(-0.035, 0.145, 0.077);
    this.mouth = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.006), dark);
    this.mouth.position.set(0, 0.065, 0.083);
    this.face.add(this.eyes.left, this.eyes.right, this.brows.left, this.brows.right, this.mouth);
    this.face.visible = false;
    head.add(this.face);
  }

  setHipHeight(h: number) {
    this.hipHeight = h;
  }

  apply(m: MotionFrame) {
    for (const bone of SOLVED_BONES) this.bones.get(bone)!.quaternion.fromArray(m.rotations[bone]);
    const s = SKELETON_HIP_HEIGHT / this.hipHeight;
    this.bones.get('hips')!.position.set(m.hipsPosition[0] * s, m.hipsPosition[1] * s, m.hipsPosition[2] * s);
    if (m.fingers) for (const [name, node] of this.fingerNodes) node.quaternion.fromArray(m.fingers[name]);
    for (const mesh of this.fingerMeshes) mesh.visible = !!m.fingers;
    this.applyFace(m);
  }

  /** 表情を、目の開き・口の開き・眉の傾き・目の向きで見せる(棒人間では、まばたき・口・視線・眉が確認できる) */
  private applyFace(m: MotionFrame) {
    const e = m.expressions;
    this.face.visible = !!e;
    if (!e) return;
    // 左右の目: blink は両目、blinkLeft / blinkRight は片目(アバターの左 = +X)
    const closed = { left: Math.min(1, e.blink + e.blinkLeft), right: Math.min(1, e.blink + e.blinkRight) };
    for (const side of ['left', 'right'] as const) {
      const eye = this.eyes[side];
      const x = side === 'left' ? 0.035 : -0.035;
      eye.scale.y = 1 - 0.9 * closed[side];
      // 視線: ヨーが正(アバターの左)なら +X へ、ピッチが正(下)なら下へ、少しだけずらす
      eye.position.set(x + (e.lookYaw / 35) * 0.006, 0.12 - (e.lookPitch / 25) * 0.006, 0.08);
      // 眉: 驚きで上がり、怒りで内側(顔の中心側)が下がる
      const brow = this.brows[side];
      brow.position.y = 0.145 + 0.012 * (e.surprised / 0.6);
      brow.rotation.z = (side === 'left' ? 1 : -1) * 0.5 * (e.angry / 0.6);
    }
    // 口: 開くほど縦に伸び、横は ee / ih で広がり、ou / oh で縮む
    this.mouth.scale.set(0.03 + 0.02 * (e.ee + e.ih) - 0.012 * (e.ou + e.oh), 0.004 + 0.03 * (e.aa + 0.6 * e.oh + 0.4 * e.ih + 0.2 * e.ee + 0.3 * e.ou), 1);
  }

  /** 今の姿勢を MotionFrame にする(腰の高さ 0.9 m の体型での値)。VRMA を FBX で再生するときの中継に使う */
  toMotionFrame(): MotionFrame {
    const rotations = {} as MotionFrame['rotations'];
    for (const bone of SOLVED_BONES) {
      const q = this.bones.get(bone)!.quaternion;
      rotations[bone] = [q.x, q.y, q.z, q.w];
    }
    const p = this.bones.get('hips')!.position;
    return { t: 0, rotations, hipsPosition: [p.x, p.y, p.z], confidence: 1 };
  }

  /** VRMA を棒人間で再生するためのクリップ */
  clipFromVRMA(anim: VRMAnimation): THREE.AnimationClip {
    const tracks: THREE.KeyframeTrack[] = [];
    for (const [name, track] of anim.humanoidTracks.rotation) {
      if (this.bones.has(name as VrmBoneName)) {
        const t = track.clone();
        t.name = `${name}.quaternion`;
        tracks.push(t);
      }
    }
    for (const [name, track] of anim.humanoidTracks.rotation) {
      if (this.fingerNodes.has(name as FingerBoneName)) {
        const t = track.clone();
        t.name = `${name}.quaternion`;
        tracks.push(t);
        this.fingerMeshes.forEach((mesh) => (mesh.visible = true));
      }
    }
    const hips = anim.humanoidTracks.translation.get('hips');
    if (hips) {
      const t = hips.clone();
      const s = SKELETON_HIP_HEIGHT / (anim.restHipsPosition.y || SKELETON_HIP_HEIGHT);
      t.values = t.values.map((v) => v * s);
      t.name = 'hips.position';
      tracks.push(t);
    }
    return new THREE.AnimationClip('vrma', anim.duration, tracks);
  }
}
