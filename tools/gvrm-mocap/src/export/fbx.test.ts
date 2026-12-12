import { describe, expect, it } from 'vitest';
import { AnimationClip, Euler, Quaternion, QuaternionKeyframeTrack, VectorKeyframeTrack, type Group } from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { bake } from './resample';
import { exportMixamoFBX, exportMixamoFBXBinary } from './fbx';
import { SKELETON } from './skeleton';
import { SOLVED_BONES, type MotionFrame, type Quat, type VrmBoneName } from '../types';

const deg = (d: number) => (d * Math.PI) / 180;
const quat = (x: number, y: number, z: number): Quat => {
  const q = new Quaternion().setFromEuler(new Euler(deg(x), deg(y), deg(z)));
  return [q.x, q.y, q.z, q.w];
};

/**
 * 角度の変換とつなぎ直しを確かめるための動き:
 * hips は Y 軸まわりに 6°/フレームで 240° 回り(Euler の y が ±90° を越える)、
 * neck は Y 軸 170° のひねりを含み、腕は大きく振れる。
 */
function makeFrames(): MotionFrame[] {
  const frames: MotionFrame[] = [];
  for (let i = 0; i < 41; i++) {
    const rotations = Object.fromEntries(SOLVED_BONES.map((b) => [b, [0, 0, 0, 1]])) as Record<VrmBoneName, Quat>;
    rotations.hips = quat(0, i * 6, 0);
    rotations.neck = quat(10, 170 - i, 20);
    rotations.leftUpperArm = quat(30, 0, -60 + 3 * i);
    rotations.rightLowerArm = quat(0, 170, 0);
    rotations.leftUpperLeg = quat(-80 + 4 * i, 100, 10);
    frames.push({ t: i / 30, rotations, hipsPosition: [0.5 + 0.01 * i, 0.95, -0.02 * i], confidence: 1 });
  }
  return frames;
}

const frames = bake(makeFrames(), { fps: 30, rootMode: 'move' });
const opt = { hipHeight: 0.95, fps: 30 };

const parsers: [string, () => Group][] = [
  ['ASCII', () => new FBXLoader().parse(new TextEncoder().encode(exportMixamoFBX(frames, opt)).buffer as ArrayBuffer, '')],
  ['binary', () => new FBXLoader().parse(exportMixamoFBXBinary(frames, opt), '')],
];

describe.each(parsers)('FBX の書き出し(%s)を three.js の FBXLoader で読む', (_, parse) => {
  const group = parse();
  const clip = AnimationClip.findByName(group.animations, 'mixamo.com');
  const mixamoName = (b: VrmBoneName) => `mixamorig${SKELETON.find((s) => s.name === b)!.bvhName}`;

  it('mixamo.com のクリップと mixamorigHips があり、骨は 25 本、腰の高さが cm で入っている', () => {
    expect(clip).toBeTruthy();
    const hips = group.getObjectByName('mixamorigHips')!;
    expect(hips.position.y).toBeCloseTo(95, 3);
    const bones: string[] = [];
    group.traverse((o) => o.name.startsWith('mixamorig') && bones.push(o.name));
    expect(bones.length).toBe(25);
    expect(bones).toEqual(expect.arrayContaining(['mixamorigSpine2', 'mixamorigLeftShoulder', 'mixamorigRightToe_End', 'mixamorigHeadTop_End']));
    expect(group.getObjectByName('mixamorigLeftToe_End')!.getWorldPosition(hips.position.clone()).y).toBeCloseTo(0, 3); // つま先が床
  });

  it('全フレームにキーがあり、時刻が一致する(間引きなし)', () => {
    const arm = clip.tracks.find((t) => t.name === `${mixamoName('leftUpperArm')}.quaternion`)!;
    expect(arm.times.length).toBe(frames.length);
    frames.forEach((f, k) => expect(arm.times[k]).toBeCloseTo(f.t, 6));
    expect(clip.tracks.filter((t) => t.name.endsWith('.quaternion')).length).toBe(SOLVED_BONES.length);
    expect(clip.tracks.filter((t) => t.name.endsWith('.position')).map((t) => t.name)).toEqual(['mixamorigHips.position']);
  });

  it('回転が元の MotionFrame と 0.1° 未満で一致する(ひねり・Y 240° 回転を含む)', () => {
    for (const bone of SOLVED_BONES) {
      const track = clip.tracks.find((t) => t.name === `${mixamoName(bone)}.quaternion`) as QuaternionKeyframeTrack;
      let worst = 0;
      frames.forEach((f, k) => {
        const got = new Quaternion().fromArray(track.values as unknown as number[], k * 4);
        worst = Math.max(worst, got.angleTo(new Quaternion(...f.rotations[bone])));
      });
      expect(worst, bone).toBeLessThan(deg(0.1));
    }
  });

  it('Hips の位置が cm で一致する', () => {
    const track = clip.tracks.find((t) => t.name === 'mixamorigHips.position') as VectorKeyframeTrack;
    frames.forEach((f, k) => {
      for (let a = 0; a < 3; a++) expect(track.values[k * 3 + a]).toBeCloseTo(f.hipsPosition[a] * 100, 2);
    });
  });

  it('GVRM の loadMixamoAnimation と同じ計算で、VRM の正規化ボーンの元のローカル回転に戻る', () => {
    group.updateMatrixWorld(true);
    const [worldInv, parentWorld, c] = [new Quaternion(), new Quaternion(), new Quaternion()];
    for (const bone of SOLVED_BONES) {
      const track = clip.tracks.find((t) => t.name === `${mixamoName(bone)}.quaternion`) as QuaternionKeyframeTrack;
      const node = group.getObjectByName(mixamoName(bone))!;
      node.getWorldQuaternion(worldInv).invert();
      node.parent!.getWorldQuaternion(parentWorld);
      frames.forEach((f, k) => {
        c.fromArray(track.values as unknown as number[], k * 4).premultiply(parentWorld).multiply(worldInv);
        expect(c.angleTo(new Quaternion(...f.rotations[bone])), `${bone} #${k}`).toBeLessThan(deg(0.1));
      });
    }
  });
});

describe('FBX の形式', () => {
  it('ASCII は FBX 7.4・cm・Y が上で、アニメーションの名前が決まっている', () => {
    const text = exportMixamoFBX(frames, opt);
    expect(text).toContain('FBXVersion: 7400');
    expect(text).toContain('"UnitScaleFactor","double","Number","",1\n');
    expect(text).toContain('AnimationStack:');
    expect(text).toContain('"AnimStack::mixamo.com"');
    expect(text).toContain('"AnimLayer::BaseLayer"');
    expect(text).toContain('"Model::mixamorig:Hips"');
  });
  it('binary は Kaydara のヘッダーと 16 バイト境界のフッターを持つ', () => {
    const buf = exportMixamoFBXBinary(frames, opt);
    expect(new TextDecoder().decode(new Uint8Array(buf, 0, 18))).toBe('Kaydara FBX Binary');
    expect(new DataView(buf).getUint32(23, true)).toBe(7400);
    expect(buf.byteLength % 16).toBe(0);
  });
  it('フレームが空なら書き出さない', () => {
    expect(() => exportMixamoFBX([], opt)).toThrow();
  });
});
