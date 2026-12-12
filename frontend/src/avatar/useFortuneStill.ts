import { useEffect, useState } from 'react'
import type { Fortune, OtugeApi } from '../api/types'
import type { Still } from '../pages/FortunePage'

const STILL_TIMEOUT_MS = 60_000

export function useFortuneStill(api: OtugeApi, fortune: Fortune | null): Still {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ api: OtugeApi; fortune: Fortune; attempt: number; still: Still }>()
  const image = fortune?.render.image
  const pose = fortune?.render.pose
  const supportedPose = pose?.staticPose?.format === 'otuge-static-pose-v1'
    && pose.staticPose.coordinateSystem === 'vrm1-normalized-humanoid'
    && Boolean(pose.camera && pose.backgroundId)

  useEffect(() => {
    if (!fortune || (!image && !supportedPose)) return
    const controller = new AbortController()
    const { signal } = controller
    let url: string | undefined
    const retry = () => setAttempt(current => current + 1)
    const fail = () => setResult({
      api, fortune, attempt,
      still: { state: 'failed', retry }
    })
    const timeout = setTimeout(() => {
      controller.abort()
      fail()
    }, STILL_TIMEOUT_MS)

    async function prepare(current: Fortune) {
      try {
        const blob = image
          ? await api.download(image, signal)
          : await drawFortune(current, api, signal)
        signal.throwIfAborted()
        url = URL.createObjectURL(blob)
        setResult({ api, fortune: current, attempt, still: { state: 'ready', url, retry } })
      } catch {
        if (!signal.aborted) fail()
      } finally {
        clearTimeout(timeout)
      }
    }
    void prepare(fortune)

    return () => {
      clearTimeout(timeout)
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [api, fortune, attempt, image, supportedPose])

  if (!image && !supportedPose) return { state: 'unavailable' }
  if (result?.api === api && result.fortune === fortune && result.attempt === attempt) return result.still
  return { state: 'rendering' }
}

async function drawFortune(fortune: Fortune, api: OtugeApi, signal: AbortSignal) {
  const { avatar, pose } = fortune.render
  const { staticPose, camera, backgroundId } = pose
  if (!staticPose || !camera || !backgroundId) throw new Error('Missing pose data')
  const gvrm = await api.download(avatar, signal)
  signal.throwIfAborted()
  const { renderStill } = await import('./renderStill')
  const { composeStill } = await import('./composeStill')
  const transparent = await renderStill(gvrm, staticPose, camera, signal)
  signal.throwIfAborted()
  return composeStill(transparent, fortune.id)
}
