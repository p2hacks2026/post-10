import { useEffect, useRef, useState } from 'react'
import { usePush } from './PushProvider'
import { AppLink } from '../components/AppLink'
import './PushControls.css'

const promptKey = 'otuge:push-prompt-seen'
const installHelp = 'Safariの共有メニューから「ホーム画面に追加」を選び、追加したアイコンから開いてください。'

function PushError() {
  const { state, retry } = usePush()
  if (state === 'login') return <p>通知設定には再ログインが必要です。<AppLink to="/login">ログインへ</AppLink></p>
  if (state === 'invalid') return <p>この端末の購読情報の形式または有効期限に問題があります。</p>
  return <>
    <p>一時的に通知設定を確認できません。時間をおいてお試しください。</p>
    <button type="button" onClick={retry}>再読み込み</button>
  </>
}

export function PushSettings() {
  const { state, busy, limited, message, toggle } = usePush()
  if (state === 'hidden') return null
  const enabled = typeof state === 'object' && !!state.subscriptionId
  const denied = typeof state === 'object' && Notification.permission === 'denied'

  return (
    <section className="push-settings" aria-labelledby="push-title">
      <h2 id="push-title">この端末の通知</h2>
      {state === 'install' ? <p>{installHelp}</p>
        : state === 'unsupported' ? <p>このブラウザでは通知を利用できません。</p>
        : typeof state === 'string' ? <PushError /> : <>
          <p>通知の変更はこの端末にすぐ反映されます。「配信を停止」を保存すると、全端末でオツゲの生成・公開・通知が止まります。</p>
          {!state.key && <p>現在は登録済みの通知の解除のみできます。</p>}
          {denied && <p>通知がブロックされています。端末またはブラウザの設定で通知を許可してください。</p>}
          <button type="button" role="switch" aria-checked={enabled} aria-label="この端末の通知"
            disabled={busy || limited || (denied && !enabled)} onClick={() => void toggle()}>
            {busy ? '変更中…' : enabled ? 'オン' : 'オフ'}
          </button>
          <p role="status">{message}</p>
        </>}
    </section>
  )
}

function alreadyPrompted() {
  try {
    return localStorage.getItem(promptKey) === '1'
  } catch {
    return true
  }
}

// このブラウザで最初に公開済みのオツゲを表示した後に一度だけ案内する。
export function PushPrompt() {
  const { state, busy, limited, message, toggle } = usePush()
  const [dismissed, setDismissed] = useState(alreadyPrompted)
  const [attempted, setAttempted] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const failed = attempted && (state === 'login' || state === 'invalid' || state === 'error')
  const show = !dismissed && (failed || (typeof state === 'object' && !!state.key && !state.subscriptionId &&
    Notification.permission !== 'denied'))

  useEffect(() => {
    if (!show || !dialog.current?.showModal) return
    dialog.current.showModal()
    try {
      localStorage.setItem(promptKey, '1')
    } catch {
      // 記録できなくても閲覧を続けられる。
    }
  }, [show])

  if (!show) return null
  return (
    <dialog className="push-prompt" ref={dialog} aria-labelledby="push-prompt-title"
      onClose={() => setDismissed(true)}>
      <h2 id="push-prompt-title">新しいオツゲを通知で受け取りますか？</h2>
      {failed ? <PushError /> : <>
        <p>この端末にお知らせします。あとから登録情報変更画面でも設定できます。</p>
        <p role="status">{message}</p>
        <button type="button" disabled={busy || limited} onClick={() => { setAttempted(true); void toggle() }}>
          {busy ? '設定中…' : '通知をオンにする'}
        </button>
      </>}
      <button type="button" onClick={() => dialog.current?.close()}>あとで</button>
    </dialog>
  )
}
