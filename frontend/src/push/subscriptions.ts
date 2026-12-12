import { ApiError } from '../api/types'
import type { PushApi } from '../api/types'
import { isAppleMobile, isStandalone } from '../standalone'

export type Device = {
  manager: PushManager
  key: Uint8Array<ArrayBuffer> | null
  subscriptionId: string | null
}

export type PushState = 'hidden' | 'install' | 'unsupported' | 'error' | 'login' | 'invalid' | Device

// 受付枠は60秒。ヘッダー欠落時や不正値では1枠分待つ。
export function retrySeconds(header?: string | null) {
  const value = header?.trim() ?? ''
  const seconds = Number(value)
  return /^\d+$/.test(value) && seconds > 0 && Number.isSafeInteger(seconds * 1000) ? seconds : 60
}

// Reactの再描画前の連打も同期的に止める。待機期限はON操作だけに適用する。
export class PushGate {
  private busy = false
  private until = 0

  remaining() {
    return Math.max(0, Math.ceil((this.until - Date.now()) / 1000))
  }

  start(enabling: boolean) {
    if (this.busy || (enabling && this.remaining())) return false
    this.busy = true
    return true
  }

  limit(header?: string | null) {
    this.until = Date.now() + retrySeconds(header) * 1000
  }

  finish() {
    this.busy = false
  }
}

function decodeKey(value: string) {
  const raw = atob(value.replace(/-/g, '+').replace(/_/g, '/'))
  const key = Uint8Array.from(raw, c => c.charCodeAt(0))
  if (key.length !== 65 || key[0] !== 4) throw new Error('Invalid application server key')
  return key
}

function sameKey(subscription: PushSubscription, key: Uint8Array) {
  const stored = subscription.options.applicationServerKey
  if (!stored) return false
  const bytes = new Uint8Array(stored)
  return bytes.length === key.length && key.every((value, i) => bytes[i] === value)
}

async function withTimeout<T>(task: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Push timeout')), ms)
    })])
  } finally {
    clearTimeout(timer)
  }
}

// 通信失敗や想定外の応答を「未登録」と解釈して購読を消さない。
async function subscriptionStatus(api: PushApi, endpoint: string) {
  const status = await api.status(endpoint)
  if (status.enabled === false && status.subscriptionId === null) return status
  if (status.enabled === true && typeof status.subscriptionId === 'string' && status.subscriptionId) return status
  throw new Error('Invalid push status')
}

export async function inspectDevice(api: PushApi, signal?: AbortSignal): Promise<PushState> {
  const config = await api.config().catch(error => {
    if (error instanceof ApiError && error.status === 401) throw error
    return null
  })
  const available = config?.available === true
  if (isAppleMobile() && !isStandalone()) return available ? 'install' : 'hidden'
  if (!window.isSecureContext || !('Notification' in window) || !('PushManager' in window) ||
      !('serviceWorker' in navigator)) return available ? 'unsupported' : 'hidden'

  // 新規登録の可否にかかわらず、既存購読は照合・解除できる。
  const { pushManager: manager } = await withTimeout(navigator.serviceWorker.ready, 8000)
  if (!manager) return 'unsupported'
  const subscription = await manager.getSubscription()
  const key = available ? decodeKey(config.publicKey) : null
  let subscriptionId = null
  if (subscription) {
    const status = await subscriptionStatus(api, subscription.endpoint)
    signal?.throwIfAborted()
    if (!status.enabled || Notification.permission === 'denied' || (key && !sameKey(subscription, key))) {
      // 未登録と他人の購読は区別できない。以前の利用者宛ての通知を残さない。
      await removeSubscription(api, manager, subscription, status.subscriptionId)
    } else {
      subscriptionId = status.subscriptionId
    }
  }
  if (!key && !subscriptionId) return config ? 'hidden' : 'error'
  return { manager, key, subscriptionId }
}

async function unsubscribe(manager: PushManager, subscription: PushSubscription) {
  if (!await subscription.unsubscribe() && (await manager.getSubscription())?.endpoint === subscription.endpoint) {
    throw new Error('Push subscription is still active')
  }
}

async function removeSubscription(api: PushApi, manager: PushManager, subscription: PushSubscription, id: string | null) {
  if (id && (await api.remove(id)).enabled !== false) throw new Error('Invalid push removal')
  await unsubscribe(manager, subscription)
}

async function register(api: PushApi, subscription: PushSubscription) {
  const result = await api.register(subscription.toJSON())
  if (result.enabled !== true || typeof result.subscriptionId !== 'string' || !result.subscriptionId.trim()) {
    throw new Error('Invalid push registration')
  }
  return result
}

export async function enablePush(api: PushApi, device: Device) {
  const { manager, key } = device
  if (!key) return null
  // 権限の確認は必ずボタンのイベント内で、他の非同期処理より先に行う。
  const permission = Notification.permission === 'default'
    ? await Notification.requestPermission() : Notification.permission
  if (permission !== 'granted') return null

  const subscribe = () => manager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  let subscription = await manager.getSubscription()
  if (subscription && !sameKey(subscription, key)) {
    const status = await subscriptionStatus(api, subscription.endpoint)
    await removeSubscription(api, manager, subscription, status.subscriptionId)
    subscription = null
  }
  subscription ??= await subscribe()
  try {
    return await register(api, subscription)
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 409 &&
      error.payload.code === 'push_subscription_conflict')) throw error
    // 他アカウントの購読を上書きせず、端末側で新しく作り直す。再試行は1回だけ。
    await unsubscribe(manager, subscription)
    const fresh = await subscribe()
    return register(api, fresh)
  }
}

export async function disablePush(api: PushApi, device: Device) {
  const subscription = await device.manager.getSubscription()
  if (subscription) await removeSubscription(api, device.manager, subscription, device.subscriptionId)
  else if (device.subscriptionId) await api.remove(device.subscriptionId)
}

// config が無効・取得中でも、セッションがあるうちにこの端末の解除を試みる。
export async function disconnectBeforeLogout(api: PushApi) {
  if (!('serviceWorker' in navigator)) return
  try {
    const device = await withTimeout(navigator.serviceWorker.getRegistration()
      .then(async registration => {
        const manager = registration?.pushManager
        const current = await manager?.getSubscription()
        return manager && current ? { manager, current } : null
      }), 1000)
    if (!device) return
    const { manager, current } = device
    try {
      const { subscriptionId } = await withTimeout(subscriptionStatus(api, current.endpoint), 1500)
      if (subscriptionId) await withTimeout(api.remove(subscriptionId), 1500)
    } finally {
      // サーバーが応答しなくても、この端末への通知は止める。
      await withTimeout(unsubscribe(manager, current), 1000)
    }
  } catch {
    // 通信失敗・端末側の解除失敗でもログアウトを続行する。購読情報は記録しない。
    console.warn('この端末の通知解除を確認できませんでした。')
  }
}
