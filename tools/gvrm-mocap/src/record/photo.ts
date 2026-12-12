// 写真 1 枚からポーズを作る: 体は IMAGE モード(Heavy 固定)で推定し、手・顔は元の解像度から切り出して推定する。
// 結果の 1 コマを、同じポーズが続く「静止したクリップ」(stillFrames)にして、録画データと同じ流れに載せる。
import { PoseTracker } from '../pose/tracker';
import { LM } from '../pose/landmarks';
import type { RawFrame } from '../types';

/** 静止したクリップのコマの間隔(書き出しの fps は bake が補間するので、同じポーズどうしなら何でもよい) */
export const PHOTO_FPS = 30;
/** 体の推定に使う画像の長辺(px)。手・顔の切り出しは元の解像度から取る */
export const PHOTO_MAX_SIDE = 1920;
/** 肩・腰 4 点の visibility の平均がこれ未満なら断る */
export const PHOTO_REJECT = 0.3;
/** これ未満なら、クリップは作るが信頼度が低めだと知らせる */
export const PHOTO_WARN = 0.5;
export const PHOTO_SECONDS = { min: 0.1, max: 60 };

/** 1 コマを seconds 秒続く静止したクリップにする。最後のコマの t が長さになる(タイムラインの長さ = 最後のコマの t のため) */
export function stillFrames(frame: RawFrame, seconds: number, fps = PHOTO_FPS): RawFrame[] {
  const n = Math.max(1, Math.round(seconds * fps));
  return Array.from({ length: n + 1 }, (_, i) => ({ ...frame, t: i / fps }));
}

/** 体の向きを決める肩・腰 4 点の確からしさ(visibility の平均)。当てはめはこの 4 点で胴体を決めるので、ここが低いと向きが崩れる */
export function torsoConfidence(frame: RawFrame): number {
  const keys = [LM.leftShoulder, LM.rightShoulder, LM.leftHip, LM.rightHip];
  return keys.reduce((s, i) => s + (frame.image[i]?.visibility ?? 0), 0) / keys.length;
}

/** HEIC / HEIF は Chrome で読めないので、読む前に見分けて変換を案内する */
export function isHeic(file: { name: string; type: string }): boolean {
  return /^image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);
}

export interface PhotoResult {
  frame: RawFrame;
  /** 向き(EXIF)を反映した元の解像度の画像。小窓の重ね表示用。使い終わったら close する */
  bitmap: ImageBitmap;
  confidence: number;
}

/** 写真を推定する。augment は体の推定のあとに呼ばれる(手・顔を足す。source は元の解像度の画像) */
export async function analyzePhoto(file: File, augment: (frame: RawFrame, source: ImageBitmap) => void): Promise<PhotoResult> {
  if (isHeic(file)) throw new Error('HEIC は読めません。JPG か PNG に変換してください');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('画像を読み込めませんでした(jpg / png / webp)');
  }
  let tracker: PoseTracker | null = null;
  try {
    const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const small = document.createElement('canvas');
    small.width = Math.round(bitmap.width * scale);
    small.height = Math.round(bitmap.height * scale);
    small.getContext('2d')!.drawImage(bitmap, 0, 0, small.width, small.height);
    // 1 回きりの推定なので、選んでいるモデルに関係なく Heavy(ライブのトラッカーとは別に作って閉じる)
    tracker = await PoseTracker.create('heavy', 'IMAGE');
    // 座標は 0〜1 なので、大きさだけ元の写真に戻せば、手・顔の切り出しは元の解像度から取れる
    const frame = tracker.detectImage(small, 0, bitmap.width, bitmap.height);
    if (!frame) throw new Error('人物が見つかりませんでした');
    const confidence = torsoConfidence(frame);
    if (confidence < PHOTO_REJECT) throw new Error(`体の向きを決める点(肩・腰)がはっきり写っていません(信頼度 ${confidence.toFixed(2)})`);
    augment(frame, bitmap);
    return { frame, bitmap, confidence };
  } catch (e) {
    bitmap.close();
    throw e;
  } finally {
    tracker?.close();
  }
}
