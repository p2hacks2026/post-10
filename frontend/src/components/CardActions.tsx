import { useEffect, useState } from 'react'

const unsupported = 'この環境では画像を共有できません。「画像を保存」から保存して、SNSに添付してください。'
type Action = 'save' | 'copy' | 'share'

function supportsCardSharing() {
  if (!navigator.share || !navigator.canShare) return false
  try {
    // PNGと本文の組み合わせを事前判定し、共有時には実際のファイルでも確認する。
    const sample = new File(['sample'], 'otuge.png', { type: 'image/png' })
    return navigator.canShare({ files: [sample], text: 'オツゲ' })
  } catch {
    return false
  }
}

export function CardActions({ ready, body, onSave, getFile }: {
  ready: boolean
  body: string
  onSave: () => Promise<void>
  getFile: () => Promise<File>
}) {
  const [canShare] = useState(supportsCardSharing)
  const canCopy = typeof navigator.clipboard?.write === 'function'
    && typeof ClipboardItem !== 'undefined' && (ClipboardItem.supports?.('image/png') ?? true)
  const [pending, setPending] = useState<Action | null>(null)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const disabled = !ready || pending !== null

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  async function run(action: Action) {
    if (disabled) return
    setPending(action)
    setCopied(false)
    setError('')
    try {
      if (action === 'save') {
        await onSave()
        return
      }
      if (action === 'copy') {
        // クリック中に書き込みを開始し、PNGの準備はClipboardItemに渡したPromiseで待つ。
        const item = new ClipboardItem({ 'image/png': getFile() })
        await navigator.clipboard.write([item])
        setCopied(true)
        return
      }
      const data = { files: [await getFile()], text: body }
      if (!navigator.canShare(data)) {
        setError(unsupported)
        return
      }
      await navigator.share(data)
    } catch (cause) {
      if (action === 'save') {
        setError('保存できませんでした。もう一度試してください。')
      } else if (action === 'copy') {
        setError('コピーできませんでした。画像を保存して添付してください。')
      } else if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
        setError('共有できませんでした。もう一度試すか、画像を保存してSNSに添付してください。')
      }
    } finally {
      setPending(null)
    }
  }

  return (
    <>
      <div className="fortune-actions">
        <button type="button" className="fortune-button" disabled={disabled} onClick={() => void run('save')}>
          {pending === 'save' ? '保存中...' : '画像を保存'}
        </button>
        <button type="button" className="fortune-button" disabled={disabled || !canCopy}
          title={canCopy ? undefined : 'この環境では画像をコピーできません'} onClick={() => void run('copy')}>
          <span aria-live="polite">{pending === 'copy' ? 'コピー中...' : copied ? 'コピーしました' : '画像をコピー'}</span>
        </button>
        <button type="button" className="fortune-button" disabled={disabled || !canShare}
          title={canShare ? undefined : unsupported} onClick={() => void run('share')}>
          {pending === 'share' ? '共有中...' : '共有する'}
        </button>
      </div>
      {ready && error && <p className="save-card-error" role="alert">{error}</p>}
    </>
  )
}
