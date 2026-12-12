import { drawPhoto, photo, pixelsPerMm } from './cheki'

export function encodePng(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG encoding failed')), 'image/png')
  })
}

// 写真面を覆う倍率からさらに拡大し、縦横どちらにも切り出し位置をずらす。
const backgroundZoom = 3
const backgroundUrls = Object.values(import.meta.glob<string>(
  '../assets/avatar-backgrounds/*.{png,jpg,jpeg,webp}',
  { eager: true, query: '?url', import: 'default' }
))

async function drawRandomBackground(context: CanvasRenderingContext2D) {
  if (!backgroundUrls.length) throw new Error('No avatar backgrounds available')
  const image = new Image()
  image.src = backgroundUrls[Math.floor(Math.random() * backgroundUrls.length)]
  await image.decode()

  const { width, height } = context.canvas
  const scale = Math.max(1, width / image.naturalWidth, height / image.naturalHeight) * backgroundZoom
  const drawWidth = image.naturalWidth * scale
  const drawHeight = image.naturalHeight * scale
  const offset = (extra: number) => Math.floor(Math.random() * (Math.floor(extra) + 1))
  const x = offset(drawWidth - width)
  const y = offset(drawHeight - height)
  context.drawImage(image, -x, -y, drawWidth, drawHeight)
}

export async function composeStill(transparent: Blob | null) {
  const image = transparent && await createImageBitmap(transparent)
  try {
    const canvas = document.createElement('canvas')
    // API指定の撮影範囲を保ち、余った部分には背景だけを描く。
    canvas.width = photo.width * pixelsPerMm
    canvas.height = photo.height * pixelsPerMm
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas 2D is unavailable')
    await drawRandomBackground(context)
    if (image) {
      context.scale(pixelsPerMm, pixelsPerMm)
      drawPhoto(context, image)
    }
    return await encodePng(canvas)
  } finally {
    image?.close()
  }
}
