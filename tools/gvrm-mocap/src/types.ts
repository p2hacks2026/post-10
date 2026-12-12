// 共通のデータ型。部品どうしはこの型だけでやり取りする(仕様書「拡張を見据えた設計方針」)。

import type { AvatarCalibrationStore } from './avatar/calibration';

/** MediaPipe の1点。x, y は画面座標(0〜1)またはメートル、z は奥行き */
export interface Landmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

/** Tracker の出力。録画時はこれをそのまま保存する(F10) */
export interface RawFrame {
  /** 録画開始(またはセッション開始)からの秒 */
  t: number;
  /** 画面座標 33点(x, y は 0〜1) */
  image: Landmark[];
  /** 腰の中点を原点にしたメートル座標 33点 */
  world: Landmark[];
  /** 入力映像の縦横ピクセル数(奥行き推定で使う) */
  width: number;
  height: number;
  /** 手の推定(手・顔をオンにして解析・録画したときだけ。人物の左右で持つ) */
  hands?: { left?: HandObservation; right?: HandObservation };
  /** 顔の推定(同上) */
  face?: FaceObservation;
}

/** Hand Landmarker の 1 つの手。world は手首〜指先 21 点(m。向きは体の world と同じ: x = 画面右、y = 下、z = 奥) */
export interface HandObservation {
  world: Landmark[];
  /** 手として検出できた確からしさ 0〜1 */
  score: number;
  /**
   * Hand Landmarker 自身が付けた左右のラベル(後ろ向きの調査用。左右の割り当てには使わない)。
   * 実測(ダンス動画): 正面を向いた人では、体のラベルの左手首の手に 'Left'、右手首の手に 'Right' が付く(体のラベルと同じ側)。
   * この値は生のままで、鏡写し(mirrorFrame)では体のラベルと一緒に左右を入れ替えるので、この関係は鏡写しのオン・オフで変わらない
   */
  handed?: 'Left' | 'Right';
}

/** Face Landmarker のブレンドシェイプ(使う名前だけ。ARKit と同じ名前で、Left は本人の左) */
export interface FaceObservation {
  blend: Record<string, number>;
}

/** 当てはめに使う VRM ヒューマノイドのボーン名 */
export const SOLVED_BONES = [
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot',
] as const;
export type VrmBoneName = (typeof SOLVED_BONES)[number];

const FINGER_NAMES = [
  'ThumbMetacarpal', 'ThumbProximal', 'ThumbDistal',
  'IndexProximal', 'IndexIntermediate', 'IndexDistal',
  'MiddleProximal', 'MiddleIntermediate', 'MiddleDistal',
  'RingProximal', 'RingIntermediate', 'RingDistal',
  'LittleProximal', 'LittleIntermediate', 'LittleDistal',
] as const;
export type FingerName = (typeof FINGER_NAMES)[number];
/** 指の骨(VRM 1.0 のヒューマノイド名)。左右 15 本ずつ 30 本。SOLVED_BONES とは別に持つ(手がオフのときの出力を変えないため) */
export type FingerBoneName = `${'left' | 'right'}${FingerName}`;
export const FINGER_BONES: FingerBoneName[] = (['left', 'right'] as const).flatMap((s) => FINGER_NAMES.map((n) => `${s}${n}` as FingerBoneName));

/** 表情の値。プリセットは 0〜1、lookYaw / lookPitch は度(lookYaw: 正 = アバターの左、lookPitch: 正 = 下。VRMA の lookAt ノードの YXZ オイラーと同じ) */
export const EXPRESSION_KEYS = ['blink', 'blinkLeft', 'blinkRight', 'aa', 'ih', 'ou', 'ee', 'oh', 'surprised', 'angry', 'lookYaw', 'lookPitch'] as const;
export type ExpressionKey = (typeof EXPRESSION_KEYS)[number];
/** VRM の表情プリセットとして出すもの(視線は lookAt で出すので含めない) */
export const EXPRESSION_PRESETS = EXPRESSION_KEYS.filter((k) => k !== 'lookYaw' && k !== 'lookPitch');

/** クォータニオン [x, y, z, w] */
export type Quat = [number, number, number, number];
export type Vec3 = [number, number, number];

/** Solver の出力。回転は VRM 1.0 の正規化ボーン空間(T ポーズが回転 0、正面 +Z、左 +X) */
export interface MotionFrame {
  t: number;
  /** 腰の位置(m)。キャリブレーション位置からの移動量 + 腰の高さ */
  hipsPosition: Vec3;
  rotations: Record<VrmBoneName, Quat>;
  /** 0〜1。見えている点の割合 */
  confidence: number;
  /** 足が接地しているか(フットロックをかけたときだけ。アバター側の足の固定で使う) */
  footContact?: { left: boolean; right: boolean };
  /** 指の回転(手をオンにして手が映ったときだけ)。VRM 1.0 の正規化ボーンのローカル回転 */
  fingers?: Record<FingerBoneName, Quat>;
  /** 表情(顔をオンにして顔が映ったときだけ) */
  expressions?: Record<ExpressionKey, number>;
}

/** キャリブレーション結果(奥行き推定と頭の向きの基準) */
export interface Calibration {
  /** キャリブレーションした距離(m) */
  distance: number;
  /** その距離での胴体長(ピクセル、傾き補正後) */
  torsoPixels: number;
  /** その時の腰のカメラ座標(m)。移動量の原点 */
  origin: Vec3;
  /** 本人の腰の高さ(m)。world landmarks の腰〜足首から推定 */
  hipHeight: number;
  /** 正面を向いて立ったときの頭の回転(これを打ち消して正面を 0 にする) */
  headOffset: Quat;
}

export interface SolverOptions {
  /** 水平画角(度)。F1 */
  horizontalFov: number;
  /** 左右反転(鏡写し) */
  mirror: boolean;
  /** 頭の後ろの手を補正する。省略(古いプロジェクト)は true として扱う */
  fixHandsBehindHead?: boolean;
  // 平滑化(One Euro Filter)。省略(古いプロジェクト)は「あり・中・遅れなしオフ・範囲のみオフ」
  /** false で平滑化なし */
  smoothing?: boolean;
  smoothPreset?: 'weak' | 'mid' | 'strong' | 'custom';
  /** preset が custom のときの値(world の minCutoff・beta) */
  smoothMinCutoff?: number;
  smoothBeta?: number;
  /** 順方向+逆方向にかけて遅れを消す(録画・解析済みデータだけ) */
  smoothZeroLag?: boolean;
  /** 選択範囲だけに平滑化を適用する(境目は 0.2 秒ずつ混ぜる) */
  smoothRangeOnly?: boolean;
  // フットロック(接地の固定)。省略(古いプロジェクト)は「オフ・範囲のみオフ」
  footLock?: boolean;
  footLockRangeOnly?: boolean;
  // 手・顔。省略(古いプロジェクト)はオフ。保存済みの観測は、オフにしても消さず出力に使わないだけ
  hands?: boolean;
  face?: boolean;
  /** 後ろ向きを判定して左右・奥行きを直す(録画・解析済みのデータだけ。「手」「顔」をオンにして取ったデータが必要)。省略(古いプロジェクト)はオフ */
  backFacing?: boolean;
  /**
   * 写真から作った静止したクリップ(全コマ同じポーズ)。当てはめは 1 コマを慣らしてから全部の時刻に写す。
   * back は「後ろ向きとして扱う」(写真には時間の流れがないので、後ろ向きの自動判定は使わず手動で決める)
   */
  still?: { back: boolean };
}

/** 保存するプロジェクト(F10) */
export interface ProjectFile {
  format: 'gvrm-mocap-project';
  version: 1;
  createdAt: string;
  options: SolverOptions;
  calibration: Calibration | null;
  frames: RawFrame[];
  trim: { start: number; end: number } | null;
  /** アバターの校正(ON/OFF と、アバターごとの微調整)。省略(古いプロジェクト)は読み込み時の設定のまま */
  avatarCalibration?: AvatarCalibrationStore;
}
