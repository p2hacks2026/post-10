// 姿勢推定(F2): MediaPipe Pose Landmarker をブラウザ内(WebAssembly)で動かす。
// Web 版は VIDEO モードで、requestAnimationFrame ごとに1枚ずつ推定する。
import { FilesetResolver, PoseLandmarker, type PoseLandmarkerResult } from '@mediapipe/tasks-vision';
import type { Landmark, RawFrame } from '../types';

export type ModelSize = 'lite' | 'full' | 'heavy';

const OFFICIAL = (size: ModelSize) =>
  `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${size}/float16/latest/pose_landmarker_${size}.task`;

/** public/models/ に置いたモデルがあればそれを使い、なければ公式の配布元から読む */
async function resolveModelUrl(size: ModelSize): Promise<string> {
  const local = `${import.meta.env.BASE_URL}models/pose_landmarker_${size}.task`;
  try {
    const res = await fetch(local, { method: 'HEAD' });
    const type = res.headers.get('content-type') ?? '';
    if (res.ok && !type.includes('text/html')) return local;
  } catch {
    /* ローカルにない */
  }
  return OFFICIAL(size);
}

export class PoseTracker {
  private constructor(
    private landmarker: PoseLandmarker,
    public readonly size: ModelSize,
    public readonly delegate: 'GPU' | 'CPU',
  ) {}

  /** 写真は前のコマがないので IMAGE モードで作る(VIDEO モードは前のコマの結果を引き継ぐ) */
  static async create(size: ModelSize, runningMode: 'VIDEO' | 'IMAGE' = 'VIDEO'): Promise<PoseTracker> {
    const vision = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe/wasm`);
    const modelAssetPath = await resolveModelUrl(size);
    // GPU が使えない環境(古い内蔵 GPU など)では CPU に切り替える
    for (const delegate of ['GPU', 'CPU'] as const) {
      try {
        const landmarker = await PoseLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath, delegate },
          runningMode,
          numPoses: 1,
          minPoseDetectionConfidence: 0.5,
          minPosePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
        return new PoseTracker(landmarker, size, delegate);
      } catch (e) {
        if (delegate === 'CPU') throw e;
        console.warn('GPU での初期化に失敗したので CPU で試します', e);
      }
    }
    throw new Error('unreachable');
  }

  private lastTimestamp = -1;

  /**
   * 1 フレーム推定する。人が見つからなければ null。
   * @param t 記録用の時刻(秒)
   */
  detect(source: HTMLVideoElement, t: number): RawFrame | null {
    // VIDEO モードはタイムスタンプが単調増加でないとエラーになる
    let ts = Math.round(performance.now());
    if (ts <= this.lastTimestamp) ts = this.lastTimestamp + 1;
    this.lastTimestamp = ts;

    return PoseTracker.toFrame(this.landmarker.detectForVideo(source, ts), t, source.videoWidth, source.videoHeight);
  }

  /**
   * IMAGE モードで 1 枚推定する。人が見つからなければ null。
   * width / height は記録する画像の大きさ(縮めた画像で推定しても、元の写真の大きさを入れる。手・顔の切り出しは元の解像度から取るため)
   */
  detectImage(source: HTMLCanvasElement | ImageBitmap, t: number, width: number, height: number): RawFrame | null {
    return PoseTracker.toFrame(this.landmarker.detect(source), t, width, height);
  }

  /** 推定の結果 → RawFrame。動画と写真で同じ形にするため 1 か所にまとめる */
  private static toFrame(result: PoseLandmarkerResult, t: number, width: number, height: number): RawFrame | null {
    const image = result.landmarks?.[0];
    const world = result.worldLandmarks?.[0];
    if (!image || !world) return null;
    const copy = (p: Landmark): Landmark => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility ?? 1 });
    return { t, image: image.map(copy), world: world.map(copy), width, height };
  }

  close() {
    this.landmarker.close();
  }
}
