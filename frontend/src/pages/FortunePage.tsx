import { useState } from 'react'
import { useRuntime } from '../api/runtime'
import type { LatestFortune, Me } from '../api/types'
import './FortunePage.css'

// 静止画の状態。描画処理（T014の描画部分）から渡す。未接続の間は rendering のまま仮の写真面を表示する。
export type Still =
  | { state: 'rendering' }
  | { state: 'ready'; url: string }
  | { state: 'failed'; retry: () => void }

function formatDate(date: string) {
  const [, month, day] = date.split('-')
  return `${Number(month)}月${Number(day)}日`
}

export function FortunePage({ me, latest, onRefresh, still = { state: 'rendering' } }: {
  me: Me
  latest: LatestFortune
  onRefresh: () => void
  still?: Still
}) {
  const { api } = useRuntime()
  const [pending, setPending] = useState(false)
  const [actionError, setActionError] = useState(false)

  async function run(action: () => Promise<unknown>) {
    setPending(true)
    setActionError(false)
    try {
      await action()
      onRefresh()
    } catch {
      setActionError(true)
    } finally {
      setPending(false)
    }
  }

  const stopped = latest.status === 'stopped' || !me.delivery.enabled || me.initialStatus === 'paused'
  return (
    <div className="fortune">
      <h1 className="visually-hidden">オツゲ</h1>
      {/* 装飾。.glb 差し替え予定: frontend/public/models/polaroidAnimation.glb */}
      <div className="fortune-camera" aria-hidden="true"><div className="fortune-camera-slot" /></div>
      {stopped ? (
        <div className="fortune-message">
          <p>{me.delivery.resumeOn ? `${me.delivery.resumeOn} から配信再開` : '配信停止中'}</p>
          {!me.delivery.enabled && api && (
            <button disabled={pending} onClick={() => void run(() => api.setDelivery({ enabled: true }))}>
              翌日から再開する
            </button>
          )}
        </div>
      ) : latest.status === 'published' ? (
        <article className="fortune-result">
          <figure className="fortune-cheki">
            <div className="fortune-photo">
              {still.state === 'ready' && <img src={still.url} alt="オツゲの分身" />}
              {still.state === 'failed' && <p role="alert">画像を表示できませんでした</p>}
            </div>
          </figure>
          {still.state === 'failed' && (
            <button className="fortune-button" onClick={still.retry}>画像を再試行</button>
          )}
          <p className="fortune-date">
            <time dateTime={latest.fortune.targetDate}>{formatDate(latest.fortune.targetDate)}</time>のオツゲ
          </p>
          <p className="fortune-body">{latest.fortune.body}</p>
          {/* T024 の SaveCardButton に置き換える。画像の準備ができるまで無効 */}
          <button className="fortune-button" disabled>画像を保存</button>
        </article>
      ) : me.initialStatus === 'failed' ? (
        <div className="fortune-message">
          <p role="alert">オツゲを生成できませんでした。</p>
          {api && (
            <button className="fortune-button" disabled={pending} onClick={() => void run(api.retryInitial)}>
              生成を再試行
            </button>
          )}
        </div>
      ) : (
        <p className="fortune-message" role="status">
          {me.initialStatus === 'processing' ? 'オツゲを生成中…' : 'オツゲの公開待ち'}
        </p>
      )}
      {actionError && <p className="fortune-message" role="alert">操作に失敗しました。もう一度試してください。</p>}
    </div>
  )
}
