// BVH の書き出し。Blender の「ファイル > インポート > Motion Capture (.bvh)」で読み込める。
// 単位はセンチメートル(Mixamo などと同じ)。Blender で読み込むときは Scale を 0.01 にするとメートルになる。
// 回転チャンネルは Z X Y の順(R = Rz・Rx・Ry)。three.js の Euler 'ZXY' と同じ並び。
import { Euler, Quaternion } from 'three';
import type { FingerBoneName, MotionFrame, Quat } from '../types';
import { FINGER_SKELETON, SKELETON, SKELETON_HIP_HEIGHT, childrenOf, type SkeletonBone } from './skeleton';

const CM = 100;
const f = (v: number) => (Math.abs(v) < 1e-9 ? 0 : v).toFixed(4);
const RAD2DEG = 180 / Math.PI;

export interface BvhOptions {
  hipHeight: number;
  fps: number;
}

export function exportBVH(frames: MotionFrame[], opt: BvhOptions): string {
  if (frames.length === 0) throw new Error('書き出すフレームがありません');
  const scale = opt.hipHeight / SKELETON_HIP_HEIGHT;
  const lines: string[] = ['HIERARCHY'];
  /** 書いた順の関節。値の取り出し方と、ルートかどうか */
  const order: { rotation: (f: MotionFrame) => Quat; root: boolean }[] = [];
  // 指(手がオンで、手が映ったときだけ)
  const withFingers = frames.some((fr) => fr.fingers);
  const fingerKids = (name: string) => (withFingers ? FINGER_SKELETON.filter((b) => b.parent === name) : []);
  const writeFinger = (bone: (typeof FINGER_SKELETON)[number], depth: number) => {
    const pad = '  '.repeat(depth);
    const name: FingerBoneName = bone.name;
    order.push({ rotation: (fr) => fr.fingers?.[name] ?? [0, 0, 0, 1], root: false });
    lines.push(`${pad}JOINT ${bone.mixamoName}`, `${pad}{`, `${pad}  OFFSET ${bone.offset.map((v) => f(v * scale * CM)).join(' ')}`, `${pad}  CHANNELS 3 Zrotation Xrotation Yrotation`);
    const kids = fingerKids(name);
    for (const k of kids) writeFinger(k, depth + 1);
    if (kids.length === 0) lines.push(`${pad}  End Site`, `${pad}  {`, `${pad}    OFFSET ${bone.end.map((v) => f(v * scale * CM)).join(' ')}`, `${pad}  }`);
    lines.push(`${pad}}`);
  };

  const write = (bone: SkeletonBone, depth: number) => {
    const pad = '  '.repeat(depth);
    order.push({ rotation: (fr) => fr.rotations[bone.name], root: bone.parent === null });
    if (bone.parent === null) {
      lines.push(`ROOT ${bone.bvhName}`, `${pad}{`);
      // 位置チャンネルに絶対位置を書くので、ルートの OFFSET は 0(CMU・Mixamo の BVH と同じ流儀)
      lines.push(`${pad}  OFFSET 0 0 0`);
      lines.push(`${pad}  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation`);
    } else {
      lines.push(`${pad}JOINT ${bone.bvhName}`, `${pad}{`);
      lines.push(`${pad}  OFFSET ${bone.offset.map((v) => f(v * scale * CM)).join(' ')}`);
      lines.push(`${pad}  CHANNELS 3 Zrotation Xrotation Yrotation`);
    }
    const kids = childrenOf(bone.name);
    for (const k of kids) write(k, depth + 1);
    const fingers = fingerKids(bone.name);
    for (const k of fingers) writeFinger(k, depth + 1);
    if (kids.length === 0 && fingers.length === 0) {
      const end = bone.end ?? [0, 0.05, 0];
      lines.push(`${pad}  End Site`, `${pad}  {`, `${pad}    OFFSET ${end.map((v) => f(v * scale * CM)).join(' ')}`, `${pad}  }`);
    }
    lines.push(`${pad}}`);
  };
  write(SKELETON.find((b) => b.parent === null)!, 0);

  lines.push('MOTION', `Frames: ${frames.length}`, `Frame Time: ${(1 / opt.fps).toFixed(6)}`);
  const euler = new Euler();
  const q = new Quaternion();
  for (const frame of frames) {
    const values: string[] = [];
    for (const bone of order) {
      if (bone.root) values.push(...frame.hipsPosition.map((v) => f(v * CM)));
      euler.setFromQuaternion(q.set(...bone.rotation(frame)), 'ZXY');
      values.push(f(euler.z * RAD2DEG), f(euler.x * RAD2DEG), f(euler.y * RAD2DEG));
    }
    lines.push(values.join(' '));
  }
  return lines.join('\n') + '\n';
}
