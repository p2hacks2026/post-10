export async function registerPushWorker() {
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return
  try {
    navigator.serviceWorker.addEventListener('message', event => {
      if (event.origin !== location.origin || event.data !== 'open-fortune' || !event.ports[0]) return
      // SPA遷移後の現在地をページ側で確認し、編集中・認証中なら応答だけ返す。
      const reusable = !location.search && !location.hash &&
        (location.pathname === '/' || location.pathname === '/fortune')
      event.ports[0].postMessage(reusable)
      if (reusable) location.replace('/fortune')
    })
    await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
  } catch {
    console.warn('Service Workerを登録できませんでした。')
  }
}
