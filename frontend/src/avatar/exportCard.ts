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
  const { canvas, context } = canvas2d(190 * SCALE, 291 * SCALE)
  context.scale(SCALE, SCALE)
  context.translate(95, 145.5)
  context.rotate(1.77 * Math.PI / 180)
  context.translate(-87, -138.5)
  const frame = context.createLinearGradient(57, -14, 117, 291)
  frame.addColorStop(0.0563, '#d9d9d9')
  frame.addColorStop(0.5892, '#c9c9c9')
  frame.addColorStop(0.7623, '#bfbfbf')
  frame.addColorStop(0.9799, '#a9a9a9')
  context.fillStyle = frame
  context.shadowColor = 'rgb(0 0 0 / 0.25)'
  context.shadowBlur = 4 * SCALE
  context.shadowOffsetY = 2 * SCALE
  context.fillRect(0, 0, 174, 277)
  context.shadowColor = 'transparent'

  const gradient = context.createLinearGradient(0, 0, 74, 219)
  gradient.addColorStop(0, '#ffe99e')
  gradient.addColorStop(0.5, '#8178ff')
  gradient.addColorStop(1, '#ff009b')
  context.fillStyle = gradient
  context.fillRect(13, 19, 148, 200)
  const fit = Math.min(148 / image.naturalWidth, 200 / image.naturalHeight)
  const width = image.naturalWidth * fit
  const height = image.naturalHeight * fit
  context.drawImage(image, 13 + (148 - width) / 2, 19 + (200 - height) / 2, width, height)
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

export async function exportCard(body: HTMLParagraphElement, captureCheki: () => HTMLCanvasElement) {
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
  const textTop = pad + cheki.height / SCALE + 48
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
  const url = URL.createObjectURL(png)
  const link = document.createElement('a')
  link.href = url
  link.download = 'otuge.png'
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    // Safari がダウンロード用の Blob URL を開く時間を確保する。
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
}
