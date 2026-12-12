import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useLocation } from 'react-router'
import { useRuntime } from '../api/runtime'
import { ApiError } from '../api/types'
import { disablePush, enablePush, inspectDevice, PushGate } from './subscriptions'
import type { PushState } from './subscriptions'

function useDevicePush() {
  const { api, isAuthenticated } = useRuntime()
  const push = isAuthenticated ? api?.push : undefined
  const [state, setState] = useState<PushState>('hidden')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [revision, setRevision] = useState(0)
  const [gate] = useState(() => new PushGate())
  const [seconds, setSeconds] = useState(0)
  const { pathname } = useLocation()
  const previous = useRef(pathname)

  useEffect(() => {
    if (pathname === '/settings' && previous.current !== pathname && !busy) {
      setMessage('')
      setRevision(value => value + 1)
    }
    previous.current = pathname
  }, [pathname, busy])

  const waiting = seconds > 0
  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(() => setSeconds(gate.remaining()), 1000)
    return () => clearInterval(timer)
  }, [waiting, gate])

  useEffect(() => {
    if (!push) return
    const controller = new AbortController()
    const { signal } = controller
    setState('hidden')
    // StrictModeで即座に破棄されたエフェクトから購読を二重に解除しない。
    void Promise.resolve().then(() => signal.aborted ? 'hidden' as const : inspectDevice(push, signal)).then(result => {
      if (!signal.aborted) setState(result)
    }).catch(error => {
      if (signal.aborted) return
      const status = error instanceof ApiError ? error.status : null
      setState(status === 401 ? 'login' : status === 422 ? 'invalid' : 'error')
    })
    return () => controller.abort()
  }, [push, revision])

  async function toggle() {
    if (!push || typeof state !== 'object' || !gate.start(!state.subscriptionId)) return
    setBusy(true)
    setMessage('')
    try {
      if (state.subscriptionId) {
        await disablePush(push, state)
        setState(state.key ? { ...state, subscriptionId: null } : 'hidden')
        setMessage('この端末の通知をオフにしました。')
      } else {
        const registration = await enablePush(push, state)
        if (!registration) {
          setMessage('通知はオフのままです。')
          return
        }
        setState({ ...state, subscriptionId: registration.subscriptionId })
        setMessage('この端末の通知をオンにしました。')
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 429 && !state.subscriptionId) {
        gate.limit(error.retryAfter)
        setSeconds(gate.remaining())
      } else if (error instanceof ApiError && error.status === 401) {
        setState('login')
      } else if (error instanceof ApiError && error.status === 422) {
        setState('invalid')
      } else if (error instanceof ApiError && error.status === 409 && error.payload.code === 'push_unavailable') {
        setState('hidden')
      } else {
        setMessage('一時的に通知の変更を確認できませんでした。現在の設定をご確認ください。')
        // 解除の途中で失敗した場合も、サーバーの登録状況を確認し直す。
        setRevision(value => value + 1)
      }
    } finally {
      gate.finish()
      setBusy(false)
    }
  }

  const limited = waiting && typeof state === 'object' && !state.subscriptionId
  return {
    state, busy, limited, toggle, retry: () => setRevision(value => value + 1),
    message: limited ? `登録回数の上限に達しました。あと${seconds}秒後にもう一度お試しください。` : message
  }
}

const PushContext = createContext<ReturnType<typeof useDevicePush> | null>(null)

export function PushProvider({ children }: { children: ReactNode }) {
  const value = useDevicePush()
  return <PushContext.Provider value={value}>{children}</PushContext.Provider>
}

export function usePush() {
  const value = useContext(PushContext)
  if (!value) throw new Error('PushProvider is missing')
  return value
}
