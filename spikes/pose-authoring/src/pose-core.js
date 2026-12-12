// 静止ポーズの抽出と適用（ブラウザ用ESM）。
// 抽出（extractStaticPoseFromFBX）は 2026-12-10〜11 の9ポーズ・プランク検証で使ったローカル検証ツールの実装を移植したもの。
// applyPoseApp は frontend/src/avatar/renderStill.ts の applyPose と同じ処理（本番アプリでの見え方の確認用）。PR #91（664d11c）の VRM 0.x 補正に合わせた。
import * as THREE from 'three';

/**
 * Mixamo rig name -> VRM Humanoid bone name map
 * Matches PR #35 frontend/src/avatar/vendor/gaussian-vrm/gvrm-format/vrm.js
 */
export const MIXAMO_VRM_RIG_MAP = {
  mixamorigHips: 'hips',
  mixamorigSpine: 'spine',
  mixamorigSpine1: 'chest',
  mixamorigSpine2: 'upperChest',
  mixamorigNeck: 'neck',
  mixamorigHead: 'head',
  mixamorigLeftShoulder: 'leftShoulder',
  mixamorigLeftArm: 'leftUpperArm',
  mixamorigLeftForeArm: 'leftLowerArm',
  mixamorigLeftHand: 'leftHand',
  mixamorigLeftHandThumb1: 'leftThumbMetacarpal',
  mixamorigLeftHandThumb2: 'leftThumbProximal',
  mixamorigLeftHandThumb3: 'leftThumbDistal',
  mixamorigLeftHandIndex1: 'leftIndexProximal',
  mixamorigLeftHandIndex2: 'leftIndexIntermediate',
  mixamorigLeftHandIndex3: 'leftIndexDistal',
  mixamorigLeftHandMiddle1: 'leftMiddleProximal',
  mixamorigLeftHandMiddle2: 'leftMiddleIntermediate',
  mixamorigLeftHandMiddle3: 'leftMiddleDistal',
  mixamorigLeftHandRing1: 'leftRingProximal',
  mixamorigLeftHandRing2: 'leftRingIntermediate',
  mixamorigLeftHandRing3: 'leftRingDistal',
  mixamorigLeftHandPinky1: 'leftLittleProximal',
  mixamorigLeftHandPinky2: 'leftLittleIntermediate',
  mixamorigLeftHandPinky3: 'leftLittleDistal',
  mixamorigRightShoulder: 'rightShoulder',
  mixamorigRightArm: 'rightUpperArm',
  mixamorigRightForeArm: 'rightLowerArm',
  mixamorigRightHand: 'rightHand',
  mixamorigRightHandPinky1: 'rightLittleProximal',
  mixamorigRightHandPinky2: 'rightLittleIntermediate',
  mixamorigRightHandPinky3: 'rightLittleDistal',
  mixamorigRightHandRing1: 'rightRingProximal',
  mixamorigRightHandRing2: 'rightRingIntermediate',
  mixamorigRightHandRing3: 'rightRingDistal',
  mixamorigRightHandMiddle1: 'rightMiddleProximal',
  mixamorigRightHandMiddle2: 'rightMiddleIntermediate',
  mixamorigRightHandMiddle3: 'rightMiddleDistal',
  mixamorigRightHandIndex1: 'rightIndexProximal',
  mixamorigRightHandIndex2: 'rightIndexIntermediate',
  mixamorigRightHandIndex3: 'rightIndexDistal',
  mixamorigRightHandThumb1: 'rightThumbMetacarpal',
  mixamorigRightHandThumb2: 'rightThumbProximal',
  mixamorigRightHandThumb3: 'rightThumbDistal',
  mixamorigLeftUpLeg: 'leftUpperLeg',
  mixamorigLeftLeg: 'leftLowerLeg',
  mixamorigLeftFoot: 'leftFoot',
  mixamorigLeftToeBase: 'leftToes',
  mixamorigRightUpLeg: 'rightUpperLeg',
  mixamorigRightLeg: 'rightLowerLeg',
  mixamorigRightFoot: 'rightFoot',
  mixamorigRightToeBase: 'rightToes',
};

function roundNum(v, decimals = 6) {
  const f = 10 ** decimals;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Build-time / dev-time extractor:
 * Extracts a VRM1-normalized static pose JSON from a loaded Three.js FBX asset at frameSeconds.
 * Does NOT depend on any target VRM or user body scale.
 */
export function extractStaticPoseFromFBX(
  fbxAsset,
  { clipName = 'mixamo.com', frameSeconds = 0, inPlace = false, decimals = 6 } = {}
) {
  fbxAsset.updateMatrixWorld(true);
  const clip =
    THREE.AnimationClip.findByName(fbxAsset.animations, clipName) ||
    fbxAsset.animations?.[0];
  if (!clip) {
    throw new Error(`No animation clip found in FBX (requested "${clipName}")`);
  }

  const clampedTime = Math.max(0, Math.min(Number(frameSeconds), clip.duration));
  const hipsRigNode = fbxAsset.getObjectByName('mixamorigHips');
  const motionHipsHeight = hipsRigNode ? Math.abs(hipsRigNode.position.y) : 100;

  const restRotationInverse = new THREE.Quaternion();
  const parentRestWorldRotation = new THREE.Quaternion();
  const q = new THREE.Quaternion();

  const bones = {};
  let hipsPosition = null;
  const unmappedTracks = [];

  for (const track of clip.tracks) {
    const [mixamoRigName, propertyName] = track.name.split('.');
    const vrmBoneName = MIXAMO_VRM_RIG_MAP[mixamoRigName];
    const mixamoRigNode = fbxAsset.getObjectByName(mixamoRigName);
    if (!vrmBoneName || !mixamoRigNode) {
      unmappedTracks.push(track.name);
      continue;
    }

    mixamoRigNode.getWorldQuaternion(restRotationInverse).invert();
    if (mixamoRigNode.parent) {
      mixamoRigNode.parent.getWorldQuaternion(parentRestWorldRotation);
    } else {
      parentRestWorldRotation.identity();
    }

    if (track instanceof THREE.QuaternionKeyframeTrack && propertyName === 'quaternion') {
      // Match loadMixamoAnimation: retarget each keyframe first, then interpolate via QuaternionLinearInterpolant
      const retargetedValues = new Float32Array(track.values.length);
      for (let i = 0; i < track.values.length; i += 4) {
        q.fromArray(track.values, i);
        q.premultiply(parentRestWorldRotation).multiply(restRotationInverse);
        q.toArray(retargetedValues, i);
      }
      const retargetedTrack = new THREE.QuaternionKeyframeTrack(
        `${vrmBoneName}.quaternion`,
        track.times,
        retargetedValues
      );
      const interp = retargetedTrack.createInterpolant();
      const sampled = interp.evaluate(clampedTime);
      q.set(sampled[0], sampled[1], sampled[2], sampled[3]).normalize();
      bones[vrmBoneName] = [
        roundNum(q.x, decimals),
        roundNum(q.y, decimals),
        roundNum(q.z, decimals),
        roundNum(q.w, decimals),
      ];
    } else if (track instanceof THREE.VectorKeyframeTrack && propertyName === 'position' && vrmBoneName === 'hips') {
      const interp = track.createInterpolant();
      const sampled = interp.evaluate(clampedTime);
      const rx = sampled[0] / motionHipsHeight;
      const ry = sampled[1] / motionHipsHeight;
      const rz = sampled[2] / motionHipsHeight;
      hipsPosition = {
        yRatio: roundNum(ry, decimals),
        xzRatio: [roundNum(rx, decimals), roundNum(rz, decimals)],
        inPlace: Boolean(inPlace),
      };
    }
  }

  const staticPose = {
    format: 'otuge-static-pose-v1',
    coordinateSystem: 'vrm1-normalized-humanoid',
    hipsPosition: hipsPosition
      ? (inPlace
          ? { yRatio: hipsPosition.yRatio, inPlace: true }
          : { yRatio: hipsPosition.yRatio, inPlace: false, xzRatio: hipsPosition.xzRatio })
      : null,
    bones,
  };

  return {
    ...staticPose,
    sourceClipName: clip.name,
    sourceDurationSeconds: roundNum(clip.duration, 6),
    extractedFrameSeconds: roundNum(clampedTime, 3),
    boneCount: Object.keys(bones).length,
    unmappedTrackCount: unmappedTracks.length,
    _cleanStaticPose: staticPose,
    _rawHipsPosition: hipsPosition,
  };
}


function stopMixer(avatar) {
  const character = avatar.character;
  if (character.currentMixer) {
    character.currentMixer.stopAllAction();
    character.currentMixer = undefined;
    character.action = undefined;
    character.currentAction = undefined;
  }
}

/**
 * 参照用の適用（正しい姿勢）。本番アプリ（renderStill.ts の applyPose）と同じ座標・腰の高さの扱いに、
 * VRM 0.0 の分身のときだけ x・z 成分の符号を反転する処理を加えたもの。
 * three-vrm の公式のMixamo読み込みと PR #35 の vrm.js（loadFBX）も VRM 0.0 では同じ反転をしている。
 * 腰の高さは hipPos0.y * yRatio（yRatio=1 で分身の立ち姿の高さ）。
 */
export function applyPoseReference(avatar, pose) {
  const vrm = avatar.character.currentVrm;
  const { humanoid, hipPos0 } = vrm;
  const sign = vrm.meta?.metaVersion === '0' ? -1 : 1;
  stopMixer(avatar);
  humanoid.resetNormalizedPose();
  for (const [name, q] of Object.entries(pose.bones)) {
    humanoid.getNormalizedBoneNode(name)?.quaternion.set(sign * q[0], q[1], sign * q[2], q[3]).normalize();
  }
  const hips = humanoid.getNormalizedBoneNode('hips');
  if (hips && pose.hipsPosition) {
    const { yRatio, inPlace, xzRatio } = pose.hipsPosition;
    hips.position.y = hipPos0.y * yRatio;
    hips.position.x = hipPos0.x + (inPlace ? 0 : sign * (xzRatio?.[0] ?? 0) * hipPos0.y);
    hips.position.z = hipPos0.z + (inPlace ? 0 : sign * (xzRatio?.[1] ?? 0) * hipPos0.y);
  }
  humanoid.update();
  avatar.update();
}

/**
 * 本番アプリと同じ適用（frontend/src/avatar/renderStill.ts の applyPose を写したもの）。
 * renderStill.ts が変わったら、ここも同じ内容に合わせる。
 */
export function applyPoseApp(avatar, pose, humanoidBoneNames) {
  const vrm = avatar.character.currentVrm;
  const { humanoid, hipPos0 } = vrm;
  // PR #91（shun-god）の renderStill.ts と同じ: VRM 0.x だけ四元数の X・Z と腰の水平移動の符号を反転する（1.0・不明は変換しない）
  const xzSign = vrm.meta?.metaVersion === '0' ? -1 : 1;
  for (const [name, rotation] of Object.entries(pose.bones)) {
    if (!humanoidBoneNames.has(name)) continue;
    const [x, y, z, w] = rotation;
    humanoid.getNormalizedBoneNode(name)?.quaternion.set(xzSign * x, y, xzSign * z, w).normalize();
  }
  const hips = humanoid.getNormalizedBoneNode('hips');
  if (hips && pose.hipsPosition) {
    const { yRatio, inPlace, xzRatio } = pose.hipsPosition;
    hips.position.y = hipPos0.y * yRatio;
    if (inPlace || xzRatio) {
      const xzScale = inPlace ? 0 : xzSign * hipPos0.y;
      hips.position.x = hipPos0.x + (xzRatio?.[0] ?? 0) * xzScale;
      hips.position.z = hipPos0.z + (xzRatio?.[1] ?? 0) * xzScale;
    }
  }
  humanoid.update();
  avatar.update();
}

/** 2つの静止ポーズの違い（共通の骨の回転差の平均・最大、度）と腰の高さの差。類似ポーズの整理に使う。 */
export function poseDistance(a, b) {
  const qa = new THREE.Quaternion();
  const qb = new THREE.Quaternion();
  const angles = [];
  for (const name of Object.keys(a.bones)) {
    if (!b.bones[name]) continue;
    qa.fromArray(a.bones[name]).normalize();
    qb.fromArray(b.bones[name]).normalize();
    angles.push((qa.angleTo(qb) * 180) / Math.PI);
  }
  const mean = angles.length ? angles.reduce((s, v) => s + v, 0) / angles.length : 180;
  const max = angles.length ? Math.max(...angles) : 180;
  const hips = Math.abs((a.hipsPosition?.yRatio ?? 1) - (b.hipsPosition?.yRatio ?? 1));
  return { mean: roundNum(mean, 2), max: roundNum(max, 2), hipsYRatio: roundNum(hips, 3) };
}
