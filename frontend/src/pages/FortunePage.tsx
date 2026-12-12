import { type ComponentProps, type ComponentType, lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useRuntime } from '../api/runtime'
import { PushPrompt } from '../push/PushControls'
import type { LatestFortune, Me } from '../api/types'
import { captureFallbackCheki, exportCard } from '../avatar/exportCard'
import { SaveCardButton } from '../components/SaveCardButton'
import { DeliveryControls } from '../delivery/DeliveryControls'
import type { FortuneScene as FortuneSceneComponent } from './FortuneScene'
import './FortunePage.css'

type SceneProps = ComponentProps<typeof FortuneSceneComponent>

// Three.js の部品を読み込めなかったときの代わり。3D が描けないときと同じ静止表示に切り替える
function SceneUnavailable({ onError }: SceneProps) {
  useEffect(() => onError(), [])
  return null
}

// Three.js はオツゲ画面でだけ読み込む
const FortuneScene = lazy<ComponentType<SceneProps>>(() => import('./FortuneScene')
  .then(m => ({ default: m.FortuneScene }))
  .catch(() => ({ default: SceneUnavailable })))

// 3D の準備（Three.js と glb の読み込み）を待つ上限。過ぎたら静止表示にして本文を出す（Issue #25）
const SCENE_TIMEOUT_MS = 10_000

// 描画データのない旧ポーズは仮の写真面と本文を表示する。
export type Still =
  | { state: 'rendering' }
  | { state: 'unavailable' }
  | { state: 'ready'; url: string; retry?: () => void }
  | { state: 'failed'; retry: () => void }

type PhotoLoadStatus = 'loading' | 'loaded' | 'failed'

// shortcut: 閲覧済みは端末ごとに最新1件だけ記録する。端末間で共有するかは D-03 で決まったら見直す
const SEEN_KEY = 'otuge:seen-fortune'

// localStorage が使えない端末（設定で無効など）では例外になる。本文を必ず読めるよう、読めなければ閲覧済み扱いにする
function seenBefore(id: string) {
  try {
    return localStorage.getItem(SEEN_KEY) === id
  } catch {
    return true
  }
}

function markSeen(id: string) {
  try {
    localStorage.setItem(SEEN_KEY, id)
  } catch {
    // 記録できなくても表示は続ける
  }
}

// 開発用モックの「画像読込失敗」で使う、読み込めない画像URL
const MOCK_BROKEN_PHOTO = '/mock/missing-photo.png'

function formatResumeDate(date: string) {
  const [, month, day] = date.split('-')
  return `${Number(month)}月${Number(day)}日`
}

// 開発用モックで写真面に貼る仮画像
const MOCK_PHOTO = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="154" height="158"><linearGradient id="g" x2="0" y2="1">'
  + '<stop stop-color="#ffe99e"/><stop offset=".5" stop-color="#8178ff"/><stop offset="1" stop-color="#ff009b"/>'
  + '</linearGradient><rect width="154" height="158" fill="url(#g)"/></svg>')

export function FortunePage({ me, latest, onRefresh, still: stillProp = { state: 'rendering' }, saveCard: saveCardProp }: {
  me: Me
  latest: LatestFortune
  onRefresh: () => void
  still?: Still
  saveCard?: () => Promise<void>
}) {
  const { api } = useRuntime()
  // __ALLOW_MOCK__ を条件ごとに書き、本番ビルドからモックの分岐を除く
  const mockScenario = __ALLOW_MOCK__ ? new URLSearchParams(location.search).get('scenario') : null
  const [mockRenderFailed, setMockRenderFailed] = useState(__ALLOW_MOCK__ && mockScenario === 'renderFailed')
  const baseStill: Still = mockRenderFailed ? { state: 'failed', retry: () => setMockRenderFailed(false) }
    : __ALLOW_MOCK__ && mockScenario === 'imageFailed' ? { state: 'ready', url: MOCK_BROKEN_PHOTO }
    : __ALLOW_MOCK__ && stillProp.state === 'rendering' && (mockScenario === 'published' || mockScenario === 'saveFailed')
      ? { state: 'ready', url: MOCK_PHOTO } : stillProp
  const photoUrl = baseStill.state === 'ready' ? baseStill.url : null
  const [photoLoad, setPhotoLoad] = useState<{ url: string | null; status: PhotoLoadStatus }>({
    url: photoUrl, status: 'loading'
  })
  // URLが変わったら、以前の画像の読み込み結果を引き継がない。
  if (photoLoad.url !== photoUrl) setPhotoLoad({ url: photoUrl, status: 'loading' })
  const photoStatus = photoLoad.url === photoUrl ? photoLoad.status : 'loading'
  // Blobのデコードに失敗した場合も、確定済みの入力で画像の準備からやり直す。
  const still: Still = baseStill.state === 'ready' && photoStatus === 'failed'
    ? { state: 'failed', retry: baseStill.retry ?? (() => setPhotoLoad({ url: photoUrl, status: 'loading' })) }
    : baseStill
  const bodyRef = useRef<HTMLParagraphElement>(null)
  const fallbackPhoto = useRef<HTMLImageElement>(null)
  const captureScene = useRef<(() => HTMLCanvasElement) | null>(null)
  const [pending, setPending] = useState(false)
  const [actionError, setActionError] = useState(false)
  const stopped = latest.status === 'stopped' || !me.delivery.enabled || Boolean(me.delivery.resumeOn)
    || me.initialStatus === 'paused'
  const fortune = !stopped && latest.status === 'published' ? latest.fortune : null
  // 新着の初回だけ演出する。再閲覧と「視差効果を減らす」設定、閲覧済みを確かめられない端末では完成した状態から表示する
  const [firstView] = useState(() => fortune !== null && !seenBefore(fortune.id)
    && !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [revealed, setRevealed] = useState(!firstView)
  const [developed, setDeveloped] = useState(false)
  const [sceneFailed, setSceneFailed] = useState(false)
  const [sceneReady, setSceneReady] = useState(false)

  useEffect(() => {
    if (fortune) markSeen(fortune.id)
  }, [fortune?.id])

  // 3D を描けないとき・準備が間に合わないときは静止表示にする。FortuneScene を外すので、後から届いた glb は捨てられる
  function fallBackToStill() {
    setSceneFailed(true)
    setRevealed(true)
    setDeveloped(true)
    setPhotoLoad(current => current.status === 'loaded' ? { ...current, status: 'loading' } : current)
  }

  // 準備が終われば、演出は途中で切らずに最後まで再生する
  useEffect(() => {
    if (sceneFailed || sceneReady) return
    const timer = setTimeout(fallBackToStill, SCENE_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [sceneFailed, sceneReady])

  function updatePhotoStatus(url: string, status: 'loaded' | 'failed') {
    setPhotoLoad(current => current.url === url ? { url, status } : current)
  }

  async function saveDisplayedCard() {
    const body = bodyRef.current
    const image = fallbackPhoto.current
    const capture = image ? () => captureFallbackCheki(image) : captureScene.current
    if (!fortune || !body || !capture) throw new Error('The displayed card is unavailable')
    await exportCard(body, fortune.targetDate, () => {
      if (bodyRef.current !== body || fallbackPhoto.current !== image ||
          (!image && captureScene.current !== capture)) throw new Error('The displayed card changed')
      return capture()
    })
  }

  const saveCard = __ALLOW_MOCK__ && mockScenario === 'saveFailed'
    ? () => new Promise<void>((_, reject) => setTimeout(() => reject(new Error('mock save failed')), 800))
    : saveCardProp ?? saveDisplayedCard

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

  // 公開済み以外の状態の文言。チェキの代わりにステージの下へ出す
  const message = stopped ? (
    // Figma 89:649 main_stop_draft。再開を押したあと（配信は有効で再開日待ち）も同じ形で日付を示す
    <div className="fortune-message">
      <p className="fortune-status fortune-status-stopped">{me.delivery.enabled ? '配信再開待ち' : '配信停止中'}</p>
      <p className="fortune-note">
        {me.delivery.enabled
          ? `${me.delivery.resumeOn ? formatResumeDate(me.delivery.resumeOn) : '翌日'}からお告げの配信が再開されます`
          : '「配信を再開」を押すと、翌日から配信が再開されます'}
      </p>
      {!me.delivery.enabled && (
        <DeliveryControls delivery={me.delivery} onChanged={onRefresh} className="fortune-button fortune-retry" />
      )}
    </div>
  ) : fortune ? null : me.initialStatus === 'failed' ? (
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
  )

  return (
    <div className="fortune">
      <h1 className="visually-hidden">オツゲ</h1>
      {fortune && revealed && developed && <PushPrompt />}
      {!sceneFailed && (
        <Suspense fallback={null}><FortuneScene
          mode={fortune ? (firstView ? 'play' : 'done') : 'idle'}
          photo={still.state === 'ready' ? still.url : null}
          failed={still.state === 'failed'}
          capture={captureScene}
          onDevelop={() => setRevealed(true)}
          onDeveloped={() => setDeveloped(true)}
          onReady={() => setSceneReady(true)}
          onError={fallBackToStill}
          onPhotoLoad={url => updatePhotoStatus(url, 'loaded')}
          onPhotoError={url => updatePhotoStatus(url, 'failed')}
        /></Suspense>
      )}
      {/* 差し込む光。グレーは影、明るい帯は光として、3D表示の上に重ねる */}
      {fortune && !sceneFailed && <div className="fortune-light" aria-hidden="true" />}
      {/* 生成中・公開待ち・生成失敗では、この領域の高さを公開済みのチェキと本文の分にそろえ、保存ボタンを同じ位置に置く */}
      <div className="fortune-top" data-align-save={(!stopped && !fortune && !sceneFailed) || undefined}>
        {sceneFailed ? (
          // 3D表示できない端末向けの静止表示
          <div className="fortune-camera" aria-hidden="true"><div className="fortune-camera-slot" /></div>
        ) : (
          <div className="fortune-stage" data-short={!fortune || undefined}>{photoRetry}</div>
        )}
        {message}
      </div>
      {fortune && (
        <article className="fortune-result">
          {sceneFailed && (
            <figure className="fortune-cheki">
              <div className="fortune-photo" data-failed={still.state === 'failed' || undefined}>
                {still.state === 'ready' && (
                  <img ref={fallbackPhoto} src={still.url} alt="オツゲの分身"
                    onLoad={() => updatePhotoStatus(still.url, 'loaded')}
                    onError={() => updatePhotoStatus(still.url, 'failed')} />
                )}
                {photoRetry}
              </div>
            </figure>
          )}
          {still.state === 'failed' && <p className="visually-hidden" role="alert">画像を表示できませんでした</p>}
          <div className="fortune-text" data-hidden={!revealed || undefined}>
            <p ref={bodyRef} className="fortune-body">{fortune.body}</p>
          </div>
        </article>
      )}
      {/* US-12: 停止中・再開待ち以外は表示し、画像の読み込みと現像が終わるまで無効にする */}
      {!stopped && still.state !== 'unavailable' && (
        <SaveCardButton className="fortune-button fortune-save"
          onSave={fortune && photoStatus === 'loaded' && developed ? saveCard : undefined} />
      )}
      {actionError && <p className="fortune-message" role="alert">操作に失敗しました。もう一度試してください。</p>}
    </div>
  )
}
