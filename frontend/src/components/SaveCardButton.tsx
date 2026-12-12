import { useState } from 'react'

// T024「画像を保存」。onSave（#29 の保存処理）を渡せないあいだは無効。失敗しても表示は保ち、保存だけやり直せる
export function SaveCardButton({ onSave, className }: { onSave?: () => Promise<void>; className?: string }) {
  const [state, setState] = useState<'idle' | 'saving' | 'failed'>('idle')

  async function save() {
    if (!onSave) return
    setState('saving')
    try {
      await onSave()
      setState('idle')
    } catch {
      setState('failed')
    }
  }

  return (
    <>
      <button type="button" className={className} disabled={!onSave || state === 'saving'} onClick={() => void save()}>
        {state === 'saving' ? '保存中...' : '画像を保存'}
      </button>
      {state === 'failed' && <p className="save-card-error" role="alert">保存できませんでした。もう一度試してください。</p>}
    </>
  )
}
