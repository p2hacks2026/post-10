import { describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';
import { FINGER_BONES, type FingerBoneName } from '../types';
import { fingersFromParams, measureHand, splitTwist, type Side } from './fingers';
import { handLandmarks, handParams, OPEN_HAND } from '../test/syntheticHand';

const deg = (d: number) => (d * Math.PI) / 180;
const eul = (x: number, y: number, z: number) => new Quaternion().setFromEuler(new Euler(deg(x), deg(y), deg(z)));
const angleDeg = (a: Quaternion, b: Quaternion) => (a.angleTo(b) * 180) / Math.PI;
const sides: Side[] = ['left', 'right'];

/** 既知の手のひら・指の角度から点を作り、測り直して、骨ごとの回転のずれ(度)の最大を返す */
function roundTrip(side: Side, palm: Quaternion, params: number[]) {
  const truth = fingersFromParams(params, side);
  const m = measureHand(handLandmarks(side, palm, truth), side)!;
  expect(m).not.toBeNull();
  const got = fingersFromParams(m.params, side);
  let worst = 0;
  for (const b of FINGER_BONES.filter((n) => n.startsWith(side))) worst = Math.max(worst, angleDeg(new Quaternion(...got[b]), new Quaternion(...truth[b])));
  return { worst, palmErr: angleDeg(m.palm, palm), m, got, truth };
}

describe.each(sides.map((s) => [s]))('手のランドマークから指の回転(%s手)', (side) => {
  it('開いた手は、手のひらも指も 0 回転になる', () => {
    const { worst, palmErr } = roundTrip(side, new Quaternion(), OPEN_HAND);
    expect(palmErr).toBeLessThan(0.5);
    expect(worst).toBeLessThan(0.5);
  });

  it('手のひらの向きが変わっても(手のひらを上・横・斜め)、指の回転と手のひらの向きが戻る', () => {
    const params = handParams({ flex: { Index: [40, 40, 30], Middle: [50, 50, 30], Ring: [50, 40, 30], Little: [40, 40, 20] }, thumb: [20, 20] });
    for (const palm of [eul(180, 0, 0), eul(0, 90, 0), eul(30, -50, 70), eul(-90, 20, 10)]) {
      const { worst, palmErr } = roundTrip(side, palm, params);
      expect(palmErr).toBeLessThan(1);
      expect(worst).toBeLessThan(5);
    }
  });

  it('指を順に曲げていく: 人差し指 → 中指 → 薬指 → 小指 → 親指の順に曲げた手で、どの骨も 5° 以内', () => {
    const flex: Parameters<typeof handParams>[0]['flex'] = {};
    const steps: [keyof NonNullable<typeof flex>, [number, number, number]][] = [
      ['Index', [60, 70, 40]],
      ['Middle', [70, 80, 50]],
      ['Ring', [65, 75, 45]],
      ['Little', [55, 70, 40]],
    ];
    for (const [name, angles] of steps) {
      flex[name] = angles;
      const { worst } = roundTrip(side, eul(10, 20, 5), handParams({ flex, abduction: 5 }));
      expect(worst).toBeLessThan(5);
    }
    const { worst } = roundTrip(side, eul(10, 20, 5), handParams({ flex, thumb: [45, 60] }));
    expect(worst).toBeLessThan(5);
  });

  it('握りこぶし(付け根が 90° を越える)でも 5° 以内', () => {
    const fist = handParams({ flex: { Index: [95, 100, 70], Middle: [95, 105, 70], Ring: [95, 100, 70], Little: [90, 100, 65] }, abduction: 8, thumb: [40, 50] });
    expect(roundTrip(side, eul(0, 0, 0), fist).worst).toBeLessThan(5);
    expect(roundTrip(side, eul(20, 40, -30), fist).worst).toBeLessThan(5);
  });

  it('曲げの向き: 曲げると指先が手のひら側(手の座標系で -Y)へ動く。親指も同じ', () => {
    const palm = new Quaternion();
    const tipY = (p: number[], i: number) => handLandmarks(side, palm, fingersFromParams(p, side))[i].y; // MediaPipe は y 下向き
    const open = tipY(OPEN_HAND, 8);
    expect(tipY(handParams({ flex: { Index: [60, 60, 40] } }), 8)).toBeGreaterThan(open + 0.02); // 下向きに動くと y は増える
    expect(tipY(handParams({ thumb: [50, 50] }), 4)).toBeGreaterThan(tipY(OPEN_HAND, 4) + 0.01);
    // 開き(外転)は正で親指の側(+Z = MediaPipe では z が減る)へ向かう。左右とも同じ向き
    const z = (a: number) => handLandmarks(side, palm, fingersFromParams(handParams({ abduction: a }), side))[8].z;
    expect(z(20)).toBeLessThan(z(0));
  });

  it('指の関節は 1 軸だけ: Intermediate と Distal は Z 軸まわりの回転だけで、ねじれ・開きがない。親指の Proximal・Distal も 1 軸', () => {
    const got = fingersFromParams(handParams({ flex: { Index: [60, 70, 40] }, thumb: [30, 40] }), side);
    for (const b of FINGER_BONES.filter((n) => n.startsWith(side) && /Intermediate|Distal/.test(n) && !n.includes('Thumb'))) {
      const [x, y] = got[b];
      expect(Math.abs(x) + Math.abs(y)).toBeLessThan(1e-9);
    }
    const axes = (b: FingerBoneName) => new Vector3(...got[b].slice(0, 3)).normalize();
    expect(axes(`${side}ThumbProximal` as FingerBoneName).distanceTo(axes(`${side}ThumbDistal` as FingerBoneName))).toBeLessThan(1e-9);
  });

  it('開いた手のとき、親指の向きは水平で X 軸と +Z の間 45°(VRM 1.0 の T ポーズ)', () => {
    const pts = handLandmarks(side, new Quaternion(), fingersFromParams(OPEN_HAND, side));
    const d = new Vector3(pts[2].x - pts[1].x, -(pts[2].y - pts[1].y), -(pts[2].z - pts[1].z)).normalize();
    expect(d.y).toBeCloseTo(0, 6);
    expect(d.x * (side === 'left' ? 1 : -1)).toBeCloseTo(Math.SQRT1_2, 6);
    expect(d.z).toBeCloseTo(Math.SQRT1_2, 6);
  });
});

describe('点がおかしいとき', () => {
  it('点が足りない・つぶれている・NaN のときは null(呼び出し側は直前の値を保持する)', () => {
    expect(measureHand([], 'left')).toBeNull();
    expect(measureHand(new Array(21).fill({ x: 0, y: 0, z: 0 }), 'left')).toBeNull();
    const pts = handLandmarks('left', new Quaternion(), fingersFromParams(OPEN_HAND, 'left'));
    pts[9] = { x: NaN, y: 0, z: 0 };
    expect(measureHand(pts, 'left')).toBeNull();
  });
});

describe('前腕のひねりの分離', () => {
  it('前腕の軸まわりのひねりと、残りの曲げ・振りに分かれ、掛け合わせると元に戻る。残りにはひねりが残らない', () => {
    for (const q of [eul(70, 0, 0), eul(-50, 30, 20), eul(120, -40, 60), eul(0, 20, -50)]) {
      const { twist, swing } = splitTwist(q);
      expect(twist.clone().multiply(swing).angleTo(q)).toBeLessThan(1e-6);
      expect(Math.abs(swing.x)).toBeLessThan(1e-9);
      expect(Math.abs(twist.y) + Math.abs(twist.z)).toBeLessThan(1e-9);
    }
    // 純粋なひねり(手のひらを上に向ける: X 軸まわり 90°)は、全部 twist に入って swing は 0
    const { twist, swing } = splitTwist(eul(90, 0, 0));
    expect(angleDeg(twist, eul(90, 0, 0))).toBeLessThan(1e-6);
    expect(angleDeg(swing, new Quaternion())).toBeLessThan(1e-6);
  });
});
