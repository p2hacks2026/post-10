// 手の推定: MediaPipe Hand Landmarker(IMAGE モード)。体の推定とは別のインスタンス・別のモジュール。
// 入力は、体の推定の手首のまわりを切り出して拡大した画像(src/pose/crop.ts)。切り出す範囲が毎コマ動くので、前のコマの結果を
// 引き継ぐ VIDEO モードは使わない。左手・右手のラベルは使わず、手首の位置で体の推定と対応づける(capture.ts)。
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { resolveModelUrl } from '../pose/modelUrl';
import type { Landmark } from '../types';

const OFFICIAL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task';

export interface DetectedHand {
  /** 切り出した画像の中の座標(0〜1) */
  image: Landmark[];
  /** 手の world(m) */
  world: Landmark[];
  score: number;
  /** Hand Landmarker 自身の左右のラベル(使わず、記録だけする) */
  handed?: 'Left' | 'Right';
}

export class HandTracker {
  private constructor(
    private landmarker: HandLandmarker,
    public readonly delegate: 'GPU' | 'CPU',
  ) {}

  static async create(): Promise<HandTracker> {
    const vision = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe/wasm`);
    const modelAssetPath = await resolveModelUrl('hand_landmarker.task', OFFICIAL);
    for (const delegate of ['GPU', 'CPU'] as const) {
      try {
        // 切り出して拡大した画像は、ふつうの映像より粗いので、検出のしきい値を少し下げる(0.5 → 0.4)
        const landmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath, delegate },
          runningMode: 'IMAGE',
          numHands: 2,
          minHandDetectionConfidence: 0.4,
          minHandPresenceConfidence: 0.4,
          minTrackingConfidence: 0.4,
        });
        return new HandTracker(landmarker, delegate);
      } catch (e) {
        if (delegate === 'CPU') throw e;
        console.warn('手の推定を GPU で初期化できなかったので CPU で試します', e);
      }
    }
    throw new Error('unreachable');
  }

  detect(canvas: HTMLCanvasElement): DetectedHand[] {
    const r = this.landmarker.detect(canvas);
    const copy = (p: Landmark): Landmark => ({ x: p.x, y: p.y, z: p.z });
    return (r.landmarks ?? []).map((lm, i) => ({
      image: lm.map(copy),
      world: (r.worldLandmarks?.[i] ?? []).map(copy),
      score: r.handedness?.[i]?.[0]?.score ?? 0,
      handed: ((c) => (c === 'Left' || c === 'Right' ? c : undefined))(r.handedness?.[i]?.[0]?.categoryName),
    }));
  }

  close() {
    this.landmarker.close();
  }
}
