import { useLayoutEffect, useRef, useState } from 'react'
import { ApiError } from '../api/types'
import type { AvatarUpload, Me, OtugeApi } from '../api/types'
import { AppLink } from '../components/AppLink'
import { AvatarCredits } from './AvatarCredits'
import { avatarMediaType, maxAvatarBytes } from './convertPly'
import type { ConversionMessage, ConversionRequest } from './convertPly'

const stages: Record<string, string> = {
  prepare: 'PLYを読み込み、姿勢を推定しています…',
  bones: '点を骨に割り当てています…',
  vertices: '点をモデルの表面に割り当てています…',
  package: 'GVRMを作成しています…',
  preview: 'プレビューを準備しています…'
}

const conversionErrors = {
  conversion: '変換できませんでした。頭から足先まで入ったスプラットのPLYを選んでください。',
  preview: 'プレビューを表示できませんでした。',
  size: '変換後のGVRMが登録可能なサイズ（50 MiB以内）に収まりません。Scaniverseで背景をトリミングし、書き出し直してください。',
  webgl: 'このブラウザで3D処理を開始または継続できませんでした。'
}

interface RegistrationAttempt {
  requestKey: string
  upload?: AvatarUpload
  stored?: boolean
}

export function AvatarRegistration({ avatar, api }: { avatar: Me['avatar']; api: OtugeApi }) {
  const [file, setFile] = useState<File | null>(null)
  const [fitArms, setFitArms] = useState(true)
  const [useGPU, setUseGPU] = useState(true)
  const [request, setRequest] = useState<(ConversionRequest & { run: number }) | null>(null)
  const [gvrm, setGvrm] = useState<Blob | null>(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [converting, setConverting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [activeAvatar, setActiveAvatar] = useState(avatar)
  const [saved, setSaved] = useState(false)
  const iframe = useRef<HTMLIFrameElement>(null)
  const run = useRef(0)
  const attempt = useRef<RegistrationAttempt | null>(null)
  const submitting = useRef(false)
  const mounted = useRef(false)
  const busy = converting || saving
  const mode = useGPU ? 'GPU' : 'CPU'
  const currentPreview = gvrm && request?.fitArms === fitArms && request.useGPU === useGPU

  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useLayoutEffect(() => {
    if (!request) return
    function fail(message: string) {
      setGvrm(null)
      setError(message)
      setStatus('')
      setConverting(false)
      setRequest(null)
    }

    let ongoing = true
    let timeout = window.setTimeout(() => {
      fail('変換処理を起動できませんでした。同じPLYで再試行できます。')
    }, 45_000)

    function waitForProgress() {
      if (!ongoing) return
      window.clearTimeout(timeout)
      timeout = window.setTimeout(() => {
        fail('変換の進行を確認できなかったため中止しました。同じPLYで再試行できます。')
      }, 5 * 60_000)
    }

    function onMessage(event: MessageEvent<ConversionMessage>) {
      if (event.origin !== location.origin || event.source !== iframe.current?.contentWindow) return
      const message = event.data
      if (!message) return
      if (message.type === 'ready') {
        iframe.current?.contentWindow?.postMessage(request, location.origin)
        return
      }
      if (message.type === 'stage') {
        if (!ongoing) return
        waitForProgress()
        if (Object.hasOwn(stages, message.stage)) setStatus(stages[message.stage])
      } else if (message.type === 'progress') {
        waitForProgress()
      } else if (message.type === 'converted' && message.gvrm instanceof Blob) {
        ongoing = false
        window.clearTimeout(timeout)
        if (!message.gvrm.size || message.gvrm.size > maxAvatarBytes) {
          fail(conversionErrors.size)
          return
        }
        setGvrm(message.gvrm)
        setStatus('プレビューで全身を確認してください。')
        setConverting(false)
      } else if (message.type === 'failed') {
        const id = message.errorId ? `（エラー ${message.errorId}）` : ''
        const retry = request?.useGPU && message.reason === 'conversion'
          ? '同じPLYをCPUに切り替えて再試行できます。'
          : ''
        fail(conversionErrors[message.reason] + id + retry)
      }
    }

    window.addEventListener('message', onMessage)
    return () => {
      window.clearTimeout(timeout)
      window.removeEventListener('message', onMessage)
    }
  }, [request])

  function chooseFile(selected: File | null) {
    setGvrm(null)
    attempt.current = null
    setRequest(null)
    setSaved(false)
    setStatus('')
    setError('')
    if (selected && (!/\.ply$/i.test(selected.name) || !selected.size)) {
      setFile(null)
      setError('Scaniverseから書き出した、空でない .ply ファイルを選んでください。')
      return
    }
    setFile(selected)
  }

  function startConversion() {
    if (!file || busy) return
    setGvrm(null)
    attempt.current = null
    setError('')
    setStatus(`${mode}変換を準備しています。この画面を開いたままお待ちください。`)
    setConverting(true)
    setRequest({ type: 'convert', file, fitArms, useGPU, run: ++run.current })
  }

  function cancelConversion() {
    setRequest(null)
    setConverting(false)
    setStatus('変換をキャンセルしました。同じPLYで再試行できます。')
  }

  async function register() {
    if (!gvrm || !currentPreview || submitting.current || busy) return
    submitting.current = true
    setSaving(true)
    setError('')
    try {
      const pending = attempt.current ??= { requestKey: crypto.randomUUID() }
      if (!pending.upload) {
        setStatus('アップロードを予約しています…')
        pending.upload = await api.startAvatarUpload({
          byteSize: gvrm.size, mediaType: avatarMediaType, requestKey: pending.requestKey
        })
      }
      if (!mounted.current) return
      if (!pending.stored) {
        setStatus('GVRMをアップロードしています…')
        await api.uploadAvatar(pending.upload, gvrm)
        pending.stored = true
      }
      if (!mounted.current) return
      setStatus('登録を確定しています…')
      const { avatarId } = await api.finishAvatarUpload(pending.upload.uploadId)
      if (!mounted.current) return
      setActiveAvatar({ id: avatarId })
      setSaved(true)
      setFile(null)
      setGvrm(null)
      setRequest(null)
      attempt.current = null
      setStatus(activeAvatar ? '分身を差し替えました。' : '分身を登録しました。')
    } catch (failure) {
      if (!mounted.current) return
      if (failure instanceof ApiError && failure.status === 401) {
        chooseFile(null)
        setError('ログイン状態が変わりました。画面を開き直して、ファイルを選び直してください。')
        return
      }
      setStatus('')
      setError('登録を確認できませんでした。通信状態を確認し、「登録を再試行」を押してください。')
    } finally {
      submitting.current = false
      if (mounted.current) setSaving(false)
    }
  }

  return (
    <>
      <h1>{avatar ? '分身の差し替え' : '分身登録'}</h1>
      <p>分身の登録状態 {activeAvatar ? '登録済み' : '未登録'}</p>
      <h2>Scaniverseで撮影する</h2>
      <ol>
        <li>スプラットで撮影します。腕を体から少し離したAポーズで立ち、頭から足先まで入るように一周します。</li>
        <li>必要に応じて背景をトリミングし、共有メニューの「Export Model」からPLY形式で端末に保存します。</li>
        <li>保存したPLYを選んで変換します。登録時に送信するのは変換済みのGVRMだけです。</li>
      </ol>
      <AvatarCredits />
      {saved ? (
        <AppLink to={avatar ? '/settings' : '/fortune'}>{avatar ? '登録情報へ戻る' : 'オツゲへ進む'}</AppLink>
      ) : (
        <>
          <label htmlFor="avatar-ply">PLYファイルを選択</label>{' '}
          <input id="avatar-ply" type="file" disabled={busy} onChange={event => {
            chooseFile(event.currentTarget.files?.[0] ?? null)
            event.currentTarget.value = ''
          }} />
          {file && <p style={{ overflowWrap: 'anywhere' }}>選択中 {file.name}</p>}
          <p>
            <label htmlFor="avatar-conversion-mode">変換方式</label>{' '}
            <select id="avatar-conversion-mode" value={mode} disabled={busy}
              onChange={event => setUseGPU(event.currentTarget.value === 'GPU')}>
              <option value="GPU">GPU</option>
              <option value="CPU">CPU</option>
            </select>
          </p>
          <p>
            <label>
              <input type="checkbox" checked={fitArms} disabled={busy}
                onChange={event => setFitArms(event.currentTarget.checked)} />
              腕の位置を自動補正する（おすすめ）
            </label>
          </p>
          <button type="button" disabled={!file || busy} onClick={startConversion}>
            {gvrm ? `${mode}で変換し直す` : error && file ? `${mode}で再試行` : `${mode}で変換する`}
          </button>
          {converting && <button type="button" onClick={cancelConversion}>変換をキャンセル</button>}
        </>
      )}
      {status && <p role="status">{status}</p>}
      {error && (
        <div role="alert">
          <p>{error}</p>
          {!gvrm && <p>別のPLYで再試行できます。スマホで変換や表示ができない場合は、同じアカウントで対応するPCブラウザから登録してください。</p>}
          {avatar && !saved && <p>差し替えは新しい分身の登録が確定してから反映されます。</p>}
        </div>
      )}
      {request && (
        <iframe key={request.run} ref={iframe} title="分身の3Dプレビュー" src={`${import.meta.env.BASE_URL}avatar-engine/index.html`}
          style={{ width: '100%', height: 'clamp(16rem, 48dvh, 26rem)', border: 0 }}
          aria-hidden={!gvrm} tabIndex={gvrm ? 0 : -1} />
      )}
      {gvrm && (
        <>
          <p>ドラッグで回転し、ピンチやスクロールで拡大できます。腕の見え方が気になる場合は、自動補正を切り替えて変換し直してください。</p>
          {!currentPreview && <p>変更した設定で変換すると登録できます。</p>}
          <button type="button" disabled={busy || !currentPreview} onClick={() => void register()}>
            {attempt.current && error ? '登録を再試行' : activeAvatar ? 'この分身に差し替える' : 'この分身を登録する'}
          </button>
        </>
      )}
    </>
  )
}
