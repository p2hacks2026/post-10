import { describe, expect, it } from 'vitest';
import { Euler, Quaternion, QuaternionKeyframeTrack, VectorKeyframeTrack } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { BVHLoader } from 'three/examples/jsm/loaders/BVHLoader.js';
import { VRMAnimationLoaderPlugin, type VRMAnimation } from '@pixiv/three-vrm-animation';
import { bake } from './resample';
import { exportVRMA } from './vrma';
import { exportBVH } from './bvh';
import { SOLVED_BONES, type MotionFrame, type Quat, type VrmBoneName } from '../types';

const deg = (d: number) => (d * Math.PI) / 180;
const quat = (x: number, y: number, z: number): Quat => {
  const q = new Quaternion().setFromEuler(new Euler(deg(x), deg(y), deg(z)));
  return [q.x, q.y, q.z, q.w];
};

/** 不規則な間隔(カメラ相当)で、腕を振りながら横に歩くモーション */
function makeFrames(): MotionFrame[] {
  const frames: MotionFrame[] = [];
  let t = 0;
  for (let i = 0; i < 40; i++) {
    t += i % 3 === 0 ? 0.04 : 0.03;
    const rotations = Object.fromEntries(SOLVED_BONES.map((b) => [b, [0, 0, 0, 1]])) as Record<VrmBoneName, Quat>;
    rotations.leftUpperArm = quat(0, 0, -60 + i);
    rotations.rightLowerArm = quat(0, 2 * i, 0);
    rotations.hips = quat(0, i, 0);
    frames.push({ t, rotations, hipsPosition: [0.5 + 0.01 * i, 0.95, -0.02 * i], confidence: 1 });
  }
  return frames;
}

describe('bake(固定 fps への変換)', () => {
  it('1/fps 秒ごとのフレームになり、移動は最初のフレームが原点になる', () => {
    const out = bake(makeFrames(), { fps: 30, rootMode: 'move' });
    expect(out[1].t - out[0].t).toBeCloseTo(1 / 30, 6);
    expect(out[0].hipsPosition[0]).toBeCloseTo(0, 6);
    expect(out[0].hipsPosition[1]).toBeCloseTo(0.95, 6);
    expect(out.at(-1)!.hipsPosition[0]).toBeGreaterThan(0.3);
  });
  it('In Place では前後左右の移動が消える', () => {
    const out = bake(makeFrames(), { fps: 60, rootMode: 'inplace' });
    expect(out.every((f) => f.hipsPosition[0] === 0 && f.hipsPosition[2] === 0)).toBe(true);
  });
  it('範囲指定で切り出せる', () => {
    const out = bake(makeFrames(), { fps: 30, rootMode: 'move', start: 0.5, end: 1.0 });
    expect(out.length).toBe(16);
    expect(out[0].t).toBe(0);
  });
});

describe('VRMA の書き出し', () => {
  it('three-vrm-animation で読み戻すと、同じ回転と移動になる', async () => {
    const baked = bake(makeFrames(), { fps: 30, rootMode: 'move' });
    const glb = exportVRMA(baked, { hipHeight: 0.95, fps: 30 });

    const loader = new GLTFLoader();
    loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
    const gltf = await loader.parseAsync(glb, '');
    const anim = (gltf.userData.vrmAnimations as VRMAnimation[])[0];

    expect(anim.restHipsPosition.y).toBeCloseTo(0.95, 5);
    expect(anim.duration).toBeCloseTo(baked.at(-1)!.t, 5);
    expect([...anim.humanoidTracks.rotation.keys()].sort()).toEqual([...SOLVED_BONES].sort());

    const arm = anim.humanoidTracks.rotation.get('leftUpperArm') as QuaternionKeyframeTrack;
    const k = 10;
    const got = new Quaternion().fromArray(arm.values as unknown as number[], k * 4);
    expect(got.angleTo(new Quaternion(...baked[k].rotations.leftUpperArm))).toBeLessThan(1e-3); // float32 の丸め(0.06°未満)

    const hips = anim.humanoidTracks.translation.get('hips') as VectorKeyframeTrack;
    expect(hips.values[k * 3]).toBeCloseTo(baked[k].hipsPosition[0], 5);
    expect(hips.values[k * 3 + 1]).toBeCloseTo(0.95, 5);
  });
});

describe('BVH の書き出し', () => {
  it('three.js の BVHLoader で読めて、回転が一致する', () => {
    const baked = bake(makeFrames(), { fps: 30, rootMode: 'move' });
    const text = exportBVH(baked, { hipHeight: 0.95, fps: 30 });
    const result = new BVHLoader().parse(text);
    expect(result.skeleton.bones.map((b) => b.name)).toContain('LeftForeArm');
    const track = result.clip.tracks.find((t) => t.name === 'RightForeArm.quaternion') as QuaternionKeyframeTrack;
    expect(track.times.length).toBe(baked.length);
    const k = 20;
    const got = new Quaternion().fromArray(track.values as unknown as number[], k * 4);
    expect(got.angleTo(new Quaternion(...baked[k].rotations.rightLowerArm))).toBeLessThan(1e-3);
    const pos = result.clip.tracks.find((t) => t.name === 'Hips.position') as VectorKeyframeTrack;
    expect(pos.values[k * 3 + 1]).toBeCloseTo(95, 2); // cm
  });
});
