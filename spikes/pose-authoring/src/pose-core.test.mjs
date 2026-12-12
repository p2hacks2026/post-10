// applyPoseApp（FE renderStill.ts の写し）と applyPoseReference（正しい適用）が、VRM のバージョンごとに同じ規則で適用することを確かめる。
// 規則: specs/002-oracle-web-mvp/contracts/pose-render.md「静止ポーズの適用（座標系とVRMのバージョン）」
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { applyPoseApp, applyPoseReference } from './pose-core.js';

const HUMANOID = new Set(['hips', 'leftUpperArm', 'rightUpperArm']);

function mockAvatar(metaVersion) {
  const nodes = Object.fromEntries([...HUMANOID].map((n) => [n, new THREE.Object3D()]));
  const hipPos0 = new THREE.Vector3(0.01, 0.94, -0.004);
  const vrm = {
    meta: metaVersion === undefined ? undefined : { metaVersion },
    hipPos0,
    humanoid: {
      getNormalizedBoneNode: (n) => nodes[n] ?? null,
      resetNormalizedPose: () => { for (const o of Object.values(nodes)) { o.quaternion.identity(); } nodes.hips.position.copy(hipPos0); },
      update() {},
    },
  };
  nodes.hips.position.copy(hipPos0);
  return { avatar: { character: { currentVrm: vrm, currentMixer: null }, update() {} }, nodes };
}

const A_POSE = {
  bones: { leftUpperArm: [0, 0, -0.5, 0.866025], rightUpperArm: [0, 0, 0.5, 0.866025], unknownBone: [0, 0, 0, 1] },
  hipsPosition: { yRatio: 0.98, inPlace: false, xzRatio: [0.05, -0.02] },
};
const q = (o) => o.quaternion.toArray().map((v) => Number(v.toFixed(6)));
const p = (o) => o.position.toArray().map((v) => Number(v.toFixed(6)));

for (const [label, ver, sign] of [['VRM 0.x', '0', -1], ['VRM 1.0', '1', 1], ['版が不明', 'x', 1], ['meta なし', undefined, 1]]) {
  test(`${label}: applyPoseApp は契約どおりに適用し、applyPoseReference と一致する`, () => {
    const a = mockAvatar(ver); applyPoseApp(a.avatar, A_POSE, HUMANOID);
    const r = mockAvatar(ver); applyPoseReference(r.avatar, A_POSE);
    assert.deepEqual(q(a.nodes.leftUpperArm), [0, 0, sign * -0.5, 0.866025].map((v) => Number(v.toFixed(6))));
    assert.deepEqual(q(a.nodes.rightUpperArm), [0, 0, sign * 0.5, 0.866025]);
    const h = a.nodes.hips.position;
    assert.equal(Number(h.y.toFixed(6)), Number((0.94 * 0.98).toFixed(6)));
    assert.equal(Number(h.x.toFixed(6)), Number((0.01 + sign * 0.05 * 0.94).toFixed(6)));
    assert.equal(Number(h.z.toFixed(6)), Number((-0.004 + sign * -0.02 * 0.94).toFixed(6)));
    for (const n of HUMANOID) { assert.deepEqual(q(a.nodes[n]), q(r.nodes[n]), n); assert.deepEqual(p(a.nodes[n]), p(r.nodes[n]), n); }
  });
}

test('inPlace のときは腰を水平に動かさない（VRM 0.x）', () => {
  const a = mockAvatar('0');
  applyPoseApp(a.avatar, { bones: {}, hipsPosition: { yRatio: 1, inPlace: true, xzRatio: [0.3, 0.3] } }, HUMANOID);
  assert.deepEqual(p(a.nodes.hips).slice(0, 1), [0.01]);
  assert.equal(Number(a.nodes.hips.position.z.toFixed(6)), -0.004);
});

test('入力の静止ポーズJSONを書き換えない', () => {
  const pose = structuredClone(A_POSE);
  applyPoseApp(mockAvatar('0').avatar, pose, HUMANOID);
  assert.deepEqual(pose, A_POSE);
});
