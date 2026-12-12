import { describe, expect, it } from 'vitest';
import { buildBoneMap, classify } from './boneMap';

const pick = (names: string[]) => Object.fromEntries(buildBoneMap(names));

describe('ボーン名の自動判別', () => {
  it('Mixamo', () => {
    const m = pick(['mixamorigHips', 'mixamorigSpine', 'mixamorigSpine1', 'mixamorigSpine2', 'mixamorigNeck', 'mixamorigHead',
      'mixamorigLeftShoulder', 'mixamorigLeftArm', 'mixamorigLeftForeArm', 'mixamorigLeftHand', 'mixamorigLeftHandIndex1',
      'mixamorigLeftUpLeg', 'mixamorigLeftLeg', 'mixamorigLeftFoot', 'mixamorigLeftToeBase', 'mixamorigLeftToe_End']);
    expect(m).toMatchObject({
      hips: 'mixamorigHips', spine: 'mixamorigSpine', chest: 'mixamorigSpine1', upperChest: 'mixamorigSpine2',
      leftShoulder: 'mixamorigLeftShoulder', leftUpperArm: 'mixamorigLeftArm', leftLowerArm: 'mixamorigLeftForeArm',
      leftHand: 'mixamorigLeftHand', leftUpperLeg: 'mixamorigLeftUpLeg', leftLowerLeg: 'mixamorigLeftLeg',
      leftFoot: 'mixamorigLeftFoot', leftToes: 'mixamorigLeftToeBase',
    });
    expect(classify('mixamorig:RightForeArm')?.bone).toBe('rightLowerArm');
    expect(classify('mixamorig1:LeftUpLeg')?.bone).toBe('leftUpperLeg');
  });

  it('VRoid の FBX(J_Bip_*)', () => {
    const m = pick(['J_Bip_C_Hips', 'J_Bip_C_Spine', 'J_Bip_C_Chest', 'J_Bip_C_UpperChest', 'J_Bip_C_Neck', 'J_Bip_C_Head',
      'J_Bip_L_UpperArm', 'J_Bip_L_LowerArm', 'J_Bip_L_Hand', 'J_Bip_R_UpperLeg', 'J_Bip_R_LowerLeg', 'J_Bip_R_Foot']);
    expect(m).toMatchObject({ hips: 'J_Bip_C_Hips', chest: 'J_Bip_C_Chest', upperChest: 'J_Bip_C_UpperChest',
      leftUpperArm: 'J_Bip_L_UpperArm', rightLowerLeg: 'J_Bip_R_LowerLeg' });
  });

  it('Unreal(ねじれ補助の骨は使わない)', () => {
    const m = pick(['root', 'pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head', 'clavicle_l', 'upperarm_l',
      'upperarm_twist_01_l', 'lowerarm_l', 'hand_l', 'thigh_r', 'calf_r', 'calf_twist_01_r', 'foot_r', 'ball_r']);
    expect(m).toMatchObject({ hips: 'pelvis', spine: 'spine_01', chest: 'spine_02', upperChest: 'spine_03', neck: 'neck_01',
      leftShoulder: 'clavicle_l', leftUpperArm: 'upperarm_l', leftLowerArm: 'lowerarm_l', rightLowerLeg: 'calf_r', rightToes: 'ball_r' });
  });

  it('3ds Max Biped と Blender / Rigify', () => {
    expect(classify('Bip01 L UpperArm')?.bone).toBe('leftUpperArm');
    expect(classify('Bip01 R Forearm')?.bone).toBe('rightLowerArm');
    expect(classify('Bip01 L Calf')?.bone).toBe('leftLowerLeg');
    expect(classify('Bip01 Pelvis')?.bone).toBe('hips');
    expect(classify('upper_arm.L')?.bone).toBe('leftUpperArm');
    expect(classify('DEF-thigh.R')?.bone).toBe('rightUpperLeg');
    expect(classify('shin.L')?.bone).toBe('leftLowerLeg');
    expect(classify('MCH-forearm_ik.L')).toBeNull();
    expect(classify('LeftUpperArm')?.bone).toBe('leftUpperArm');
    expect(classify('Hand_R')?.bone).toBe('rightHand');
  });

  it('指や小物の骨は対象外', () => {
    for (const n of ['mixamorigLeftHandThumb1', 'J_Sec_Hair1_01', 'LeftEye', 'Jaw', 'LeftHandIndex2', 'HeadTop_End']) {
      expect(classify(n), n).toBeNull();
    }
  });
});
