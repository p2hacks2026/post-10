// 1 コマずつ受け取って符号化し、書き出し先(Output)へ流す。全コマをメモリにためない。
// MP4・WebM は WebCodecs の VideoEncoder + muxer、GIF は gifenc、連番 PNG は fflate(zip)。
import { Muxer as Mp4Muxer, StreamTarget as Mp4Target } from 'mp4-muxer';
import { Muxer as WebmMuxer, StreamTarget as WebmTarget } from 'webm-muxer';
import { applyPalette, GIFEncoder, quantize, type Palette } from 'gifenc';
import { Zip, ZipPassThrough } from 'fflate';
import type { Size } from '../avatar/snapshot';
import { KEYFRAME_SECONDS, avcCodecs, flattenForGif, gifDelays, sequenceName, videoBitrate, vp9Codec, type Quality } from './animation';
import type { Output } from './output';

export interface FrameSink {
  /** 描いたコマ(2D キャンバス)を受け取る。呼び出し側はこれが終わるまで、キャンバスを書き換えない(使い回すため) */
  add(canvas: HTMLCanvasElement, index: number): Promise<void>;
  /** パレットを先に決める形式(GIF)だけ: 全コマを一度流して色を集める → 集め終わったら ready */
  sample?(canvas: HTMLCanvasElement, index: number): void;
  ready?(): void;
  finish(): Promise<void>;
  abort(): Promise<void>;
}

export interface VideoOptions {
  size: Size;
  fps: number;
  frames: number;
  quality: Quality;
  alpha: boolean;
}

/** このブラウザが、WebM の透過(VP9 の alpha: 'keep')を符号化できるか。今の Chrome は未対応で、対応したら自動で使えるようにするための確認 */
export async function webmAlphaSupported(): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined') return false;
  try {
    const r = await VideoEncoder.isConfigSupported({ codec: vp9Codec({ w: 1280, h: 720 }, 30), width: 1280, height: 720, alpha: 'keep' });
    return r.supported === true;
  } catch {
    return false;
  }
}

/** 符号化できる設定を探す。見つからなければ null(MP4 は High → Main → Baseline の順に試す) */
async function findConfig(kind: 'mp4' | 'webm', o: VideoOptions): Promise<VideoEncoderConfig | null> {
  const { w, h } = o.size;
  const base = { width: w, height: h, bitrate: videoBitrate(o.size, o.fps, o.quality), framerate: o.fps, latencyMode: 'quality' as const };
  const list: VideoEncoderConfig[] =
    kind === 'mp4'
      ? avcCodecs(o.size, o.fps).map((codec) => ({ ...base, codec, avc: { format: 'avc' as const } }))
      : [{ ...base, codec: vp9Codec(o.size, o.fps), ...(o.alpha ? { alpha: 'keep' as const } : {}) }];
  for (const c of list) {
    try {
      if ((await VideoEncoder.isConfigSupported(c)).supported) return c;
    } catch {
      /* 次の候補へ */
    }
  }
  return null;
}

/**
 * MP4(H.264)・WebM(VP9)の符号化。
 * MP4 の fastStart は「コマ数ぶんの moov の場所を先頭に確保する」形(expectedVideoChunks)にする: 再生・SNS の取り込みが早く(moov が先頭)、
 * それでいて映像はディスクへ少しずつ書ける(メモリにためる 'in-memory' や、対応が狭い 'fragmented' を避ける)。コマ数は決まっているので使える
 */
export async function videoSink(kind: 'mp4' | 'webm', out: Output, o: VideoOptions): Promise<FrameSink> {
  if (typeof VideoEncoder === 'undefined') throw new Error('このブラウザは動画の書き出し(WebCodecs)に対応していません。Chrome・Edge を使ってください');
  const config = await findConfig(kind, o);
  if (!config) throw new Error(`このブラウザ・この PC では ${o.size.w}×${o.size.h} の${kind === 'mp4' ? ' H.264' : ' VP9'}を符号化できません。サイズを小さくするか、連番 PNG を使ってください`);
  const { w, h } = o.size;
  const target = { onData: (d: Uint8Array, p: number) => out.write(d, p), chunked: true };
  const muxer =
    kind === 'mp4'
      ? new Mp4Muxer({ target: new Mp4Target(target), video: { codec: 'avc', width: w, height: h, frameRate: o.fps }, fastStart: { expectedVideoChunks: o.frames } })
      : new WebmMuxer({ target: new WebmTarget(target), video: { codec: 'V_VP9', width: w, height: h, frameRate: o.fps, alpha: config.alpha === 'keep' } });

  let error: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      try {
        muxer.addVideoChunk(chunk, meta);
      } catch (e) {
        error ??= e as Error;
      }
    },
    error: (e) => void (error ??= e),
  });
  encoder.configure(config);
  const keyEvery = Math.max(1, Math.round(KEYFRAME_SECONDS * o.fps));
  const us = (i: number) => Math.round((i * 1e6) / o.fps);

  return {
    async add(canvas, i) {
      if (error) throw error;
      // エンコーダーの待ち行列がたまると、圧縮前のコマがメモリに積もる。少し待つ
      while (encoder.encodeQueueSize > 4) await new Promise((r) => setTimeout(r, 2));
      const frame = new VideoFrame(canvas, { timestamp: us(i), duration: us(i + 1) - us(i) });
      try {
        encoder.encode(frame, { keyFrame: i % keyEvery === 0 });
      } finally {
        frame.close();
      }
      await out.drain();
    },
    async finish() {
      await encoder.flush();
      encoder.close();
      if (error) throw error;
      muxer.finalize();
      await out.close();
    },
    async abort() {
      try {
        encoder.close();
      } catch {
        /* すでに閉じている */
      }
      await out.abort();
    },
  };
}

/** パレットに使う色を集める画素数の上限(全コマ合わせて。多いほど色が正確だが、集める・まとめるのに時間がかかる) */
const PALETTE_SAMPLES = 400_000;

export interface GifOptions {
  size: Size;
  fps: number;
  frames: number;
  /** 透明にする(1 ビットの透明。半透明の画素は背景色と混ぜて決める) */
  transparent: boolean;
  /** 半透明の縁と混ぜる色(透明でないときは背景そのもの) */
  bg: [number, number, number];
  loop: boolean;
}

/**
 * GIF の符号化。全コマで 1 つのパレットを使う(コマごとにパレットが変わると色がちらつくため)。
 * パレットは書き出す前に決める必要があるので、まず全コマから少しずつ画素を集め(sample)、決めてから(ready)書く(add)
 */
export function gifSink(out: Output, o: GifOptions): FrameSink {
  const { w, h } = o.size;
  const gif = GIFEncoder({ auto: false });
  const delays = gifDelays(o.frames, o.fps);
  const stride = Math.max(1, Math.floor((w * h * o.frames) / PALETTE_SAMPLES));
  const pool = new Uint8ClampedArray((PALETTE_SAMPLES + o.frames + 2) * 4);
  let used = 0;
  let palette: Palette = [];
  let transparentIndex = 0;
  const ctxOf = (c: HTMLCanvasElement) => c.getContext('2d', { willReadFrequently: true })!;
  const pixels = (c: HTMLCanvasElement) => {
    const img = ctxOf(c).getImageData(0, 0, w, h);
    flattenForGif(img.data, o.bg, o.transparent);
    return img.data;
  };
  if (o.transparent) used = 4; // 透明の色を必ずパレットに入れる(先頭の 1 画素 = [0,0,0,0])

  return {
    sample(canvas, i) {
      const d = pixels(canvas);
      for (let p = i % stride; p < w * h && used + 4 <= pool.length; p += stride) {
        pool.set(d.subarray(p * 4, p * 4 + 4), used);
        used += 4;
      }
    },
    ready() {
      const colors = o.transparent ? quantize(pool.subarray(0, used), 256, { format: 'rgba4444', oneBitAlpha: true }) : quantize(pool.subarray(0, used), 256);
      palette = colors;
      if (o.transparent) {
        transparentIndex = palette.findIndex((c) => c[3] === 0);
        if (transparentIndex < 0) {
          // 量子化で透明の色が残らなかったとき(ほとんど起きない): 末尾を透明にする
          transparentIndex = palette.length - 1;
          palette[transparentIndex] = [0, 0, 0, 0];
        }
      }
      gif.writeHeader();
    },
    async add(canvas, i) {
      const d = pixels(canvas);
      const index = applyPalette(d, palette, o.transparent ? 'rgba4444' : 'rgb565');
      // 透明な画素は、パレットに透明の色が複数あっても同じ番号にそろえる
      if (o.transparent) for (let p = 0; p < index.length; p++) if (d[p * 4 + 3] === 0) index[p] = transparentIndex;
      gif.writeFrame(index, w, h, {
        palette: i === 0 ? palette : undefined,
        first: i === 0,
        transparent: o.transparent,
        transparentIndex,
        delay: delays[i] * 10, // gifenc は ms で受け取り、1/100 秒に丸める
        repeat: o.loop ? 0 : -1,
      });
      out.write(gif.bytes());
      gif.reset();
      await out.drain();
    },
    async finish() {
      gif.finish();
      out.write(gif.bytes());
      await out.close();
    },
    abort: () => out.abort(),
  };
}

/** 連番 PNG を zip にする。PNG はすでに圧縮されているので、zip は圧縮しない(ZipPassThrough) */
export function zipSink(out: Output, frames: number): FrameSink {
  let error: Error | null = null;
  const zip = new Zip((err, chunk) => {
    if (err) error ??= err;
    else out.write(chunk);
  });
  return {
    async add(canvas, i) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('PNG に変換できませんでした');
      const file = new ZipPassThrough(sequenceName(i, frames));
      zip.add(file);
      file.push(new Uint8Array(await blob.arrayBuffer()), true);
      if (error) throw error;
      await out.drain();
    },
    async finish() {
      zip.end();
      if (error) throw error;
      await out.close();
    },
    abort: () => out.abort(),
  };
}
