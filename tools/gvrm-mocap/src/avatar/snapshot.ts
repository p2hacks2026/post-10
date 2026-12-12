// プレビューの画像書き出し(PNG)の、ブラウザに依存しない計算。
// 描画そのものは AvatarView.snapshot() にあり、ここは縦横比・枠・サイズの上限・余白詰めの計算だけを持つ(テストできるように分けている)。

export interface Size {
  w: number;
  h: number;
}

/** プレビュー上の枠。値はプレビュー(キャンバス)の幅・高さに対する割合(0〜1 の外に出ることもある) */
export interface FrameRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const SNAPSHOT_PRESETS: { id: string; label: string; size: Size | null }[] = [
  { id: 'preview', label: 'プレビューと同じ', size: null }, // 表示サイズ × min(2, dpr) は呼び出し側で決める
  { id: 'sq1080', label: '正方形 1080×1080', size: { w: 1080, h: 1080 } },
  { id: 'sq2048', label: '正方形 2048×2048', size: { w: 2048, h: 2048 } },
  { id: 'land1080', label: '横 1920×1080(16:9)', size: { w: 1920, h: 1080 } },
  { id: 'port1080', label: '縦 1080×1920(9:16)', size: { w: 1080, h: 1920 } },
  { id: 'uhd', label: '4K 横 3840×2160', size: { w: 3840, h: 2160 } },
  { id: 'custom', label: 'カスタム', size: null },
];

/**
 * 書き出しサイズが使えるか。使えなければ理由を返す(選べなくして理由を見せるため)。
 * 上限は GPU が決める(テクスチャ・レンダーバッファ・ビューポートのうち小さい方)
 */
export function checkSnapshotSize(size: Size, max: Size): string | null {
  const { w, h } = size;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) return '幅と高さは 1 以上の整数にしてください';
  if (w > max.w || h > max.h) return `この GPU・ブラウザで描ける上限(${max.w}×${max.h})を超えています`;
  return null;
}

/**
 * 書き出しサイズとプレビューの縦横比から、書き出し用のカメラの aspect と、プレビュー上の枠を決める。
 * カメラの位置と縦の画角はそのままで aspect だけ変えるので、枠の高さはいつもプレビューいっぱい。
 * 書き出しの方が横長なら、枠は左右にはみ出す(プレビューより左右が広く写る)
 */
export function snapshotLayout(out: Size, preview: Size): { aspect: number; frame: FrameRect } {
  const aspect = out.w / out.h;
  const k = aspect / (preview.w / preview.h);
  return { aspect, frame: { left: (1 - k) / 2, top: 0, width: k, height: 1 } };
}

/**
 * 透明でない画素(alpha > 0)を囲む四角形 + 余白(px)。画像の外にはみ出さない。
 * 全部透明なら null(切り詰めるものがない)。data は RGBA の 1 画素 4 バイトで、alpha が straight でも premultiplied でも同じ結果になる
 */
export function opaqueBounds(data: ArrayLike<number>, w: number, h: number, margin: number): PixelRect | null {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] === 0) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y; // y は増える一方なので、最後に見つけた行が下端
    }
  }
  if (x1 < 0) return null;
  const m = Math.max(0, Math.floor(margin));
  const left = Math.max(0, x0 - m);
  const top = Math.max(0, y0 - m);
  const right = Math.min(w, x1 + 1 + m);
  const bottom = Math.min(h, y1 + 1 + m);
  return { x: left, y: top, w: right - left, h: bottom - top };
}
