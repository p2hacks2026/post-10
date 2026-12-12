import { frame, inset, drawStoredPhoto } from './cheki'

const SCALE = 2

function canvas2d(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas 2D is unavailable')
  return { canvas, context }
}

// WebGL が使えない端末では .fortune-cheki と同じ枠で、表示済みの img を描く。
export function captureFallbackCheki(image: HTMLImageElement) {
  const unit = parseFloat(getComputedStyle(image.closest('figure')!).width) / frame.width
  const pad = 10
  const { canvas, context } = canvas2d(
    Math.ceil((frame.width * unit + pad * 2) * SCALE),
    Math.ceil((frame.height * unit + pad * 2) * SCALE)
  )
  context.translate(canvas.width / 2, canvas.height / 2)
  context.rotate(1.77 * Math.PI / 180)
  context.scale(unit * SCALE, unit * SCALE)
  context.translate(-frame.width / 2, -frame.height / 2)
  context.fillStyle = '#faf9f6'
  context.shadowColor = 'rgb(0 0 0 / 0.25)'
  context.shadowBlur = 4 * SCALE
  context.shadowOffsetY = 2 * SCALE
  context.fillRect(0, 0, frame.width, frame.height)
  context.shadowColor = 'transparent'
  context.translate(inset, inset)
  drawStoredPhoto(context, image)
  return canvas
}

// 実際の本文の行位置を取得し、ブラウザが適用した禁則処理と改行を出力でも使う。
function measureLines(body: HTMLParagraphElement, lineHeight: number) {
  const text = body.firstChild
  const lines = new Map<number, string>()
  if (!(text instanceof Text)) return lines

  const range = document.createRange()
  let offset = 0
  let firstTop: number | undefined
  for (const { segment } of new Intl.Segmenter('ja').segment(text.data)) {
    range.setStart(text, offset)
    offset += segment.length
    range.setEnd(text, offset)
    const rect = range.getBoundingClientRect()
    firstTop ??= rect.top
    if (segment === '\n' || segment === '\r\n' || segment === '\r') continue
    const line = Math.round((rect.top - firstTop) / lineHeight)
    lines.set(line, (lines.get(line) ?? '') + segment)
  }
  return lines
}

export async function createCardFile(body: HTMLParagraphElement, targetDate: string, captureCheki: () => HTMLCanvasElement) {
  const style = getComputedStyle(body)
  const font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  // フォントの通信に失敗した場合は、画面に表示された代替フォントを使う。
  await document.fonts.load(font, body.textContent).catch(() => {})
  await document.fonts.ready

  const lineHeight = parseFloat(style.lineHeight)
  const lines = measureLines(body, lineHeight)
  const cheki = captureCheki()
  const width = Math.ceil(Math.max(body.getBoundingClientRect().width * SCALE, cheki.width))
  const pad = 24
  const textTop = pad + cheki.height / SCALE + 36
  const height = Math.ceil((textTop + body.getBoundingClientRect().height + pad) * SCALE)
  const { canvas, context } = canvas2d(width, height)
  context.fillStyle = getComputedStyle(body.closest('.fortune')!).backgroundColor
  context.fillRect(0, 0, width, height)
  context.drawImage(cheki, (width - cheki.width) / 2, pad * SCALE)
  context.scale(SCALE, SCALE)
  context.font = font
  context.fillStyle = style.color
  context.letterSpacing = style.letterSpacing
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  for (const [line, content] of lines) {
    context.fillText(content, width / SCALE / 2, textTop + (line + 0.5) * lineHeight)
  }

  const png = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG encoding failed')), 'image/png')
  })
  return new File([png], `otuge_${targetDate.slice(2).replaceAll('-', '')}.png`, { type: png.type })
}

export function downloadCard(file: File) {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    // Safari がダウンロード用の Blob URL を開く時間を確保する。
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
}
