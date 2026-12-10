import { useState } from 'react'
import { useRuntime } from '../api/runtime'
import type { Delivery } from '../api/types'

// T021 配信状態に応じた「配信を停止／再開」。停止中のオツゲ画面とメニューで使う。再開は翌日からで、生成は呼ばない
export function DeliveryControls({ delivery, onChanged, className }: {
  delivery: Delivery
  onChanged: (delivery: Delivery) => void
  className?: string
}) {
  const { api } = useRuntime()
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!api) return null
  const client = api

  async function toggle() {
    setPending(true)
    setFailed(false)
    try {
      onChanged(await client.setDelivery({ enabled: !delivery.enabled }))
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }

  return (
    <>
      <button type="button" className={className} disabled={pending} onClick={() => void toggle()}>
        {delivery.enabled ? '配信を停止' : '配信を再開'}
      </button>
      {failed && <p className="action-error" role="alert">操作に失敗しました。もう一度試してください。</p>}
    </>
  )
}
