import { useState } from 'react'
import { useRuntime } from '../api/runtime'

export function AccessPage({ mode }: { mode: 'login' | 'signup' }) {
  const { signIn } = useRuntime()
  const [state, setState] = useState<'idle' | 'pending' | 'error'>('idle')

  async function startSignIn() {
    if (!signIn) return
    setState('pending')
    try {
      await signIn()
    } catch {
      setState('error')
    }
  }

  return (
    <>
      <h1>{mode === 'signup' ? '新規登録' : 'ログイン'}</h1>
      <button disabled={!signIn || state === 'pending'} onClick={() => void startSignIn()}>
        Googleで続ける
      </button>
      {!signIn && <p role="alert">接続設定を確認してください。</p>}
      {state === 'error' && <p role="alert">認証を開始できませんでした。</p>}
    </>
  )
}
