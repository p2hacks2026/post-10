export function isAppleMobile() {
  // iPadのデスクトップ表示ではMacと同じユーザーエージェントになる。
  const { userAgent, maxTouchPoints } = navigator
  return /iPhone|iPad/i.test(userAgent) || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1)
}

export function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
}
