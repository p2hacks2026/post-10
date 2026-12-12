import { useEffect, useRef, useState } from 'react'
import { isStandalone } from '../standalone'
import './HomeScreenGuide.css'

const seenKey = 'otuge.homeScreenGuideSeen'

function shouldShowGuide() {
  // iPadのデスクトップ表示ではMacと同じユーザーエージェントになる。
  const { userAgent, maxTouchPoints } = navigator
  const isIPadDesktop = /Macintosh/i.test(userAgent) && maxTouchPoints > 1
  if (isStandalone() || (!/iPhone|iPad/i.test(userAgent) && !isIPadDesktop)) return false
  if (window.location.pathname === '/auth/callback') return false
  try {
    return !localStorage.getItem(seenKey)
  } catch {
    // Without storage we cannot reliably limit the guide to the first visit.
    return false
  }
}

export function HomeScreenGuide() {
  const [visible, setVisible] = useState(shouldShowGuide)
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = dialog.current
    if (!element || !element.showModal) return
    element.showModal()
    try {
      localStorage.setItem(seenKey, '1')
    } catch {
      // Storage may be full. The guide can still be dismissed.
    }
  }, [])

  if (!visible) return null
  return (
    <dialog className="home-guide" ref={dialog} aria-labelledby="home-guide-title"
      onClose={() => setVisible(false)}>
      <h2 id="home-guide-title">ホーム画面に追加</h2>
      <p>ホーム画面から、オツゲをすぐに開けます。</p>
      <ol>
        <li>Safariでこのページを開き、共有ボタンをタップ</li>
        <li>「ホーム画面に追加」を選択</li>
        <li>「Webアプリとして開く」があればオンにして「追加」をタップ</li>
      </ol>
      <form method="dialog"><button type="submit">スキップして続ける</button></form>
    </dialog>
  )
}
