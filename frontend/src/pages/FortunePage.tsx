import { useState } from 'react'
import { useRuntime } from '../api/runtime'
import type { LatestFortune, Me } from '../api/types'

export function FortunePage({ me, latest, onRefresh }: {
  me: Me
  latest: LatestFortune
  onRefresh: () => void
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
    <>
      <h1>オツゲ</h1>
      {stopped ? (
        <>
          <p>{me.delivery.resumeOn ? `${me.delivery.resumeOn} から配信再開` : '配信停止中'}</p>
          {!me.delivery.enabled && api && (
            <button disabled={pending} onClick={() => void run(() => api.setDelivery({ enabled: true }))}>
              翌日から再開する
            </button>
          )}
        </>
      ) : latest.status === 'published' ? (
        <article>
          <p>対象日 <time dateTime={latest.fortune.targetDate}>{latest.fortune.targetDate}</time></p>
          <div className="card-placeholder">チェキ画像の表示領域</div>
          <p>{latest.fortune.body}</p>
          <button disabled>PNGを保存</button>
        </article>
      ) : me.initialStatus === 'failed' ? (
        <>
          <p role="alert">オツゲを生成できませんでした。</p>
          {api && <button disabled={pending} onClick={() => void run(api.retryInitial)}>生成を再試行</button>}
        </>
      ) : (
        <p role="status">{me.initialStatus === 'processing' ? 'オツゲを生成中…' : 'オツゲの公開待ち'}</p>
      )}
      {actionError && <p role="alert">操作に失敗しました。もう一度試してください。</p>}
    </>
  )
}
