import { ApiError } from '../api/types'
import type { PushApi } from '../api/types'
import { isAppleMobile, isStandalone } from '../standalone'

export type Device = {
  manager: PushManager
  key: Uint8Array<ArrayBuffer>
  subscriptionId: string | null
}

export type PushState = 'hidden' | 'install' | 'unsupported' | 'error' | Device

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

export async function inspectDevice(api: PushApi): Promise<PushState> {
  const config = await api.config().catch(error => {
    logInvalidFields(error)
    return null
  })
  if (config?.available !== true) return 'hidden'
  if (isAppleMobile() && !isStandalone()) return 'install'
  if (!window.isSecureContext || !('Notification' in window) || !('PushManager' in window) ||
      !('serviceWorker' in navigator)) return 'unsupported'

  const { pushManager: manager } = await withTimeout(navigator.serviceWorker.ready, 8000)
  const key = decodeKey(config.publicKey)
  const subscription = await manager.getSubscription()
  let subscriptionId = null
  if (subscription) {
    const status = await api.status(subscription.endpoint)
    if (sameKey(subscription, key)) {
      subscriptionId = status.subscriptionId
    } else {
      await removeSubscription(api, manager, subscription, status.subscriptionId)
    }
  }
  return { manager, key, subscriptionId }
}

async function unsubscribe(manager: PushManager, subscription: PushSubscription) {
  if (!await subscription.unsubscribe() && (await manager.getSubscription())?.endpoint === subscription.endpoint) {
    throw new Error('Push subscription is still active')
  }
}

async function removeSubscription(api: PushApi, manager: PushManager, subscription: PushSubscription, id: string | null) {
  if (id) await api.remove(id)
  await unsubscribe(manager, subscription)
}

export async function enablePush(api: PushApi, device: Device) {
  // 権限の確認は必ずボタンのイベント内で、他の非同期処理より先に行う。
  const permission = Notification.permission === 'default'
    ? await Notification.requestPermission() : Notification.permission
  if (permission !== 'granted') return null

  const { manager, key } = device
  const subscribe = () => manager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  let subscription = await manager.getSubscription()
  if (subscription && !sameKey(subscription, key)) {
    const status = await api.status(subscription.endpoint)
    await removeSubscription(api, manager, subscription, status.subscriptionId)
    subscription = null
  }
  subscription ??= await subscribe()
  try {
    return await api.register(subscription.toJSON())
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 409 &&
      error.payload.code === 'push_subscription_conflict')) throw error
    // 他アカウントの購読を上書きせず、端末側で新しく作り直す。再試行は1回だけ。
    await unsubscribe(manager, subscription)
    const fresh = await subscribe()
    return api.register(fresh.toJSON())
  }
}

export async function disablePush(api: PushApi, device: Device) {
  const subscription = await device.manager.getSubscription()
  if (device.subscriptionId) await api.remove(device.subscriptionId)
  if (subscription) await unsubscribe(device.manager, subscription)
}

// config が無効・取得中でも、セッションがあるうちにこの端末の解除を試みる。
export async function disconnectBeforeLogout(api: PushApi) {
  if (!('serviceWorker' in navigator)) return
  try {
    const subscription = await withTimeout(navigator.serviceWorker.getRegistration()
      .then(registration => registration?.pushManager?.getSubscription()), 1000)
    if (!subscription) return
    try {
      const { subscriptionId } = await withTimeout(api.status(subscription.endpoint), 1500)
      if (subscriptionId) await withTimeout(api.remove(subscriptionId), 1500)
    } finally {
      // サーバーが応答しなくても、この端末への通知は止める。
      await withTimeout(subscription.unsubscribe(), 1000)
    }
  } catch (error) {
    logInvalidFields(error)
    // 通信失敗・端末側の解除失敗でもログアウトを続行する。
  }
}

export function logInvalidFields(error: unknown) {
  if (error instanceof ApiError && error.status === 422) {
    console.warn('通知購読の入力エラー', Object.keys(error.payload.fieldErrors ?? {}))
  }
}
