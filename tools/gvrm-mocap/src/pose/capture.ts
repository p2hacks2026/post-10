// 体の推定の結果(RawFrame)に、手・顔の推定を足す。体とは別のモジュール(HandTracker / FaceTracker)で、
// 体の推定の手首・頭のまわりを切り出して拡大してから推定し、同じコマの hands / face に入れる(時刻 = コマで合成)。
// 手・顔がオフのときはこのクラスを呼ばないので、体だけの流れには何も影響しない。
import { HandTracker } from '../hand/handTracker';
import { FaceTracker } from '../face/faceTracker';
import { LM } from './landmarks';
import { HAND_MATCH_RATIO, cropToSource, drawCrop, faceCrop, handCrop, matchWrist, type CropRect } from './crop';
import type { HandObservation, RawFrame } from '../types';

/** 切り出した画像を拡大する大きさ(px)。Hand Landmarker の入力(224)、Face Landmarker の入力(256)より大きければ足りる */
export const CROP_PIXELS = 256;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** 1 コマあたりの処理時間(ms)。指数移動平均。まだ測っていなければ null */
export interface HandFaceTiming {
  hand: number | null;
  face: number | null;
}

export class HandFaceCapture {
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  readonly timing: HandFaceTiming = { hand: null, face: null };

  constructor(
    public hands: HandTracker | null,
    public face: FaceTracker | null,
  ) {
    this.canvas.width = this.canvas.height = CROP_PIXELS;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: false })!;
  }

  private measure(key: 'hand' | 'face', ms: number) {
    this.timing[key] = this.timing[key] === null ? ms : this.timing[key]! * 0.9 + ms * 0.1;
  }

  /** raw に hands / face を足す(raw を書き換える)。見つからなければ何も足さない */
  run(raw: RawFrame, video: CanvasImageSource, want: { hands: boolean; face: boolean }) {
    if (want.hands && this.hands) this.runHands(raw, video, this.hands);
    if (want.face && this.face) this.runFace(raw, video, this.face);
  }

  private runHands(raw: RawFrame, video: CanvasImageSource, tracker: HandTracker) {
    const t0 = performance.now();
    const found: Partial<Record<'left' | 'right', { obs: HandObservation; wrist: { x: number; y: number }; rect: CropRect }>> = {};
    for (const side of ['left', 'right'] as const) {
      const rect = handCrop(raw, side);
      if (!rect) continue;
      drawCrop(this.ctx, video, rect, CROP_PIXELS);
      const hands = tracker.detect(this.canvas).filter((h) => h.world.length === 21 && h.image.length === 21);
      // 左右のラベルは見ない。体の推定の手首に近い手を、その側の手にする
      const poseWrist = { x: raw.image[side === 'left' ? LM.leftWrist : LM.rightWrist].x * raw.width, y: raw.image[side === 'left' ? LM.leftWrist : LM.rightWrist].y * raw.height };
      const k = matchWrist(rect, poseWrist, hands.map((h) => h.image[0]));
      if (k < 0) continue;
      const h = hands[k];
      found[side] = {
        obs: { world: h.world.map((p) => ({ x: r4(p.x), y: r4(p.y), z: r4(p.z) })), score: r4(h.score), ...(h.handed ? { handed: h.handed } : {}) },
        wrist: cropToSource(rect, h.image[0].x, h.image[0].y),
        rect,
      };
    }
    // 両方の範囲で同じ手が見つかった(2 つの手が重なるほど近い)ときは、体の推定の手首に近いほうだけ残す
    const { left, right } = found;
    if (left && right && Math.hypot(left.wrist.x - right.wrist.x, left.wrist.y - right.wrist.y) < 0.2 * HAND_MATCH_RATIO * (left.rect.size / 2)) {
      const d = (s: 'left' | 'right') => {
        const i = s === 'left' ? LM.leftWrist : LM.rightWrist;
        return Math.hypot(found[s]!.wrist.x - raw.image[i].x * raw.width, found[s]!.wrist.y - raw.image[i].y * raw.height);
      };
      delete found[d('left') <= d('right') ? 'right' : 'left'];
    }
    this.measure('hand', performance.now() - t0);
    if (found.left || found.right) raw.hands = { ...(found.left ? { left: found.left.obs } : {}), ...(found.right ? { right: found.right.obs } : {}) };
  }

  private runFace(raw: RawFrame, video: CanvasImageSource, tracker: FaceTracker) {
    const rect = faceCrop(raw);
    if (!rect) return;
    const t0 = performance.now();
    drawCrop(this.ctx, video, rect, CROP_PIXELS);
    const blend = tracker.detect(this.canvas);
    this.measure('face', performance.now() - t0);
    if (blend) raw.face = { blend };
  }

  close() {
    this.hands?.close();
    this.face?.close();
  }
}
