// 縮小した透過画像で、薄い縁や孤立した点を除いて人物の範囲を測る。
export function avatarBounds({ width, height, data }: ImageData) {
  const columns = new Uint16Array(width)
  const rows = new Uint16Array(height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < 32) continue
      columns[x]++
      rows[y]++
    }
  }
  const visible = (count: number) => count >= 3
  const left = columns.findIndex(visible)
  const top = rows.findIndex(visible)
  if (left < 0 || top < 0) return null
  return {
    left: left / width,
    right: (columns.findLastIndex(visible) + 1) / width,
    top: top / height,
    bottom: (rows.findLastIndex(visible) + 1) / height
  }
}

export function frameAvatar(
  image: { width: number, height: number },
  photo: { width: number, height: number },
  bounds: NonNullable<ReturnType<typeof avatarBounds>>
) {
  const { left, right, top, bottom } = bounds
  const fit = Math.min(photo.width / image.width, photo.height / image.height)
  // 上と左右に5%の余白を取り、下半身は写真面の下に抜けてもよい。
  // 横に広いポーズでは手先を優先し、小さな像の過度な拡大も抑える。
  const scale = Math.min(
    photo.width * 0.9 / ((right - left) * image.width),
    photo.height * 1.15 / ((bottom - top) * image.height),
    fit * 1.85
  )
  const width = image.width * scale
  const height = image.height * scale
  return {
    x: (photo.width - (left + right) * width) / 2,
    y: Math.max(photo.height * 0.05 - top * height, photo.height - bottom * height),
    width,
    height
  }
}
