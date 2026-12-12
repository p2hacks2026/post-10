import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { ApiError } from '../api/types'
import type { AvatarUpload, Me, OtugeApi } from '../api/types'
import decorativeMark from '../assets/figma/avatar-decorative-mark.svg'
import { ForwardButton, ForwardLink } from '../components/ForwardAction'
import { SubHeader } from '../components/SubHeader'
import { AvatarCredits } from './AvatarCredits'
import { avatarMediaType, maxAvatarBytes } from './convertPly'
import type { ConversionMessage, ConversionRequest } from './convertPly'
import './registration.css'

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
  restarted: boolean
}

const uploadLimits = {
  avatar_upload_limit: {
    minutes: 30,
    message: '未完了のアップロードがあるため、30分ほど待ってからもう一度お試しください。'
  },
  avatar_attempt_limit: {
    minutes: 60,
    message: '短時間に登録を繰り返したため、1時間ほど待ってからもう一度お試しください。'
  }
}

function waitForValidation(signal: AbortSignal) {
  return new Promise<void>(resolve => {
    function done() {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = window.setTimeout(done, 3000)
    signal.addEventListener('abort', done, { once: true })
  })
}

// Only a finish conflict with this specific code permits automatic retries.
async function finishRegistration(api: OtugeApi, uploadId: string, controller: AbortController,
  onChecking: () => void) {
  const { signal } = controller
  let deadline: number | undefined
  let timeout: number | undefined
  try {
    while (!signal.aborted && (deadline === undefined || Date.now() < deadline)) {
      try {
        return await api.finishAvatarUpload(uploadId, signal)
      } catch (error) {
        if (signal.aborted) break
        if (!(error instanceof ApiError) || error.status !== 409 ||
          error.payload.code !== 'avatar_validation_in_progress') throw error
        if (deadline === undefined) {
          onChecking()
          deadline = Date.now() + 60_000
          timeout = window.setTimeout(() => controller.abort(), 60_000)
        }
        await waitForValidation(signal)
      }
    }
    return null
  } finally {
    window.clearTimeout(timeout)
  }
}

export function AvatarRegistration({ avatar, api, isMock, embedded = false }: {
  avatar: Me['avatar']
  api: OtugeApi
  isMock: boolean
  embedded?: boolean
}) {
  const { state } = useLocation()
  const fromSettings = state?.fromSettings === true
  const backTo = !isMock && !avatar ? '/' : fromSettings ? '/settings' : '/fortune'
  const inputId = useId()
  const modeId = useId()
  const [file, setFile] = useState<File | null>(null)
  const [fitArms, setFitArms] = useState(true)
  const [useGPU, setUseGPU] = useState(true)
  const [request, setRequest] = useState<(ConversionRequest & { run: number }) | null>(null)
  const [gvrm, setGvrm] = useState<Blob | null>(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [converting, setConverting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [waitMinutes, setWaitMinutes] = useState(0)
  const [recovery, setRecovery] = useState<'retry' | 'restart' | 'forbidden' | 'stop' | 'confirm'>('retry')
  const [activeAvatar, setActiveAvatar] = useState(avatar)
  const [saved, setSaved] = useState(false)
  const iframe = useRef<HTMLIFrameElement>(null)
  const run = useRef(0)
  const attempt = useRef<RegistrationAttempt | null>(null)
  const submitting = useRef<AbortController | null>(null)
  const busy = converting || saving
  const disabled = busy || waitMinutes > 0
  const mode = useGPU ? 'GPU' : 'CPU'
  const currentPreview = gvrm && request?.fitArms === fitArms && request.useGPU === useGPU
  const registerLabel = embedded
    ? `分身の${activeAvatar ? '差し替え' : '登録'}を確定`
    : `この分身${activeAvatar ? 'に差し替える' : 'を登録する'}`

  useLayoutEffect(() => () => {
    submitting.current?.abort()
    submitting.current = null
  }, [])

  useLayoutEffect(() => {
    if (!waitMinutes) return
    const timer = window.setTimeout(() => {
      setWaitMinutes(0)
      setError('')
      setStatus('登録を再試行できます。')
    }, waitMinutes * 60_000)
    return () => window.clearTimeout(timer)
  }, [waitMinutes])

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
    setRecovery('retry')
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
    if (!file || disabled) return
    setRecovery('retry')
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

  async function register(restart = false) {
    if (!gvrm || !currentPreview || submitting.current || disabled || recovery === 'stop') return
    const controller = new AbortController()
    submitting.current = controller
    setSaving(true)
    setError('')
    setRecovery('retry')
    let stage: 'start' | 'storage' | 'finish' = 'start'
    try {
      if (restart) attempt.current = null
      const pending = attempt.current ??= { requestKey: crypto.randomUUID(), restarted: restart }
      if (!pending.upload) {
        setStatus('アップロードを予約しています…')
        pending.upload = await api.startAvatarUpload({
          byteSize: gvrm.size, mediaType: avatarMediaType, requestKey: pending.requestKey
        })
      }
      if (submitting.current !== controller) return
      if (!pending.stored) {
        stage = 'storage'
        setStatus('GVRMをアップロードしています…')
        await api.uploadAvatar(pending.upload, gvrm)
        pending.stored = true
      }
      if (submitting.current !== controller) return
      stage = 'finish'
      setStatus('登録を確定しています…')
      const result = await finishRegistration(api, pending.upload.uploadId, controller,
        () => setStatus('登録を確認しています…'))
      if (submitting.current !== controller) return
      if (!result) {
        setStatus('')
        setRecovery('confirm')
        setError('登録の確認に時間がかかっています。しばらく待ってから、もう一度確認してください。')
        return
      }
      setActiveAvatar({ id: result.avatarId })
      setSaved(true)
      setFile(null)
      setGvrm(null)
      setRequest(null)
      attempt.current = null
      setStatus(activeAvatar ? '分身を差し替えました。' : '分身を登録しました。')
    } catch (failure) {
      if (submitting.current !== controller) return
      setStatus('')
      if (failure instanceof ApiError) {
        if (failure.status === 401) {
          chooseFile(null)
          setError('ログイン状態が変わりました。画面を開き直して、ファイルを選び直してください。')
          return
        }
        const { code, fieldErrors } = failure.payload
        if (stage === 'start' && failure.status === 429 &&
          (code === 'avatar_upload_limit' || code === 'avatar_attempt_limit')) {
          setWaitMinutes(uploadLimits[code].minutes)
          setError(uploadLimits[code].message)
          return
        }
        if (stage === 'finish' && failure.status === 404) {
          const restarted = attempt.current?.restarted
          attempt.current = null
          setRecovery(restarted ? 'stop' : 'restart')
          setError(restarted
            ? '予約を再度確認できませんでした。時間をおいてから、ファイルを選び直してください。'
            : 'アップロードの予約が無効になりました。変換した分身のまま予約からやり直せます。')
          return
        }
        if (stage === 'storage' && failure.status === 403) {
          // A denied write alone cannot distinguish a released reservation from a permissions issue.
          setRecovery('forbidden')
          setError('アップロードが許可されませんでした。ログイン状態や権限を確認してください。' +
            (attempt.current?.restarted
              ? '解決しない場合は時間をおいて画面を開き直してください。'
              : '予約が無効になった場合は、変換した分身のまま予約からやり直せます。'))
          return
        }
        if (stage === 'finish' && failure.status === 409 && code === 'avatar_object_missing' && attempt.current) {
          attempt.current.stored = false
          setError('アップロードしたGVRMを確認できませんでした。「登録を再試行」を押して送信し直してください。')
          return
        }
        if (fieldErrors?.file === 'invalid_gvrm' || fieldErrors?.byteSize === 'size_mismatch') {
          chooseFile(file)
          setError(fieldErrors.file === 'invalid_gvrm'
            ? 'GVRMの形式を確認できませんでした。選択中のPLYを変換し直してください。'
            : '送信したGVRMのサイズが一致しませんでした。選択中のPLYを変換し直してください。')
          return
        }
      }
      setError('登録を確認できませんでした。通信状態を確認し、「登録を再試行」を押してください。')
    } finally {
      if (submitting.current === controller) {
        submitting.current = null
        setSaving(false)
      }
    }
  }

  const conversionOptions = (
    <div className="avatar-setup__options">
      <label htmlFor={modeId}>変換方式</label>
      <select id={modeId} value={mode} disabled={disabled}
        onChange={event => setUseGPU(event.currentTarget.value === 'GPU')}>
        <option value="GPU">GPU</option>
        <option value="CPU">CPU</option>
      </select>
      <label className="avatar-setup__correction">
        <input type="checkbox" checked={fitArms} disabled={disabled}
          onChange={event => setFitArms(event.currentTarget.checked)} />
        腕の位置を自動補正する（おすすめ）
      </label>
    </div>
  )

  const controls = (
    <>
      {(embedded || !saved) && (
        <>
          <p className="avatar-setup__text">
            外部アプリの<a href="https://scaniverse.com/" target="_blank" rel="noopener noreferrer">Scaniverse</a>で撮影した自分の3DデータをPLY形式で書き出し、
            {embedded
              ? 'ここで読み込んでGVRMに変換・登録します。'
              : 'ここで端末内変換します。登録時に送信するのは変換済みのGVRMだけです。'}
          </p>
          {!embedded && <details className="avatar-setup__text">
            <summary>撮影とPLY書き出しの手順</summary>
            <ol>
              <li>腕を体から少し離したAポーズで立ち、頭から足先まで入るように一周してスプラットで撮影します。</li>
              <li>必要に応じて背景をトリミングし、共有メニューの「Export Model」からPLY形式で端末に保存します。</li>
            </ol>
          </details>}

          <input id={inputId} className="avatar-setup__input" type="file" accept=".ply" disabled={disabled} onChange={event => {
            chooseFile(event.currentTarget.files?.[0] ?? null)
            event.currentTarget.value = ''
          }} />
          <label htmlFor={inputId} className="avatar-setup__pick">ファイルを選択</label>

          {!embedded && conversionOptions}

          <div className="avatar-setup__preview" aria-label="プレビュー" role="region">
            <span className="avatar-setup__preview-label">Preview</span>
            {!embedded && <img className="avatar-setup__mark" src={decorativeMark} width={8.082} height={6.103} alt="" />}
            {request ? (
              <iframe key={request.run} ref={iframe} className="avatar-setup__frame"
                title="分身の3Dプレビュー" src={`${import.meta.env.BASE_URL}avatar-engine/index.html`}
                aria-hidden={!gvrm} tabIndex={gvrm ? 0 : -1} />
            ) : (
              <p className="avatar-setup__status" role={embedded ? 'status' : undefined}>
                {file ? `選択中：${file.name}` : activeAvatar ? '分身は登録済みです。差し替える場合はファイルを選択してください。' : ''}
              </p>
            )}
          </div>
          {embedded && file && conversionOptions}
        </>
      )}
      {status && <p className="avatar-setup__text" role="status">{status}</p>}
      {error && (
        <div className="avatar-setup__text avatar-setup__error" role="alert">
          <p>{error}</p>
          {!gvrm && <p>別のPLYで再試行できます。スマホで変換や表示ができない場合は、同じアカウントで対応するPCブラウザから登録してください。</p>}
          {activeAvatar && !saved && <p>差し替えは新しい分身の登録が確定してから反映されます。</p>}
        </div>
      )}
      {gvrm && (
        <>
          <p className="avatar-setup__text">ドラッグで回転し、ピンチやスクロールで拡大できます。腕の見え方が気になる場合は、自動補正を切り替えて変換し直してください。</p>
          {!currentPreview && <p className="avatar-setup__text">変更した設定で変換すると登録できます。</p>}
          <button type="button" className="avatar-setup__secondary" disabled={disabled} onClick={startConversion}>
            再度変換しなおす
          </button>
        </>
      )}

      {saved && !embedded && (
        <ForwardLink to={fromSettings ? '/settings' : '/fortune'}>
          {fromSettings ? '登録情報へ戻る' : 'オツゲへ進む'}
        </ForwardLink>
      )}
      {!saved && gvrm && recovery === 'forbidden' && !attempt.current?.restarted && (
        <button type="button" className="avatar-setup__secondary" disabled={disabled || !currentPreview}
          onClick={() => void register(true)}>予約からやり直す</button>
      )}
      {!saved && gvrm && recovery !== 'stop' && (
        <ForwardButton type="button" disabled={disabled || !currentPreview} onClick={() => void register(recovery === 'restart')}>
          {waitMinutes ? '登録までお待ちください' : recovery === 'restart' ? '予約からやり直す'
            : recovery === 'confirm' ? '登録を再確認' : attempt.current && !saving ? '登録を再試行' : registerLabel}
        </ForwardButton>
      )}
      {!saved && !gvrm && (!embedded || file) && (
        <ForwardButton type="button" disabled={!file || busy} onClick={startConversion}>
          {error && file ? `${mode}で再試行` : `${mode}で変換する`}
        </ForwardButton>
      )}
      {converting && (
        <button type="button" className="avatar-setup__secondary" onClick={cancelConversion}>変換をキャンセル</button>
      )}
      {!embedded && !saved && !busy && !fromSettings && (avatar || isMock) && (
        <ForwardLink to="/fortune">
          {avatar ? '登録済みの分身で進む' : '分身登録をスキップ（モック）'}
        </ForwardLink>
      )}
    </>
  )

  if (embedded) return controls

  return (
    <div className="avatar-setup">
      <SubHeader title={avatar ? 'アバターの差し替え' : 'アバター登録'} backTo={saved && !fromSettings ? '/fortune' : backTo} />
      <div className="avatar-setup__body">
        <h2>{avatar ? '分身を差し替える' : '分身を登録'}</h2>
        {controls}
        <section className="avatar-setup__credit" aria-labelledby="avatar-credit">
          <h3 id="avatar-credit">Credit</h3>
          <AvatarCredits />
        </section>
      </div>
    </div>
  )
}
