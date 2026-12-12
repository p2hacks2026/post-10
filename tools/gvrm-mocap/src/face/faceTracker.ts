// 顔の推定: MediaPipe Face Landmarker(IMAGE モード、ブレンドシェイプだけ使う)。体の推定とは別のモジュール。
// 入力は、体の推定の頭のまわりを切り出して拡大した画像(src/pose/crop.ts)。
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { resolveModelUrl } from '../pose/modelUrl';
import { pickBlend } from '../solve/expressions';

const OFFICIAL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task';

export class FaceTracker {
  private constructor(
    private landmarker: FaceLandmarker,
    public readonly delegate: 'GPU' | 'CPU',
  ) {}

  static async create(): Promise<FaceTracker> {
    const vision = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe/wasm`);
    const modelAssetPath = await resolveModelUrl('face_landmarker.task', OFFICIAL);
    for (const delegate of ['GPU', 'CPU'] as const) {
      try {
        const landmarker = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath, delegate },
          runningMode: 'IMAGE',
          numFaces: 1,
          outputFaceBlendshapes: true,
          minFaceDetectionConfidence: 0.4,
          minFacePresenceConfidence: 0.4,
          minTrackingConfidence: 0.4,
        });
        return new FaceTracker(landmarker, delegate);
      } catch (e) {
        if (delegate === 'CPU') throw e;
        console.warn('顔の推定を GPU で初期化できなかったので CPU で試します', e);
      }
    }
    throw new Error('unreachable');
  }

  /** 顔が見つかれば、使うブレンドシェイプ(名前 → 0〜1)。見つからなければ null */
  detect(canvas: HTMLCanvasElement): Record<string, number> | null {
    const cats = this.landmarker.detect(canvas).faceBlendshapes?.[0]?.categories;
    if (!cats?.length) return null;
    return pickBlend(Object.fromEntries(cats.map((c) => [c.categoryName, c.score])));
  }

  close() {
    this.landmarker.close();
  }
}
