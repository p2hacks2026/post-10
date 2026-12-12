import { VRMHumanBoneList, VRMUtils } from '@pixiv/three-vrm'
import type { VRMHumanBoneName } from '@pixiv/three-vrm'
import { PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three'
import type { FortuneCamera, StaticPose } from '../api/types'
import { GVRM } from './vendor/gaussian-vrm/gvrm-format/gvrm.js'
import { encodePng } from './composeStill'

const humanoidBones = new Set<string>(VRMHumanBoneList)

function applyPose(avatar: GVRM, pose: StaticPose) {
  const vrm = avatar.character.currentVrm
  const { humanoid, hipPos0 } = vrm
  // rotateVRM0 がシーンを半回転する場合だけ、VRM 1.0 基準の値をボーンのローカル軸に合わせる。
  const xzSign = vrm.meta?.metaVersion === '0' ? -1 : 1
  for (const [name, rotation] of Object.entries(pose.bones)) {
    if (!humanoidBones.has(name)) continue
    const [x, y, z, w] = rotation
    humanoid.getNormalizedBoneNode(name as VRMHumanBoneName)?.quaternion.set(xzSign * x, y, xzSign * z, w).normalize()
  }
  const hips = humanoid.getNormalizedBoneNode('hips')
  if (hips && pose.hipsPosition) {
    const { yRatio, inPlace, xzRatio } = pose.hipsPosition
    hips.position.y = hipPos0.y * yRatio
    if (inPlace || xzRatio) {
      const xzScale = inPlace ? 0 : xzSign * hipPos0.y
      hips.position.x = hipPos0.x + (xzRatio?.[0] ?? 0) * xzScale
      hips.position.z = hipPos0.z + (xzRatio?.[1] ?? 0) * xzScale
    }
  }
  // 正規化ボーンを実ボーンへ反映してからスプラットの変換を更新する。
  humanoid.update()
  avatar.update()
}

async function sortForCapture(avatar: GVRM, signal: AbortSignal) {
  const viewer = avatar.gs.viewer.viewer
  signal.throwIfAborted()
  const abort = () => viewer.disposeSortWorker()
  signal.addEventListener('abort', abort, { once: true })
  try {
    await viewer.sortPromise
    signal.throwIfAborted()
    await viewer.runSplatSort(true, true)
    await viewer.sortPromise
    signal.throwIfAborted()
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

/** 指定のポーズとカメラで、背景透過のPNGを1枚だけ描画する。 */
export async function renderStill(gvrm: Blob, pose: StaticPose, view: FortuneCamera, signal: AbortSignal) {
  signal.throwIfAborted()
  const renderer = new WebGLRenderer({ alpha: true, premultipliedAlpha: true, antialias: false })
  const scene = new Scene()
  const camera = new PerspectiveCamera(view.fov, view.width / view.height, view.near, view.far)
  const target = new Vector3().fromArray(view.lookAt)
  const input = URL.createObjectURL(gvrm)
  const canvas = renderer.domElement
  let rendererReleased = false
  const releaseRenderer = () => {
    if (rendererReleased) return
    rendererReleased = true
    URL.revokeObjectURL(input)
    canvas.remove()
    renderer.dispose()
    renderer.forceContextLoss()
  }
  signal.addEventListener('abort', releaseRenderer, { once: true })
  let avatar: GVRM | undefined
  try {
    // GVRM のビューアーは offsetWidth/Height から画角を計算する。
    // レイアウト寸法を確保しつつ、描画用の canvas は利用者に見せない。
    canvas.style.position = 'fixed'
    canvas.style.top = '0'
    canvas.style.left = '0'
    canvas.style.visibility = 'hidden'
    renderer.setSize(view.width, view.height)
    document.body.append(canvas)
    renderer.setClearColor(0, 0)
    canvas.addEventListener('webglcontextlost', event => event.preventDefault())
    camera.position.fromArray(view.position)
    camera.lookAt(target)
    avatar = await GVRM.load(input, scene, camera, renderer, undefined, signal)
    signal.throwIfAborted()

    if (view.scaleWithAvatar && view.referenceModelScale) {
      const scale = (avatar.modelScale || 1) / view.referenceModelScale
      camera.position.multiplyScalar(scale)
      camera.lookAt(target.multiplyScalar(scale))
    }
    applyPose(avatar, pose)
    camera.updateMatrixWorld(true)
    scene.updateMatrixWorld(true)
    await sortForCapture(avatar, signal)
    if (renderer.getContext().isContextLost()) throw new Error('WebGL context was lost')
    renderer.render(scene, camera)
    return await encodePng(canvas)
  } finally {
    try {
      if (avatar) {
        avatar.gs.viewer.viewer.disposeSortWorker()
        await GVRM.remove(avatar, scene)
      }
    } finally {
      try {
        VRMUtils.deepDispose(scene)
      } finally {
        signal.removeEventListener('abort', releaseRenderer)
        releaseRenderer()
      }
    }
  }
}
