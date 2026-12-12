// 空の通知や形式の違う通知でも必ず表示する。本文やAPI応答は保存しない。
self.addEventListener('push', event => {
  let title = 'オツゲ'
  let body = '通知の受信テストです。'
  try {
    const data = event.data?.json()
    if (data?.url === '/fortune' && typeof data.title === 'string' && data.title.trim() &&
        typeof data.body === 'string' && data.body.trim()) {
      title = data.title
      body = data.body
    }
  } catch {
    // 空や不正なペイロードでも通知を表示する。
  }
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
  const candidates = windows.filter(client => client.url === target.href)
    .concat(windows.filter(client => client.url === target.origin + '/'))
  for (const client of candidates) {
    try {
      if (await requestRefresh(client)) return await client.focus()
    } catch {
      // 一覧取得後にタブが閉じられた場合は新しく開く。
    }
  }
  return self.clients.openWindow(target.href)
}

// 古いFEや応答できないタブは上書きしない。
function requestRefresh(client) {
  const channel = new MessageChannel()
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), 500)
    channel.port1.onmessage = event => {
      clearTimeout(timer)
      resolve(event.data === true)
    }
    client.postMessage('open-fortune', [channel.port2])
  }).finally(() => channel.port1.close())
}
