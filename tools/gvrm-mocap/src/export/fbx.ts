// Mixamo と同じ扱いの FBX の書き出し(Mixamo の「FBX / Without Skin / Keyframe Reduction: None」相当)。
// FBX 7.4、Y が上、単位は cm。GVRM の gvrm.changeFBX(url) でそのまま再生でき、Blender・Unity でも開ける。
//
// 先に FBX のノードの木(FbxNode)を 1 つ作り、それを 2 通りに書き分ける:
//   ASCII  … exportMixamoFBX。テキストなので中身を確認しやすく、テストでも読める
//   binary … exportMixamoFBXBinary。Blender の FBX 読み込みは binary しか受け付けないので、ダウンロードはこちら
import { Euler, Quaternion } from 'three';
import { SOLVED_BONES, type FingerBoneName, type MotionFrame, type Quat, type Vec3, type VrmBoneName } from '../types';
import { FINGER_SKELETON, SKELETON, SKELETON_HIP_HEIGHT } from './skeleton';

const CM = 100;
/** FBX の時間は KTime(1 秒 = 46186158000) */
const KTIME = 46186158000;
const RAD2DEG = 180 / Math.PI;
const PREFIX = 'mixamorig:';

export interface FbxOptions {
  hipHeight: number;
  fps: number;
}

// ---------- 骨格 ----------
interface RigBone {
  /** 'mixamorig:' を除いた名前 */
  name: string;
  parent: string | null;
  /** 親からの位置(腰の高さ 0.9 m の体型での m) */
  offset: Vec3;
  /** アニメーションを付ける VRM のボーン(付けない骨は undefined) */
  vrm?: VrmBoneName;
  /** アニメーションを付ける指の骨(手がオンのときだけ) */
  finger?: FingerBoneName;
}

/** SKELETON にない Spine2 は chest の 0.12 m 上、肩は Spine2 から横 0.05・上 0.07 m。腕と首の世界位置は SKELETON のまま */
const SPINE2_OFFSET: Vec3 = [0, 0.12, 0];
const SHOULDER_OFFSET: Vec3 = [0.05, 0.07, 0];

/** 25 本(Mixamo と同じ名前と親子関係)。SKELETON にある骨は位置も SKELETON から取り、足りない骨を補う。withFingers で指の 5 本 × 4(末端含む)× 2 手 = 40 本が足される */
function buildRig(withFingers = false): RigBone[] {
  const rig: RigBone[] = [];
  const nameOf = (b: VrmBoneName) => SKELETON.find((s) => s.name === b)!.bvhName;
  for (const b of SKELETON) {
    const parent = b.parent ? nameOf(b.parent) : null;
    const add = (name: string, p: string | null, offset: Vec3, vrm?: VrmBoneName) => rig.push({ name, parent: p, offset, vrm });
    if (b.name === 'neck') {
      add(b.bvhName, 'Spine2', [b.offset[0], b.offset[1] - SPINE2_OFFSET[1], b.offset[2]], b.name);
    } else if (b.name === 'leftUpperArm' || b.name === 'rightUpperArm') {
      const side = b.name === 'leftUpperArm' ? 'Left' : 'Right';
      const sx = b.name === 'leftUpperArm' ? 1 : -1;
      add(`${side}Shoulder`, 'Spine2', [sx * SHOULDER_OFFSET[0], SHOULDER_OFFSET[1], 0]);
      add(b.bvhName, `${side}Shoulder`, [b.offset[0] - sx * SHOULDER_OFFSET[0], b.offset[1] - SPINE2_OFFSET[1] - SHOULDER_OFFSET[1], 0], b.name);
    } else {
      add(b.bvhName, parent, b.offset, b.name);
    }
    if (b.name === 'chest') rig.push({ name: 'Spine2', parent: 'Spine1', offset: SPINE2_OFFSET });
    if (b.name === 'head') rig.push({ name: 'HeadTop_End', parent: 'Head', offset: b.end! });
    if (b.name === 'leftFoot' || b.name === 'rightFoot') {
      const side = b.name === 'leftFoot' ? 'Left' : 'Right';
      const [x, y, z] = b.end!;
      rig.push({ name: `${side}ToeBase`, parent: b.bvhName, offset: [x, y, (z * 2) / 3] });
      rig.push({ name: `${side}Toe_End`, parent: `${side}ToeBase`, offset: [0, 0, z / 3] });
    }
  }
  if (withFingers) {
    const handName = (b: VrmBoneName) => SKELETON.find((s) => s.name === b)!.bvhName;
    for (const f of FINGER_SKELETON) {
      const parent = f.parent === 'leftHand' || f.parent === 'rightHand' ? handName(f.parent) : FINGER_SKELETON.find((o) => o.name === f.parent)!.mixamoName;
      rig.push({ name: f.mixamoName, parent, offset: f.offset, finger: f.name });
      if (f.name.endsWith('Distal')) rig.push({ name: f.mixamoName.replace(/3$/, '4'), parent: f.mixamoName, offset: f.end });
    }
  }
  return rig;
}

// ---------- 回転(クォータニオン → Euler) ----------
/**
 * クォータニオンの列を、FBX の既定の回転順(eEulerXYZ = three.js の 'ZYX')の角度(度)の列にする。
 * 隣のフレームとの差が 180° に届かないようにつなぐ(three.js の FBXLoader は 180° 以上の差を補間し直してしまう)。
 * 同じ回転を表す角度は (x, y, z) と (x+180°, 180°−y, z+180°) の 2 通りあるので、前のフレームに近いほうを選ぶ。
 * y が ±90° を越えるところで角度が急に飛ばないようにするため。
 */
function eulerTrack(quats: Quat[]): Vec3[] {
  const euler = new Euler();
  const q = new Quaternion();
  const out: Vec3[] = [];
  const TWO_PI = Math.PI * 2;
  let prev: Vec3 | null = null;
  for (const quat of quats) {
    euler.setFromQuaternion(q.set(...quat), 'ZYX');
    const candidates: Vec3[] = [
      [euler.x, euler.y, euler.z],
      [euler.x + Math.PI, Math.PI - euler.y, euler.z + Math.PI],
    ];
    let best: Vec3 = candidates[0];
    let bestDist = Infinity;
    for (const c of candidates) {
      const u: Vec3 = prev ? (c.map((v, i) => v - TWO_PI * Math.round((v - prev![i]) / TWO_PI)) as Vec3) : c;
      const dist = prev ? Math.abs(u[0] - prev[0]) + Math.abs(u[1] - prev[1]) + Math.abs(u[2] - prev[2]) : 0;
      if (dist < bestDist) [best, bestDist] = [u, dist];
    }
    prev = best;
    out.push(best.map((v) => v * RAD2DEG) as Vec3);
  }
  return out;
}

// ---------- FBX のノードの木 ----------
type Prop =
  | { t: 'S'; v: string }
  | { t: 'I' | 'L' | 'D'; v: number }
  | { t: 'C'; v: boolean }
  | { t: 'f' | 'd' | 'i' | 'l'; v: number[] };
interface FbxNode {
  name: string;
  props: Prop[];
  children?: FbxNode[];
}

const S = (v: string): Prop => ({ t: 'S', v });
const I = (v: number): Prop => ({ t: 'I', v });
const L = (v: number): Prop => ({ t: 'L', v });
const D = (v: number): Prop => ({ t: 'D', v });
const node = (name: string, props: Prop[] = [], children?: FbxNode[]): FbxNode => ({ name, props, children });
/** オブジェクトの名前は binary と同じ「名前\0\x01種類」で持つ(ASCII に書くときは「種類::名前」にする) */
const objName = (kind: string, name: string) => S(`${name}\0\x01${kind}`);

/** Properties70 の 1 行。値の型は FBX の型名で決まる(整数系は I、KTime は L、それ以外は D) */
function P(name: string, type: string, label: string, flag: string, ...values: number[]): FbxNode {
  const kind = ['int', 'bool', 'enum', 'Integer'].includes(type) ? I : type === 'KTime' ? L : D;
  return node('P', [S(name), S(type), S(label), S(flag), ...values.map(kind)]);
}
const props70 = (...rows: FbxNode[]) => node('Properties70', [], rows);

function timeMode(fps: number) {
  // FbxTime::EMode。該当がなければ Custom(14)+ CustomFrameRate
  const modes: Record<number, number> = { 120: 1, 100: 2, 60: 3, 50: 4, 48: 5, 30: 6, 24: 11 };
  return modes[fps] ?? 14;
}

function buildFbx(frames: MotionFrame[], opt: FbxOptions): FbxNode[] {
  if (frames.length === 0) throw new Error('書き出すフレームがありません');
  const scale = (opt.hipHeight / SKELETON_HIP_HEIGHT) * CM;
  let nextId = 100000;
  const newId = () => nextId++;

  const withFingers = frames.some((f) => f.fingers);
  const rig = buildRig(withFingers).map((b) => ({ ...b, id: newId(), attrId: newId() }));
  const byName = new Map(rig.map((b) => [b.name, b]));
  /** 親からの位置(cm)。Hips だけは腰の高さ */
  const local = (b: (typeof rig)[number]): Vec3 => (b.parent ? (b.offset.map((v) => v * scale) as Vec3) : [0, opt.hipHeight * CM, 0]);
  const world = (b: (typeof rig)[number]): Vec3 => {
    const [x, y, z] = local(b);
    if (!b.parent) return [x, y, z];
    const [px, py, pz] = world(byName.get(b.parent)!);
    return [px + x, py + y, pz + z];
  };

  const objects: FbxNode[] = [];
  const connections: FbxNode[] = [];
  const OO = (child: number, parent: number) => node('C', [S('OO'), L(child), L(parent)]);
  const OP = (child: number, parent: number, prop: string) => node('C', [S('OP'), L(child), L(parent), S(prop)]);

  // 骨: NodeAttribute + Model(LimbNode)。初期姿勢は T ポーズ、全ての骨の初期回転は 0
  for (const b of rig) {
    objects.push(
      node('NodeAttribute', [L(b.attrId), objName('NodeAttribute', ''), S('LimbNode')], [
        props70(P('Size', 'double', 'Number', '', 100)),
        node('TypeFlags', [S('Skeleton')]),
      ]),
    );
    const [tx, ty, tz] = local(b);
    objects.push(
      node('Model', [L(b.id), objName('Model', PREFIX + b.name), S('LimbNode')], [
        node('Version', [I(232)]),
        props70(
          P('RotationOrder', 'enum', '', '', 0),
          P('Lcl Translation', 'Lcl Translation', '', 'A', tx, ty, tz),
          P('Lcl Rotation', 'Lcl Rotation', '', 'A', 0, 0, 0),
          P('Lcl Scaling', 'Lcl Scaling', '', 'A', 1, 1, 1),
        ),
        node('Shading', [{ t: 'C', v: true }]),
        node('Culling', [S('CullingOff')]),
      ]),
    );
    connections.push(OO(b.attrId, b.id), OO(b.id, b.parent ? byName.get(b.parent)!.id : 0));
  }

  // 初期姿勢(BindPose)。各骨のワールド行列(列優先の 4x4、平行移動だけ)
  const poseId = newId();
  objects.push(
    node('Pose', [L(poseId), objName('Pose', 'BIND_POSES'), S('BindPose')], [
      node('Type', [S('BindPose')]),
      node('Version', [I(100)]),
      node('NbPoseNodes', [I(rig.length)]),
      ...rig.map((b) => {
        const [x, y, z] = world(b);
        return node('PoseNode', [], [node('Node', [L(b.id)]), node('Matrix', [{ t: 'd', v: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1] }])]);
      }),
    ]),
  );

  // アニメーション: GVRM は "mixamo.com" という名前のクリップを探す
  const times = frames.map((f) => Math.round(f.t * KTIME));
  const stop = times[times.length - 1];
  const stackId = newId();
  const layerId = newId();
  objects.push(
    node('AnimationStack', [L(stackId), objName('AnimStack', 'mixamo.com'), S('')], [
      props70(
        P('LocalStart', 'KTime', 'Time', '', 0),
        P('LocalStop', 'KTime', 'Time', '', stop),
        P('ReferenceStart', 'KTime', 'Time', '', 0),
        P('ReferenceStop', 'KTime', 'Time', '', stop),
      ),
    ]),
    node('AnimationLayer', [L(layerId), objName('AnimLayer', 'BaseLayer'), S('')], []), // 中身が空でも {} が要る(ないと ASCII の読み込みが 1 行の値と見なす)
  );
  connections.push(OO(layerId, stackId));

  /** X / Y / Z の 3 本のカーブと、それをまとめる CurveNode(全フレームにキーを打つ = Keyframe Reduction: None) */
  const addCurves = (model: number, kind: 'T' | 'R', prop: string, columns: [number[], number[], number[]]) => {
    const nodeId = newId();
    objects.push(
      node('AnimationCurveNode', [L(nodeId), objName('AnimCurveNode', kind), S('')], [
        props70(P('d|X', 'Number', '', 'A', columns[0][0]), P('d|Y', 'Number', '', 'A', columns[1][0]), P('d|Z', 'Number', '', 'A', columns[2][0])),
      ]),
    );
    connections.push(OO(nodeId, layerId), OP(nodeId, model, prop));
    (['X', 'Y', 'Z'] as const).forEach((axis, i) => {
      const curveId = newId();
      objects.push(
        node('AnimationCurve', [L(curveId), objName('AnimCurve', ''), S('')], [
          node('Default', [D(columns[i][0])]),
          node('KeyVer', [I(4009)]),
          node('KeyTime', [{ t: 'l', v: times }]),
          node('KeyValueFloat', [{ t: 'f', v: columns[i] }]),
          node('KeyAttrFlags', [{ t: 'i', v: [24836] }]),
          node('KeyAttrDataFloat', [{ t: 'f', v: [0, 0, 9.419963346924634e-30, 0] }]),
          node('KeyAttrRefCount', [{ t: 'i', v: [times.length] }]),
        ]),
      );
      connections.push(OP(curveId, nodeId, `d|${axis}`));
    });
  };

  for (const vrm of SOLVED_BONES) {
    const bone = rig.find((b) => b.vrm === vrm)!;
    const angles = eulerTrack(frames.map((f) => f.rotations[vrm]));
    addCurves(bone.id, 'R', 'Lcl Rotation', [angles.map((a) => a[0]), angles.map((a) => a[1]), angles.map((a) => a[2])]);
  }
  for (const bone of rig) {
    if (!bone.finger) continue;
    const angles = eulerTrack(frames.map((f) => f.fingers?.[bone.finger!] ?? ([0, 0, 0, 1] as Quat)));
    addCurves(bone.id, 'R', 'Lcl Rotation', [angles.map((a) => a[0]), angles.map((a) => a[1]), angles.map((a) => a[2])]);
  }
  const hips = byName.get('Hips')!;
  addCurves(hips.id, 'T', 'Lcl Translation', [0, 1, 2].map((k) => frames.map((f) => f.hipsPosition[k] * CM)) as [number[], number[], number[]]);

  // 種類ごとの個数(Definitions)
  const counts = new Map<string, number>();
  for (const o of objects) counts.set(o.name, (counts.get(o.name) ?? 0) + 1);

  return [
    node('FBXHeaderExtension', [], [
      node('FBXHeaderVersion', [I(1003)]),
      node('FBXVersion', [I(7400)]),
      node('Creator', [S('gvrm-mocap')]),
    ]),
    node('GlobalSettings', [], [
      node('Version', [I(1000)]),
      props70(
        P('UpAxis', 'int', 'Integer', '', 1),
        P('UpAxisSign', 'int', 'Integer', '', 1),
        P('FrontAxis', 'int', 'Integer', '', 2),
        P('FrontAxisSign', 'int', 'Integer', '', 1),
        P('CoordAxis', 'int', 'Integer', '', 0),
        P('CoordAxisSign', 'int', 'Integer', '', 1),
        P('OriginalUpAxis', 'int', 'Integer', '', -1),
        P('OriginalUpAxisSign', 'int', 'Integer', '', 1),
        P('UnitScaleFactor', 'double', 'Number', '', 1),
        P('OriginalUnitScaleFactor', 'double', 'Number', '', 1),
        P('TimeMode', 'enum', '', '', timeMode(opt.fps)),
        P('TimeSpanStart', 'KTime', 'Time', '', 0),
        P('TimeSpanStop', 'KTime', 'Time', '', stop),
        P('CustomFrameRate', 'double', 'Number', '', opt.fps),
      ),
    ]),
    node('Documents', [], [node('Count', [I(1)]), node('Document', [L(newId()), S('Scene'), S('Scene')], [node('RootNode', [L(0)])])]),
    node('References', [], []),
    node('Definitions', [], [
      node('Version', [I(100)]),
      node('Count', [I(objects.length + 1)]),
      node('ObjectType', [S('GlobalSettings')], [node('Count', [I(1)])]),
      ...[...counts].map(([name, n]) => node('ObjectType', [S(name)], [node('Count', [I(n)])])),
    ]),
    node('Objects', [], objects),
    node('Connections', [], connections),
    node('Takes', [], [
      node('Current', [S('mixamo.com')]),
      node('Take', [S('mixamo.com')], [node('FileName', [S('mixamo.com.tak')]), node('LocalTime', [L(0), L(stop)]), node('ReferenceTime', [L(0), L(stop)])]),
    ]),
  ];
}

// ---------- ASCII ----------
/** 数値は有効数字 8 桁まで(角度は 1e-5 度、cm は 1e-4 cm 程度の精度でファイルを小さくする) */
const num = (v: number) => (Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(8))));

function asciiStr(s: string) {
  const i = s.indexOf('\0\x01');
  return `"${i >= 0 ? `${s.slice(i + 2)}::${s.slice(0, i)}` : s}"`;
}

function asciiProp(p: Prop) {
  if (p.t === 'S') return asciiStr(p.v);
  if (p.t === 'C') return p.v ? 'T' : 'F';
  return num(p.v as number);
}

function asciiNode(n: FbxNode, depth: number, lines: string[]) {
  const pad = '\t'.repeat(depth);
  const first = n.props[0];
  if (n.props.length === 1 && Array.isArray(first.v)) {
    // 配列は「*個数 { a: 値,値,… }」。three.js の読み込みは 1 行にまとまっているほうが確実なので改行しない
    lines.push(`${pad}${n.name}: *${first.v.length} {`, `${pad}\ta: ${first.v.map(num).join(',')}`, `${pad}}`);
    return;
  }
  // Properties70 の P 行は、Mixamo と同じく「,」の後に空白を入れない(空白があると three.js の読み込みが数値を読み損なう)
  const head = `${pad}${n.name}: ${n.props.map(asciiProp).join(n.name === 'P' ? ',' : ', ')}`;
  if (!n.children) return void lines.push(head);
  lines.push(`${head} {`);
  for (const c of n.children) asciiNode(c, depth + 1, lines);
  lines.push(`${pad}}`);
}

/** FBX 7.4 の ASCII。three.js の FBXLoader で読める(Blender は読めないので、Blender 用は exportMixamoFBXBinary) */
export function exportMixamoFBX(frames: MotionFrame[], opt: FbxOptions): string {
  const lines = ['; FBX 7.4.0 project file', '; gvrm-mocap'];
  for (const n of buildFbx(frames, opt)) asciiNode(n, 0, lines);
  return lines.join('\n') + '\n';
}

// ---------- binary ----------
const enc = new TextEncoder();
const ELEMENT_BYTES = { f: 4, i: 4, d: 8, l: 8 } as const;

function propSize(p: Prop): number {
  switch (p.t) {
    case 'S':
      return 5 + enc.encode(p.v).length;
    case 'I':
      return 5;
    case 'L':
    case 'D':
      return 9;
    case 'C':
      return 2;
    default:
      return 13 + ELEMENT_BYTES[p.t] * p.v.length;
  }
}

const NULL_RECORD = 13;

function nodeSize(n: FbxNode): number {
  let size = 13 + enc.encode(n.name).length + n.props.reduce((s, p) => s + propSize(p), 0);
  if (n.children?.length) size += n.children.reduce((s, c) => s + nodeSize(c), 0) + NULL_RECORD;
  return size;
}

function writeProp(dv: DataView, bytes: Uint8Array, at: number, p: Prop): number {
  dv.setUint8(at, p.t.charCodeAt(0));
  let o = at + 1;
  switch (p.t) {
    case 'S': {
      const b = enc.encode(p.v);
      dv.setUint32(o, b.length, true);
      bytes.set(b, o + 4);
      return o + 4 + b.length;
    }
    case 'I':
      dv.setInt32(o, p.v, true);
      return o + 4;
    case 'L':
      dv.setBigInt64(o, BigInt(Math.round(p.v)), true);
      return o + 8;
    case 'D':
      dv.setFloat64(o, p.v, true);
      return o + 8;
    case 'C':
      dv.setUint8(o, p.v ? 1 : 0);
      return o + 1;
    default: {
      const size = ELEMENT_BYTES[p.t];
      dv.setUint32(o, p.v.length, true);
      dv.setUint32(o + 4, 0, true); // 圧縮なし
      dv.setUint32(o + 8, size * p.v.length, true);
      o += 12;
      for (const v of p.v) {
        if (p.t === 'f') dv.setFloat32(o, v, true);
        else if (p.t === 'd') dv.setFloat64(o, v, true);
        else if (p.t === 'i') dv.setInt32(o, v, true);
        else dv.setBigInt64(o, BigInt(Math.round(v)), true);
        o += size;
      }
      return o;
    }
  }
}

function writeNode(dv: DataView, bytes: Uint8Array, at: number, n: FbxNode): number {
  const name = enc.encode(n.name);
  const end = at + nodeSize(n);
  dv.setUint32(at, end, true);
  dv.setUint32(at + 4, n.props.length, true);
  dv.setUint32(at + 8, n.props.reduce((s, p) => s + propSize(p), 0), true);
  dv.setUint8(at + 12, name.length);
  bytes.set(name, at + 13);
  let o = at + 13 + name.length;
  for (const p of n.props) o = writeProp(dv, bytes, o, p);
  for (const c of n.children ?? []) o = writeNode(dv, bytes, o, c);
  return end; // 子があるときの末尾の NULL レコードは 0 のまま
}

const HEADER = 'Kaydara FBX Binary  \0\x1a\0';
const FOOTER_ID = [0xfa, 0xbc, 0xab, 0x09, 0xd0, 0xc8, 0xd4, 0x66, 0xb1, 0x76, 0xfb, 0x83, 0x1c, 0xf7, 0x26, 0x7e];
const FOOTER_END = [0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b];

/** FBX 7.4 の binary(Mixamo からダウンロードしたファイルと同じ種類)。Blender・Unity・three.js で読める */
export function exportMixamoFBXBinary(frames: MotionFrame[], opt: FbxOptions): ArrayBuffer {
  const nodes = buildFbx(frames, opt);
  const bodyEnd = HEADER.length + 4 + nodes.reduce((s, n) => s + nodeSize(n), 0) + NULL_RECORD;
  // 末尾の署名は 16 バイト境界に合わせる(すでに合っているときは 16 バイトの余白)
  const afterId = bodyEnd + FOOTER_ID.length;
  const pad = ((afterId + 15) & ~15) - afterId || 16;
  const total = afterId + pad + 4 + 4 + 120 + FOOTER_END.length;
  const buffer = new ArrayBuffer(total);
  const dv = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  bytes.set(enc.encode(HEADER), 0);
  dv.setUint32(HEADER.length, 7400, true);
  let o = HEADER.length + 4;
  for (const n of nodes) o = writeNode(dv, bytes, o, n);
  bytes.set(FOOTER_ID, bodyEnd);
  dv.setUint32(afterId + pad + 4, 7400, true);
  bytes.set(FOOTER_END, total - FOOTER_END.length);
  return buffer;
}
