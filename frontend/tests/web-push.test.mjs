// frontend で node --test tests/web-push.test.mjs を実行。実際の購読・送信は行わない。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false,
  ssr: { noExternal: ['@supabase/supabase-js'] },
  plugins: [{
    name: 'mock-supabase-auth',
    enforce: 'pre',
    resolveId(id) {
      if (id === '@supabase/supabase-js') return '\0mock-auth'
      if (id === '../avatar/convertPly') return '\0mock-avatar'
    },
    load(id) {
      if (id === '\0mock-avatar') return 'export const avatarMediaType = "application/octet-stream"'
      if (id === '\0mock-auth') return `
        const session = { user: { id: 'mock' }, access_token: 'test' }
        export const createClient = () => ({ auth: {
          onAuthStateChange: fn => fn('INITIAL_SESSION', session),
          getSession: async () => ({ data: { session } })
        } })
      `
    }
  }],
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, watch: null }
})
const { inspectDevice, enablePush, disablePush, disconnectBeforeLogout, PushGate, retrySeconds } =
  await vite.ssrLoadModule('/src/push/subscriptions.ts')
const { registerPushWorker } = await vite.ssrLoadModule('/src/push/worker.ts')
const { ApiError } = await vite.ssrLoadModule('/src/api/types.ts')
const { createLiveClient } = await vite.ssrLoadModule('/src/api/live.ts')
await vite.close()

test('otuge-apiの認証付き登録でRetry-Afterを取得し、他APIの401を維持する', async t => {
  let api
  createLiveClient('https://example.invalid', 'anon').observeRuntime(runtime => { api = runtime.api })
  const json = { endpoint: 'https://push.invalid', expirationTime: null, keys: { auth: 'a', p256dh: 'b' } }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.get('Authorization'), 'Bearer test')
    if (url.endsWith('/me')) return new Response(null, { status: 401 })
    assert.equal(url, 'https://example.invalid/functions/v1/otuge-api/push/subscriptions')
    assert.equal(options.method, 'POST')
    assert.deepEqual(JSON.parse(options.body), json)
    return Response.json({ code: 'push_registration_rate_limited' }, { status: 429, headers: { 'Retry-After': '13' } })
  })
  await assert.rejects(api.push.register(json), { status: 429, retryAfter: '13' })
  await assert.rejects(api.getMe(), { status: 401, message: 'unauthenticated' })
})

function fixture(t, { conflicts = 0, registered = false, rotated = false } = {}) {
  const calls = []
  const key = new Uint8Array(65).fill(255)
  key[0] = 4
  let count = 0
  function subscription() {
    const endpoint = 'https://push.example.invalid/' + ++count
    const json = { endpoint, expirationTime: null, keys: { auth: 'test', p256dh: 'test' } }
    return {
      endpoint, options: { applicationServerKey: key.slice().buffer }, toJSON: () => json,
      async unsubscribe() { calls.push('unsubscribe'); current = null; return true }
    }
  }
  let current = registered ? subscription() : null
  if (rotated) current.options.applicationServerKey = new ArrayBuffer(65)
  const manager = {
    async getSubscription() { return current },
    async subscribe(options) {
      calls.push('subscribe')
      assert.equal(options.userVisibleOnly, true)
      assert.deepEqual(options.applicationServerKey, key)
      current = subscription()
      return current
    }
  }
  const registration = { pushManager: manager }
  const globals = {
    window: { isSecureContext: true, Notification: {}, PushManager: {}, matchMedia: () => ({ matches: false }) },
    Notification: { permission: 'default', async requestPermission() { calls.push('permission'); return 'granted' } },
    navigator: { userAgent: 'Android', serviceWorker: {
      ready: Promise.resolve(registration), async getRegistration() { return registration }
    } }
  }
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name])
  }
  const api = {
    async config() { return { available: true, publicKey: Buffer.from(key).toString('base64url') } },
    async status(endpoint) {
      assert.equal(endpoint, current.endpoint)
      calls.push('status')
      return { enabled: true, subscriptionId: 'id' }
    },
    async register(json) {
      assert.equal(json, current.toJSON())
      calls.push('register')
      if (conflicts-- > 0) throw new ApiError(409, { code: 'push_subscription_conflict' })
      return { enabled: true, subscriptionId: 'id' }
    },
    async remove(id) { assert.equal(id, 'id'); calls.push('delete'); return { enabled: false } }
  }
  return { api, calls }
}

test('available=false、取得失敗では案内を出さず、iPadのタブでは追加方法を示す', async t => {
  const { api, calls } = fixture(t)
  navigator.userAgent = 'Macintosh'
  navigator.maxTouchPoints = 5
  assert.equal(await inspectDevice(api), 'install')
  api.config = async () => ({ available: false, publicKey: null })
  assert.equal(await inspectDevice(api), 'hidden')
  api.config = async () => { throw new Error() }
  navigator.userAgent = 'Android'
  assert.equal(await inspectDevice(api), 'error')
  assert.deepEqual(calls, [])
})

test('権限拒否時は購読しない', async t => {
  const { api, calls } = fixture(t)
  Notification.permission = 'denied'
  assert.equal(await enablePush(api, await inspectDevice(api)), null)
  assert.deepEqual(calls, [])
})

for (const conflicts of [1, 2]) {
  test('競合' + conflicts + '回でも再登録は1回だけ', async t => {
    const { api, calls } = fixture(t, { conflicts })
    const result = enablePush(api, await inspectDevice(api))
    if (conflicts === 1) assert.equal((await result).subscriptionId, 'id')
    else await assert.rejects(result, /push_subscription_conflict/)
    assert.deepEqual(calls, ['permission', 'subscribe', 'register', 'unsubscribe', 'subscribe', 'register'])
  })
}

test('対象外エラーは再試行しない', async t => {
  const { api, calls } = fixture(t)
  api.register = async () => { throw new ApiError(409, { code: 'push_unavailable' }) }
  await assert.rejects(enablePush(api, await inspectDevice(api)), /push_unavailable/)
  assert.deepEqual(calls, ['permission', 'subscribe'])
})

test('公開鍵が変わると旧購読を解除し、自動登録しない', async t => {
  const { api, calls } = fixture(t, { registered: true, rotated: true })
  assert.equal((await inspectDevice(api)).subscriptionId, null)
  assert.deepEqual(calls, ['status', 'delete', 'unsubscribe'])
})

test('ブラウザだけに残った購読はOFF扱い', async t => {
  const { api, calls } = fixture(t, { registered: true })
  api.status = async () => ({ subscriptionId: null, enabled: false })
  assert.equal((await inspectDevice(api)).subscriptionId, null)
  assert.deepEqual(calls, ['unsubscribe'])
})

test('通知OFFはDELETE後に端末側を解除', async t => {
  const { api, calls } = fixture(t, { registered: true })
  await disablePush(api, await inspectDevice(api))
  assert.deepEqual(calls, ['status', 'delete', 'unsubscribe'])
})

test('ログアウトはDELETEが失敗しても端末側の解除を試して続行', async t => {
  const { api, calls } = fixture(t, { registered: true })
  api.remove = async () => { calls.push('delete'); throw new Error() }
  await disconnectBeforeLogout(api)
  assert.deepEqual(calls, ['status', 'delete', 'unsubscribe'])
})

const sw = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8')
test('空・破損・通常のpushで必ず通知し、外部URLを無視して /fortune を開く', async () => {
  const notifications = [], actions = [], events = {}
  const target = 'https://example.invalid/fortune'
  let windows = []
  const self = {
    location: { origin: 'https://example.invalid' },
    addEventListener(name, fn) { events[name] = fn },
    registration: { async showNotification(title, options) { notifications.push([title, options.body]) } },
    clients: { async matchAll() { return windows }, async openWindow(url) { actions.push(url) } }
  }
  runInNewContext(sw, { self, URL, MessageChannel, setTimeout, clearTimeout })
  for (const data of [null, { json() { throw new Error() } },
    { json: () => ({ title: 'テスト', body: '通知', url: 'https://other.invalid' }) }]) {
    events.push({ data, waitUntil(p) { assert.ok(p) } })
  }
  assert.equal(notifications.length, 3)
  assert.deepEqual(notifications[2], ['オツゲ', '通知の受信テストです。'])
  events.push({ data: { json: () => ({ title: '新着', body: '公開しました', url: '/fortune' }) }, waitUntil() {} })
  assert.deepEqual(notifications[3], ['新着', '公開しました'])
  let pending
  const event = { notification: { close() { actions.push('close') } }, waitUntil(p) { pending = p } }
  events.notificationclick(event)
  await pending
  windows = [{ url: target, postMessage(message, [port]) { actions.push(message); port.postMessage(true) },
    async focus() { actions.push('focus') } }]
  events.notificationclick(event)
  await pending
  assert.deepEqual(actions, ['close', target, 'close', 'open-fortune', 'focus'])
})

for (const unavailable of ['off', 'offline']) {
  test(unavailable + ' でも本人の既存購読のみ解除できる', async t => {
    const { api, calls } = fixture(t, { registered: true })
    api.config = async () => {
      if (unavailable === 'offline') throw new Error()
      return { available: false, publicKey: null }
    }
    const device = await inspectDevice(api)
    assert.equal(device.subscriptionId, 'id')
    assert.equal(device.key, null)
    assert.equal(await enablePush(api, device), null)
    await disablePush(api, device)
    assert.deepEqual(calls, ['status', 'delete', 'unsubscribe'])
    assert.equal(await inspectDevice(api), unavailable === 'off' ? 'hidden' : 'error')
  })
}

test('非対応なら権限要求も登録もしない', async t => {
  const { api, calls } = fixture(t)
  delete window.PushManager
  assert.equal(await inspectDevice(api), 'unsupported')
  assert.deepEqual(calls, [])
})

test('状態確認の通信失敗を未登録扱いにしない', async t => {
  const { api, calls } = fixture(t, { registered: true })
  api.status = async () => { throw new Error('offline') }
  await assert.rejects(inspectDevice(api), /offline/)
  assert.deepEqual(calls, [])
})

test('別アカウントの購読は対象外ユーザーでも端末から外し、他人の登録を削除しない', async t => {
  const { api, calls } = fixture(t, { registered: true })
  api.config = async () => ({ available: false, publicKey: null })
  api.status = async () => ({ enabled: false, subscriptionId: null })
  assert.equal(await inspectDevice(api), 'hidden')
  assert.deepEqual(calls, ['unsubscribe'])
})

test('登録応答が失われても再照合でONを復元し二重登録しない', async t => {
  const { api, calls } = fixture(t)
  api.register = async () => { calls.push('register'); throw new Error('timeout') }
  await assert.rejects(enablePush(api, await inspectDevice(api)), /timeout/)
  assert.equal((await inspectDevice(api)).subscriptionId, 'id')
  assert.deepEqual(calls, ['permission', 'subscribe', 'register', 'status'])
})

test('DELETE成功後に端末の解除が失敗しても再照合で解除をやり直す', async t => {
  const { api, calls } = fixture(t, { registered: true })
  const device = await inspectDevice(api)
  const current = await device.manager.getSubscription()
  const original = current.unsubscribe
  current.unsubscribe = async () => false
  await assert.rejects(disablePush(api, device), /still active/)
  current.unsubscribe = original
  api.status = async () => ({ enabled: false, subscriptionId: null })
  assert.equal((await inspectDevice(api)).subscriptionId, null)
  assert.deepEqual(calls, ['status', 'delete', 'unsubscribe'])
})

test('同じ利用者の別端末の登録には触らない', async t => {
  const { api, calls } = fixture(t, { registered: true })
  const first = await inspectDevice(api)
  const second = fixture(t, { registered: true })
  await disablePush(api, first)
  assert.equal((await inspectDevice(second.api)).subscriptionId, 'id')
  assert.deepEqual(calls, ['status', 'delete', 'unsubscribe'])
  assert.deepEqual(second.calls, ['status'])
})

test('不完全な応答を未登録扱いして購読を消さない', async t => {
  const { api, calls } = fixture(t, { registered: true })
  api.status = async () => ({})
  await assert.rejects(inspectDevice(api), /Invalid push status/)
  assert.deepEqual(calls, [])
})

test('通知タップでトップを再利用し、OAuth・設定画面は維持する', async () => {
  const origin = 'https://example.invalid'
  const events = {}, actions = []
  const windows = ['/auth/callback?code=test', '/settings', '/fortune?code=test', '/fortune', '/'].map(path => ({
    url: origin + path,
    postMessage(message, [port]) { actions.push([path, message]); port.postMessage(path === '/') },
    async focus() { actions.push('focus') }
  }))
  const self = {
    location: { origin },
    addEventListener(name, fn) { events[name] = fn },
    clients: { async matchAll() { return windows } }
  }
  runInNewContext(sw, { self, URL, MessageChannel, setTimeout, clearTimeout })
  let pending
  events.notificationclick({ notification: { close() {} }, waitUntil(p) { pending = p } })
  await pending
  assert.deepEqual(actions, [['/fortune', 'open-fortune'], ['/', 'open-fortune'], 'focus'])
})

test('429で指定秒数だけONを止め、連打と自動再送を防ぐ。OFFは可能', async t => {
  const { api, calls } = fixture(t)
  const device = await inspectDevice(api)
  const gate = new PushGate()
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const register = api.register
  api.register = async () => {
    calls.push('429')
    throw new ApiError(429, { code: 'push_registration_rate_limited' }, '7')
  }
  assert.ok(gate.start(true))
  const pending = enablePush(api, device)
  assert.equal(gate.start(true), false)
  await assert.rejects(pending, error => {
    gate.limit(error.retryAfter)
    return error.status === 429
  })
  gate.finish()
  assert.equal(gate.remaining(), 7)
  assert.ok(gate.start(false))
  gate.finish()
  now += 6999
  assert.equal(gate.start(true), false)
  now++
  assert.equal(gate.remaining(), 0)
  assert.deepEqual(calls, ['permission', 'subscribe', '429'])
  api.register = register
  assert.ok(gate.start(true))
  assert.equal((await enablePush(api, device)).enabled, true)
})

test('Retry-After 欠落・不正値では60秒待つ', () => {
  for (const value of [undefined, null, '', '0', '-2', '3s', '1.5', '1e2', '9'.repeat(30)]) {
    assert.equal(retrySeconds(value), 60)
  }
  assert.equal(retrySeconds(' 12 '), 12)
})

for (const status of [401, 422, 503]) {
  test(status + ' で購読の自動再送をしない', async t => {
    const { api, calls } = fixture(t)
    api.register = async () => { calls.push('register'); throw new ApiError(status, { code: 'failed' }) }
    await assert.rejects(enablePush(api, await inspectDevice(api)), { status })
    assert.deepEqual(calls, ['permission', 'subscribe', 'register'])
  })
}

test('通知API未配備と認証切れを区別する', async t => {
  const { api } = fixture(t)
  api.config = async () => { throw new ApiError(404, { code: 'not_found' }) }
  assert.equal(await inspectDevice(api), 'error')
  api.config = async () => { throw new ApiError(401, { code: 'unauthenticated' }) }
  await assert.rejects(inspectDevice(api), { status: 401 })
})

test('登録結果のenabledとIDが揃わなければONにしない', async t => {
  const { api } = fixture(t)
  const device = await inspectDevice(api)
  for (const result of [{ enabled: false, subscriptionId: 'id' }, { enabled: true }]) {
    api.register = async () => result
    await assert.rejects(enablePush(api, device), /Invalid push registration/)
  }
})

test('HTTPSでルートにSWを登録・更新し、SPA遷移後の編集中画面を保護する', async t => {
  fixture(t)
  const calls = []
  let receive
  navigator.serviceWorker.addEventListener = (_, handler) => { receive = handler }
  navigator.serviceWorker.register = async (...args) => calls.push(args)
  window.isSecureContext = false
  await registerPushWorker()
  assert.deepEqual(calls, [])
  window.isSecureContext = true
  await registerPushWorker()
  assert.deepEqual(calls, [['/sw.js', { scope: '/', updateViaCache: 'none' }]])
  const origin = 'https://example.invalid'
  globalThis.location = { origin, replace: url => calls.push(url) }
  t.after(() => { delete globalThis.location })
  for (const pathname of ['/settings', '/login', '/auth/callback', '/fortune']) {
    location.pathname = pathname
    receive({ origin, data: 'open-fortune', ports: [{ postMessage: value => calls.push(value) }] })
  }
  assert.deepEqual(calls.slice(1), [false, false, false, true, '/fortune'])
})
