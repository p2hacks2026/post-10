import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useRuntime } from '../api/runtime'
import { ApiError } from '../api/types'
import { disablePush, enablePush, inspectDevice, logInvalidFields } from './subscriptions'
import type { PushState } from './subscriptions'

function useDevicePush() {
  const { api, isAuthenticated } = useRuntime()
  const push = isAuthenticated ? api?.push : undefined
  const [state, setState] = useState<PushState>('hidden')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [revision, setRevision] = useState(0)
  const locked = useRef(false)

  useEffect(() => {
    if (!push) return
    let active = true
    setState('hidden')
    // StrictModeで即座に破棄されたエフェクトから購読を二重に解除しない。
    void Promise.resolve().then(() => active ? inspectDevice(push) : 'hidden' as const).then(result => {
      if (active) setState(result)
    }).catch(error => {
      logInvalidFields(error)
      if (active) setState('error')
    })
    return () => { active = false }
  }, [push, revision])

  async function toggle() {
    if (!push || locked.current || typeof state !== 'object') return
    locked.current = true
    setBusy(true)
    setMessage('')
    try {
      if (state.subscriptionId) {
        await disablePush(push, state)
        setState({ ...state, subscriptionId: null })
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
      logInvalidFields(error)
      if (error instanceof ApiError && error.status === 409 && error.payload.code === 'push_unavailable') {
        setState('hidden')
      } else {
        setMessage('通知設定を変更できませんでした。もう一度お試しください。')
        // 解除の途中で失敗した場合も、サーバーの登録状況を確認し直す。
        if (state.subscriptionId) setRevision(value => value + 1)
      }
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  return { state, busy, message, toggle, retry: () => setRevision(value => value + 1) }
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
