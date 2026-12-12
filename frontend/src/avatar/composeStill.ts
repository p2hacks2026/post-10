import { drawPhoto, photo, pixelsPerMm } from './cheki'
import { avatarBounds, frameAvatar } from './avatarFraming'

export function encodePng(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG encoding failed')), 'image/png')
  })
}

// 写真面を覆う倍率からさらに拡大し、縦横どちらにも切り出し位置をずらす。
const backgroundZoom = 3
const backgrounds = import.meta.glob<string>(
  '../assets/avatar-backgrounds/*.{png,jpg,jpeg,webp}',
  { eager: true, query: '?url', import: 'default' }
)
// ビルドで変わる配信URLではなく、元のファイルパス順で番号を固定する。
const backgroundUrls = Object.keys(backgrounds).sort().map(path => backgrounds[path])

// FNV-1aで文字列を取り込み、MurmurHash3の最終処理で連番IDでもビットを分散する。
function sample(fortuneId: string, key: 'image' | 'x' | 'y') {
  const input = `${fortuneId}:${key}`
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash = Math.imul(hash ^ input.charCodeAt(i), 0x01000193)
  }
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b)
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35)
  return ((hash ^ (hash >>> 16)) >>> 0) / 2 ** 32
}

async function drawBackground(context: CanvasRenderingContext2D, fortuneId: string) {
  if (!backgroundUrls.length) throw new Error('No avatar backgrounds available')
  const image = new Image()
  image.src = backgroundUrls[Math.floor(sample(fortuneId, 'image') * backgroundUrls.length)]
  await image.decode()

  const { width, height } = context.canvas
  const scale = Math.max(1, width / image.naturalWidth, height / image.naturalHeight) * backgroundZoom
  const drawWidth = image.naturalWidth * scale
  const drawHeight = image.naturalHeight * scale
  const x = Math.floor(sample(fortuneId, 'x') * (Math.floor(drawWidth - width) + 1))
  const y = Math.floor(sample(fortuneId, 'y') * (Math.floor(drawHeight - height) + 1))
  context.drawImage(image, -x, -y, drawWidth, drawHeight)
}

export async function composeStill(transparent: Blob | null, fortuneId: string) {
  const image = transparent && await createImageBitmap(transparent)
  try {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas 2D is unavailable')
    // 同じキャンバスを測定に使い、合成時は元の解像度から直接描く。
    let bounds = null
    if (image) {
      canvas.width = canvas.height = 256
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      bounds = avatarBounds(context.getImageData(0, 0, canvas.width, canvas.height))
    }
    canvas.width = photo.width * pixelsPerMm
    canvas.height = photo.height * pixelsPerMm
    await drawBackground(context, fortuneId)
    if (image && bounds) {
      const { x, y, width, height } = frameAvatar(image, canvas, bounds)
      context.drawImage(image, x, y, width, height)
    } else if (image) {
      context.scale(pixelsPerMm, pixelsPerMm)
      drawPhoto(context, image)
    }
    return await encodePng(canvas)
  } finally {
    image?.close()
  }
}
