// frontend で node --test tests/web-push.test.mjs を実行。実際の購読・送信は行わない。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, watch: null }
})
const { inspectDevice, enablePush, disablePush, disconnectBeforeLogout } =
  await vite.ssrLoadModule('/src/push/subscriptions.ts')
const { ApiError } = await vite.ssrLoadModule('/src/api/types.ts')
await vite.close()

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
  assert.equal(await inspectDevice(api), 'hidden')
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

test('サーバー未登録は自動登録せず、鍵が変わると解除する', async t => {
  const { api, calls } = fixture(t, { registered: true, rotated: true })
  assert.equal((await inspectDevice(api)).subscriptionId, null)
  assert.deepEqual(calls, ['status', 'delete', 'unsubscribe'])
})

test('ブラウザだけに残った購読はOFF扱い', async t => {
  const { api, calls } = fixture(t, { registered: true })
  api.status = async () => ({ subscriptionId: null, enabled: false })
  assert.equal((await inspectDevice(api)).subscriptionId, null)
  assert.deepEqual(calls, [])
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
  runInNewContext(sw, { self, URL })
  for (const data of [null, { json() { throw new Error() } },
    { json: () => ({ title: 'テスト', body: '通知', url: 'https://other.invalid' }) }]) {
    events.push({ data, waitUntil(p) { assert.ok(p) } })
  }
  assert.equal(notifications.length, 3)
  assert.deepEqual(notifications[2], ['テスト', '通知'])
  let pending
  const event = { notification: { close() { actions.push('close') } }, waitUntil(p) { pending = p } }
  events.notificationclick(event)
  await pending
  windows = [{ url: target, async navigate(url) { actions.push(url); return this }, async focus() { actions.push('focus') } }]
  events.notificationclick(event)
  await pending
  assert.deepEqual(actions, ['close', target, 'close', target, 'focus'])
})
