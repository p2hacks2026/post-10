import { lazy, Suspense, useEffect, useState } from 'react'
import { useRuntime } from '../api/runtime'
import type { LatestFortune, Me } from '../api/types'
import './FortunePage.css'

// Three.js はオツゲ画面でだけ読み込む
const FortuneScene = lazy(() => import('./FortuneScene').then(m => ({ default: m.FortuneScene })))

// 静止画の状態。描画処理（T014の描画部分）から渡す。未接続の間は rendering のまま仮の写真面を表示する。
export type Still =
  | { state: 'rendering' }
  | { state: 'ready'; url: string }
  | { state: 'failed'; retry: () => void }

// shortcut: 閲覧済みは端末ごとに最新1件だけ記録する。端末間で共有するかは D-03 で決まったら見直す
const SEEN_KEY = 'otuge:seen-fortune'

function formatDate(date: string) {
  const [, month, day] = date.split('-')
  return `${Number(month)}月${Number(day)}日`
}

export function FortunePage({ me, latest, onRefresh, still: stillProp = { state: 'rendering' } }: {
  me: Me
  latest: LatestFortune
  onRefresh: () => void
  still?: Still
}) {
  const { api } = useRuntime()
  // shortcut: 描画処理とつなぐまで、開発用モックの「描画失敗」シナリオでだけ失敗表示を再現する。接続後は削除する
  const [mockRenderFailed, setMockRenderFailed] = useState(() =>
    __ALLOW_MOCK__ && new URLSearchParams(location.search).get('scenario') === 'renderFailed')
  const still: Still = mockRenderFailed ? { state: 'failed', retry: () => setMockRenderFailed(false) } : stillProp
  const [pending, setPending] = useState(false)
  const [actionError, setActionError] = useState(false)
  const stopped = latest.status === 'stopped' || !me.delivery.enabled || me.initialStatus === 'paused'
  const fortune = !stopped && latest.status === 'published' ? latest.fortune : null
  // 新着の初回だけ演出する。再閲覧と「視差効果を減らす」設定では完成した状態から表示する
  const [firstView] = useState(() => fortune !== null && localStorage.getItem(SEEN_KEY) !== fortune.id
    && !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [revealed, setRevealed] = useState(!firstView)
  const [sceneFailed, setSceneFailed] = useState(false)

  useEffect(() => {
    if (fortune) localStorage.setItem(SEEN_KEY, fortune.id)
  }, [fortune?.id])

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

  // Figma 147:210 RetryBlock（C案）。写真面の中央に重ねる
  const photoRetry = fortune && still.state === 'failed' && revealed && (
    <div className="fortune-photo-retry">
      {/* 読み上げは alert に任せ、二重に読まれないようにする */}
      <p aria-hidden="true">画像を表示できません</p>
      <button className="fortune-button" aria-label="画像の表示を再試行" onClick={still.retry}>
        {/* Figma 147:213 icon/refresh */}
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.17"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M11.6667 6.41667C11.524 5.39013 11.0478 4.43897 10.3114 3.70971C9.57495 2.98044 8.61919 2.51354 7.59131 2.38091C6.56342 2.24828 5.52045 2.45728 4.62303 2.97573C3.72562 3.49417 3.02356 4.2933 2.625 5.25M2.33333 2.91667V5.25H4.66667" />
          <path d="M2.33333 7.58333C2.47599 8.60987 2.95221 9.56103 3.68863 10.2903C4.42504 11.0196 5.38081 11.4865 6.40869 11.6191C7.43657 11.7517 8.47955 11.5427 9.37697 11.0243C10.2744 10.5058 10.9764 9.7067 11.375 8.75M11.6667 11.0833V8.75H9.33333" />
        </svg>
        再試行
      </button>
    </div>
  )

  return (
    <div className="fortune">
      <h1 className="visually-hidden">オツゲ</h1>
      {sceneFailed ? (
        // 3D表示できない端末向けの静止表示
        <div className="fortune-camera" aria-hidden="true"><div className="fortune-camera-slot" /></div>
      ) : (
        <>
          <Suspense fallback={null}><FortuneScene
            mode={fortune ? (firstView ? 'play' : 'done') : 'idle'}
            photo={still.state === 'ready' ? still.url : null}
            failed={still.state === 'failed'}
            onDevelop={() => setRevealed(true)}
            onError={() => { setSceneFailed(true); setRevealed(true) }}
          /></Suspense>
          <div className="fortune-stage" data-short={!fortune || undefined}>{photoRetry}</div>
        </>
      )}
      {stopped ? (
        <div className="fortune-message">
          <p>{me.delivery.resumeOn ? `${me.delivery.resumeOn} から配信再開` : '配信停止中'}</p>
          {!me.delivery.enabled && api && (
            <button disabled={pending} onClick={() => void run(() => api.setDelivery({ enabled: true }))}>
              翌日から再開する
            </button>
          )}
        </div>
      ) : fortune ? (
        <article className="fortune-result">
          {sceneFailed && (
            <figure className="fortune-cheki">
              <div className="fortune-photo" data-failed={still.state === 'failed' || undefined}>
                {still.state === 'ready' && <img src={still.url} alt="オツゲの分身" />}
                {photoRetry}
              </div>
            </figure>
          )}
          {still.state === 'failed' && <p className="visually-hidden" role="alert">画像を表示できませんでした</p>}
          <div className="fortune-text" data-hidden={!revealed || undefined}>
            {/* Figma 49:146: 日付は本文と同じテキストの先頭に入れる */}
            <p className="fortune-body">
              <time dateTime={fortune.targetDate}>{formatDate(fortune.targetDate)}</time> {fortune.body}
            </p>
          </div>
          {/* T024 の SaveCardButton に置き換える。画像の準備ができるまで無効 */}
          <button className="fortune-button" disabled>画像を保存</button>
        </article>
      ) : me.initialStatus === 'failed' ? (
        <div className="fortune-message">
          {/* Figma 141:187 main_failed_draft */}
          <p className="fortune-status fortune-status-failed" role="alert">お告げに失敗しました...</p>
          {api && (
            <button className="fortune-button fortune-retry" disabled={pending} onClick={() => void run(api.retryInitial)}>
              再試行
            </button>
          )}
        </div>
      ) : (
        // Figma 139:163 main_generating_draft
        <p className="fortune-message fortune-status" role="status">
          {me.initialStatus === 'processing' ? '生成中...' : 'オツゲの公開待ち'}
        </p>
      )}
      {actionError && <p className="fortune-message" role="alert">操作に失敗しました。もう一度試してください。</p>}
    </div>
  )
}
