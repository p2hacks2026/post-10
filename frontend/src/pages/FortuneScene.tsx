import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { frame as paper, photo as photoSize, photoCenterY, pixelsPerMm, drawStoredPhoto } from '../avatar/cheki'

const MODEL_URL = '/models/polaroidAnimation.glb'
// 床面で見せる範囲（glb の単位）。チェキ幅0.2 を Figma の 402px 中 174px に合わせた横幅
export const VIEW_WIDTH = 0.462
// 画面上端に来る床の z 座標。FortunePage.css の .fortune-stage の比と合わせて本文の位置を決める
export const VIEW_TOP = -0.23
const DEVELOP_SECONDS = 2
// 排出口に合うGLBの幅を保ち、台紙の奥行きだけを補正する。
const UNIT = 0.2 / paper.width

function photoTexture(texture: THREE.Texture) {
  const image = texture.image as HTMLImageElement
  if (image.naturalWidth * photoSize.height === image.naturalHeight * photoSize.width) return texture
  const canvas = document.createElement('canvas')
  canvas.width = photoSize.width * pixelsPerMm
  canvas.height = photoSize.height * pixelsPerMm
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D is unavailable')
  ctx.scale(pixelsPerMm, pixelsPerMm)
  drawStoredPhoto(ctx, image)
  return new THREE.CanvasTexture(canvas)
}

export type SceneMode = 'idle' | 'play' | 'done'

function gradientTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = photoSize.width * 2
  canvas.height = photoSize.height * 2
  const ctx = canvas.getContext('2d')!
  const g = ctx.createLinearGradient(0, 0, canvas.width, canvas.height)
  g.addColorStop(0, '#ffe99e')
  g.addColorStop(0.5, '#8178ff')
  g.addColorStop(1, '#ff009b')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

/**
 * カメラからチェキが出てくる .glb を真上から描く。
 * idle: チェキはカメラの中 / play: 排出→現像 / done: 完成した静止状態
 */
export function FortuneScene({ mode, photo, failed, capture, onDevelop, onDeveloped, onReady, onError, onPhotoLoad, onPhotoError }: {
  mode: SceneMode
  photo: string | null
  failed: boolean
  capture: RefObject<(() => HTMLCanvasElement) | null>
  onDevelop: () => void
  onDeveloped: () => void
  // glb を読み込み終えたとき（時間切れの判定に使う）
  onReady: () => void
  onError: () => void
  onPhotoLoad: (url: string) => void
  onPhotoError: (url: string) => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const photoMaterial = useRef<THREE.MeshBasicMaterial>(null)
  // 写真面に貼る画像（仮のグラデーションか静止画）。描画失敗中は外して灰色にするので別に持つ
  const photoMap = useRef<THREE.Texture>(null)
  const redraw = useRef<() => void>(() => {})
  const callbacks = useRef({ onDevelop, onDeveloped, onReady, onError, onPhotoLoad, onPhotoError })
  callbacks.current = { onDevelop, onDeveloped, onReady, onError, onPhotoLoad, onPhotoError }

  useEffect(() => {
    const canvas = canvasRef.current!
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
    } catch {
      callbacks.current.onError()
      return
    }
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    renderer.setClearColor('#e6e6e6')
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(20, 1, 0.1, 10)
    camera.up.set(0, 0, -1) // 画面の上を -z（カメラ側）にする
    photoMap.current = gradientTexture()
    const material = new THREE.MeshBasicMaterial({ map: photoMap.current, transparent: true, opacity: 0 })
    photoMaterial.current = material
    let mixer: THREE.AnimationMixer | null = null
    let frame = 0
    let disposed = false

    const draw = () => renderer.render(scene, camera)
    function resize() {
      const { clientWidth: w, clientHeight: h } = canvas
      if (!w || !h) return
      renderer.setSize(w, h, false)
      const viewHeight = VIEW_WIDTH * h / w
      const distance = viewHeight / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
      const centerZ = VIEW_TOP + viewHeight / 2
      camera.aspect = w / h
      camera.position.set(0, distance, centerZ)
      camera.lookAt(0, 0, centerZ)
      camera.updateProjectionMatrix()
      draw()
    }
    redraw.current = draw
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)

    new GLTFLoader().load(MODEL_URL, gltf => {
      if (disposed) return
      callbacks.current.onReady()
      // ライティングは各テクスチャに焼き込み済みなので、ライトなしでそのまま表示する
      gltf.scene.traverse(object => {
        if (object instanceof THREE.Mesh) {
          const baked = object.material as THREE.MeshStandardMaterial
          object.material = new THREE.MeshBasicMaterial({ map: baked.map })
          baked.dispose()
        }
      })
      const cheki = gltf.scene.getObjectByName('Plane001') ?? gltf.scene.getObjectByName('Plane.001')
      scene.add(gltf.scene)
      if (!(cheki instanceof THREE.Mesh)) {
        callbacks.current.onError()
        return
      }
      // キーフレームと紙の反りを残し、旧写真面が焼き込まれたテクスチャを外す。
      cheki.geometry.computeBoundingBox()
      const depth = cheki.geometry.boundingBox.getSize(new THREE.Vector3()).z
      cheki.geometry.scale(1, 1, paper.height * UNIT / depth)
      cheki.material.map?.dispose()
      cheki.material.map = null
      cheki.material.color.set('#faf9f6')
      const surface = new THREE.PlaneGeometry(photoSize.width * UNIT, photoSize.height * UNIT)
      const dark = new THREE.Mesh(surface, new THREE.MeshBasicMaterial({ color: '#444' }))
      dark.rotation.x = -Math.PI / 2
      dark.position.set(0, 0.005, photoCenterY * UNIT)
      const photoMesh = new THREE.Mesh(surface, material)
      photoMesh.position.z = 0.0001
      dark.add(photoMesh)
      cheki.add(dark)
      capture.current = () => captureCheki(renderer, camera, scene, gltf.scene, cheki)

      const clip = gltf.animations[0]
      mixer = new THREE.AnimationMixer(gltf.scene)
      const action = mixer.clipAction(clip).play()
      // 再生終了で止まらないよう、時刻を直接指定して姿勢を決める
      const seek = (time: number) => {
        action.time = time
        mixer!.update(0)
      }

      if (mode !== 'play') {
        seek(mode === 'done' ? clip.duration : 0)
        material.opacity = mode === 'done' ? 1 : 0
        resize()
        if (mode === 'done') callbacks.current.onDeveloped()
        return
      }
      let start: number | null = null
      let developing = false
      const tick = (now: number) => {
        start ??= now
        const elapsed = (now - start) / 1000
        seek(Math.min(elapsed, clip.duration))
        if (elapsed >= clip.duration) {
          if (!developing) {
            developing = true
            callbacks.current.onDevelop()
          }
          material.opacity = Math.min((elapsed - clip.duration) / DEVELOP_SECONDS, 1)
        }
        draw()
        if (material.opacity < 1) frame = requestAnimationFrame(tick)
        else callbacks.current.onDeveloped()
      }
      resize()
      frame = requestAnimationFrame(tick)
    }, undefined, () => { if (!disposed) callbacks.current.onError() })

    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      observer.disconnect()
      mixer?.stopAllAction()
      scene.traverse(object => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose()
          const used = object.material as THREE.MeshBasicMaterial
          used.map?.dispose()
          used.dispose()
        }
      })
      photoMap.current?.dispose()
      material.dispose()
      renderer.dispose()
      capture.current = null
      photoMaterial.current = null
      redraw.current = () => {}
    }
  }, [capture, mode])

  // 静止画が届いたら写真面だけ差し替える（予言・ポーズは再取得しない）
  useEffect(() => {
    if (!photo) return
    let cancelled = false
    new THREE.TextureLoader().load(photo, source => {
      const material = photoMaterial.current
      if (cancelled || !material) return source.dispose()
      let texture: THREE.Texture
      try {
        texture = photoTexture(source)
      } catch {
        source.dispose()
        callbacks.current.onPhotoError(photo)
        return
      }
      if (texture !== source) source.dispose()
      texture.colorSpace = THREE.SRGBColorSpace
      photoMap.current?.dispose()
      photoMap.current = texture
      if (material.map) material.map = texture
      material.needsUpdate = true
      redraw.current()
      callbacks.current.onPhotoLoad(photo)
    }, undefined, () => { if (!cancelled) callbacks.current.onPhotoError(photo) })
    return () => { cancelled = true }
  }, [photo, mode])

  // 描画失敗時は写真面を灰色一色にする（Figma 143:262 main_Re_draft の Photo Frame）
  useEffect(() => {
    const material = photoMaterial.current
    if (!material) return
    material.map = failed ? null : photoMap.current
    material.color.set(failed ? '#c4c4c4' : '#fff')
    material.needsUpdate = true
    redraw.current()
  }, [failed, mode])

  return <canvas ref={canvasRef} className="fortune-scene" aria-hidden="true" />
}

function captureCheki(
  renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, scene: THREE.Scene,
  model: THREE.Group, cheki: THREE.Object3D
) {
  const { clientWidth: width, clientHeight: height } = renderer.domElement
  const { min, max } = new THREE.Box3().setFromObject(cheki)
  const corners: THREE.Vector3[] = []
  for (const x of [min.x, max.x]) {
    for (const y of [min.y, max.y]) {
      for (const z of [min.z, max.z]) {
        const point = new THREE.Vector3(x, y, z).project(camera)
        corners.push(point.set((point.x + 1) * width / 2, (1 - point.y) * height / 2, 0))
      }
    }
  }
  const bounds = new THREE.Box3().setFromPoints(corners)
  const left = Math.floor(bounds.min.x) - 1
  const top = Math.floor(bounds.min.y) - 1
  const cropWidth = Math.ceil(bounds.max.x) - left + 1
  const cropHeight = Math.ceil(bounds.max.y) - top + 1
  const pixelRatio = renderer.getPixelRatio()
  const others = model.children.filter(object => object !== cheki && object.visible)
  const copy = document.createElement('canvas')
  copy.width = cropWidth * 2
  copy.height = cropHeight * 2
  const context = copy.getContext('2d')
  if (!context || renderer.getContext().isContextLost()) throw new Error('Cheki capture is unavailable')

  // 現像済みの枠と写真面だけを、表示時と同じカメラで切り出す。
  try {
    for (const object of others) object.visible = false
    camera.setViewOffset(width, height, left, top, cropWidth, cropHeight)
    renderer.setDrawingBufferSize(cropWidth, cropHeight, 2)
    renderer.render(scene, camera)
    context.drawImage(renderer.domElement, 0, 0)
  } finally {
    for (const object of others) object.visible = true
    camera.clearViewOffset()
    renderer.setDrawingBufferSize(width, height, pixelRatio)
    renderer.render(scene, camera)
  }
  return copy
}
