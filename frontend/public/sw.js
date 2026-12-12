// 空の通知や形式の違う通知でも必ず表示する。本文やAPI応答は保存しない。
self.addEventListener('push', event => {
  let payload
  try {
    payload = event.data?.json()
  } catch {
    // 汎用の文面で表示する。
  }
  const title = typeof payload?.title === 'string' && payload.title.trim() || 'オツゲ'
  const body = typeof payload?.body === 'string' && payload.body.trim() || '新しいオツゲが届きました。'
  event.waitUntil(self.registration.showNotification(title, { body, icon: '/icon-192.png' }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(openFortune())
})

async function openFortune() {
  const target = new URL('/fortune', self.location.origin)
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  // 編集中のフォームや認証中のタブはそのまま残す。表示中のオツゲも再取得する。
  const existing = windows.find(client => {
    const url = new URL(client.url)
    return url.origin === target.origin && url.pathname === target.pathname
  })
  if (existing) {
    try {
      const refreshed = await existing.navigate(target.href)
      if (refreshed) return await refreshed.focus()
    } catch {
      // 一覧取得後にタブが閉じられた場合は新しく開く。
    }
  }
  return self.clients.openWindow(target.href)
}
