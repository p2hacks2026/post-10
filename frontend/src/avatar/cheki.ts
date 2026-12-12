// 幅×高さ。88×108mm の台紙で上・左右の余白を均等にする。
export const frame = { width: 88, height: 108 }
export const photo = { width: 77, height: 79 }
export const pixelsPerMm = 10
export const inset = (frame.width - photo.width) / 2
export const photoCenterY = inset + photo.height / 2 - frame.height / 2

// 撮影済みの構図を保ち、写真面の中央に画像全体を収める。
export function drawPhoto(ctx: CanvasRenderingContext2D, image: HTMLImageElement | ImageBitmap) {
  const sourceWidth = image instanceof HTMLImageElement ? image.naturalWidth : image.width
  const sourceHeight = image instanceof HTMLImageElement ? image.naturalHeight : image.height
  const scale = Math.min(photo.width / sourceWidth, photo.height / sourceHeight)
  const width = sourceWidth * scale
  const height = sourceHeight * scale
  ctx.drawImage(image, (photo.width - width) / 2, (photo.height - height) / 2, width, height)
}

// 合成済みの旧画像では、余白を排出中の写真面と同色にする。
export function drawStoredPhoto(ctx: CanvasRenderingContext2D, image: HTMLImageElement) {
  ctx.fillStyle = '#444'
  ctx.fillRect(0, 0, photo.width, photo.height)
  drawPhoto(ctx, image)
}
