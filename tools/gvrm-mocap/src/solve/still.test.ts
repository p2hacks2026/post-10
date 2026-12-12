import { describe, expect, it } from 'vitest';
import { AnimationClip, Euler, Quaternion, type QuaternionKeyframeTrack } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { VRMAnimationLoaderPlugin, type VRMAnimation } from '@pixiv/three-vrm-animation';
import { mirrorFrame, solveSequence } from './solver';
import { correctBackFrame } from './facing';
import { stillFrames } from '../record/photo';
import { bake } from '../export/resample';
import { exportVRMA } from '../export/vrma';
import { exportMixamoFBXBinary } from '../export/fbx';
import { SKELETON } from '../export/skeleton';
import { forwardKinematics, toRawFrame } from '../test/synthetic';
import { handObservation, handParams } from '../test/syntheticHand';
import { BLEND_USED } from './expressions';
import type { MotionFrame, Quat, RawFrame, SolverOptions } from '../types';

const deg = (d: number) => (d * Math.PI) / 180;
const eul = (x: number, y: number, z: number) => new Quaternion().setFromEuler(new Euler(deg(x), deg(y), deg(z)));
const OPTIONS: SolverOptions = { horizontalFov: 60, mirror: false, hands: true, face: true };
const FLEX = handParams({ flex: { Index: [60, 70, 40], Middle: [50, 60, 30] }, thumb: [30, 30] });

/** 左右で違うポーズ(左腕を上げ、右肘を曲げる)に、手と顔の観測を付けた 1 コマ。反転したかどうかが結果に出るように */
function photoFrame(): RawFrame {
  const f = toRawFrame(forwardKinematics({ leftUpperArm: eul(0, 0, 50), rightLowerArm: eul(0, 60, 0) }));
  return {
    ...f,
    hands: { left: handObservation('left', eul(0, 0, 20), FLEX), right: handObservation('right', new Quaternion(), handParams({})) },
    face: { blend: { ...Object.fromEntries(BLEND_USED.map((k) => [k, 0])), jawOpen: 0.6 } },
  };
}

/** 2 つの結果の、すべての骨(指を含む)の回転の差の最大(度)。acos を通すので、同じ回転でも 1e-5° 程度の誤差は出る */
function maxDiff(a: MotionFrame, b: MotionFrame): number {
  const pairs: [Quat, Quat][] = [
    ...Object.keys(a.rotations).map((k) => [a.rotations[k as keyof typeof a.rotations], b.rotations[k as keyof typeof b.rotations]] as [Quat, Quat]),
    ...Object.keys(a.fingers ?? {}).map((k) => [a.fingers![k as keyof typeof a.fingers], b.fingers![k as keyof typeof b.fingers]] as [Quat, Quat]),
  ];
  return Math.max(...pairs.map(([p, q]) => (new Quaternion(...p).angleTo(new Quaternion(...q)) * 180) / Math.PI));
}

describe('stillFrames', () => {
  it('1 秒・30 fps なら 31 コマで、t は 0〜1、中身は同じ', () => {
    const f = photoFrame();
    const frames = stillFrames(f, 1);
    expect(frames.length).toBe(31);
    expect(frames[0].t).toBe(0);
    expect(frames.at(-1)!.t).toBeCloseTo(1, 9);
    expect(frames.every((x) => x.world === f.world && x.hands === f.hands)).toBe(true);
  });

  it('とても短くても 2 コマ以上(書き出しの「範囲が短すぎます」に当たらない)', () => {
    expect(stillFrames(photoFrame(), 0.01).length).toBe(2);
  });
});

describe('静止したクリップの当てはめ(still)', () => {
  const frames = stillFrames(photoFrame(), 1);

  it('先頭のコマから、落ち着いたポーズ(指・表情を含む)になり、全部のコマが同じ', () => {
    const out = solveSequence(frames, null, { ...OPTIONS, still: { back: false } });
    expect(out.length).toBe(frames.length);
    expect(out[0].fingers).toBeDefined();
    expect(out[0].expressions?.aa).toBeGreaterThan(0);
    for (const m of out) expect(m.rotations).toEqual(out[0].rotations);
    expect(out.at(-1)!.fingers).toEqual(out[0].fingers);
    expect(out[0].expressions).toEqual(out.at(-1)!.expressions);
    // 同じコマを 3 秒ふつうに当てはめた最後(十分に落ち着いた形)と同じ
    const settled = solveSequence(stillFrames(photoFrame(), 3), null, OPTIONS).at(-1)!;
    expect(maxDiff(out[0], settled)).toBeLessThan(0.5);
  });

  it('still なしだと先頭のコマの指はまだ落ち着いていない(still が要る理由)', () => {
    const plain = solveSequence(frames, null, OPTIONS);
    expect(maxDiff(plain[0], plain.at(-1)!)).toBeGreaterThan(5);
  });

  it('後ろ向きとして扱う = 左右と奥行きを反転したコマを、頭の後ろの手の補正なしで当てはめたもの', () => {
    const back = solveSequence(frames, null, { ...OPTIONS, still: { back: true } })[0];
    const manual = solveSequence(stillFrames(correctBackFrame(frames[0]), 1), null, { ...OPTIONS, fixHandsBehindHead: false, still: { back: false } })[0];
    expect(maxDiff(back, manual)).toBeLessThan(1e-3);
    expect(maxDiff(back, solveSequence(frames, null, { ...OPTIONS, still: { back: false } })[0])).toBeGreaterThan(5);
  });

  it('鏡写しの設定に従う(動画と同じく、当てはめの前に左右を入れ替える)', () => {
    const mirrored = solveSequence(frames, null, { ...OPTIONS, mirror: true, still: { back: false } })[0];
    const manual = solveSequence(stillFrames(mirrorFrame(frames[0]), 1), null, { ...OPTIONS, still: { back: false } })[0];
    expect(maxDiff(mirrored, manual)).toBeLessThan(1e-3);
    expect(maxDiff(mirrored, solveSequence(frames, null, { ...OPTIONS, still: { back: false } })[0])).toBeGreaterThan(5);
  });
});

describe('静止したクリップの書き出し(最初と最後のキーの回転が同じ)', () => {
  const baked = bake(solveSequence(stillFrames(photoFrame(), 1), null, { ...OPTIONS, still: { back: false } }), { fps: 30, rootMode: 'move' });
  const firstLast = (track: QuaternionKeyframeTrack) => {
    const v = track.values as unknown as number[];
    return [new Quaternion().fromArray(v, 0), new Quaternion().fromArray(v, v.length - 4)];
  };
  /** 成分ごとの差の最大(角度は acos で誤差が膨らむので、値そのものを比べる) */
  const componentDiff = (a: Quaternion, b: Quaternion) => Math.max(...a.toArray().map((v, i) => Math.abs(v - b.toArray()[i])));

  it('VRMA', async () => {
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
    const gltf = await loader.parseAsync(exportVRMA(baked, { hipHeight: 0.95, fps: 30 }), '');
    const anim = (gltf.userData.vrmAnimations as VRMAnimation[])[0];
    for (const bone of ['leftUpperArm', 'rightLowerArm', 'leftIndexProximal'] as const) {
      const [a, b] = firstLast(anim.humanoidTracks.rotation.get(bone) as QuaternionKeyframeTrack);
      expect(componentDiff(a, b)).toBeLessThan(1e-6);
      expect(a.angleTo(new Quaternion())).toBeGreaterThan(deg(5)); // 曲げたポーズが入っている
    }
  });

  it('FBX(binary)', () => {
    const group = new FBXLoader().parse(exportMixamoFBXBinary(baked, { hipHeight: 0.95, fps: 30 }), '');
    const clip = AnimationClip.findByName(group.animations, 'mixamo.com');
    for (const bone of ['leftUpperArm', 'rightLowerArm'] as const) {
      const name = `mixamorig${SKELETON.find((s) => s.name === bone)!.bvhName}.quaternion`;
      const track = clip.tracks.find((t) => t.name === name) as QuaternionKeyframeTrack;
      expect(track.times.length).toBe(baked.length);
      const [a, b] = firstLast(track);
      expect(componentDiff(a, b)).toBeLessThan(1e-6);
    }
  });
});
