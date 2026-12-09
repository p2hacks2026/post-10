import { useState } from 'react'
import { useRuntime } from '../api/runtime'
import { GoogleMark } from '../components/GoogleMark'
import { SubHeader } from '../components/SubHeader'
import './AccessPage.css'

/** Figma: login (33:92, light page) / signup (33:67, dark page, Google button part). */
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
    <div className="access">
      <SubHeader title={mode === 'signup' ? '新規登録' : 'ログイン'} backTo="/" />
      <div className="access__body">
        <button className="access__google" type="button"
          disabled={!signIn || state === 'pending'} onClick={() => void startSignIn()}>
          <GoogleMark />
          Google でログイン
        </button>
        {!signIn && <p className="access__message" role="alert">接続設定を確認してください。</p>}
        {state === 'error' && <p className="access__message" role="alert">認証を開始できませんでした。もう一度お試しください。</p>}
      </div>
    </div>
  )
}
