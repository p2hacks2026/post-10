// Runs in its own document because the fork uses DOM IDs and TensorFlow globals.
import * as THREE from 'three'
import { VRMUtils } from '@pixiv/three-vrm'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { preprocess } from './vendor/gaussian-vrm/apps/preprocess/preprocess.js'
import {
  GVRM, getSplatVisibilityBones, isSplatHiddenOnLoad
} from './vendor/gaussian-vrm/gvrm-format/gvrm.js'
import { maxAvatarBytes } from './convertPly'

const asset = name => new URL(name, window.location.href)
const send = message => window.parent.postMessage(message, window.location.origin)

function validateQuality(splats, character) {
  const { splatVertexIndices, splatRelativePoses, splatBoneIndices } = splats
  const count = splatVertexIndices.length
  const visibility = getSplatVisibilityBones(character, 'mesh')
  let vertexZero = 0
  let hidden = 0
  for (let index = 0; index < count; index++) {
    if (splatVertexIndices[index] === 0) vertexZero++
    if (isSplatHiddenOnLoad(splatRelativePoses, splatBoneIndices[index], index, visibility)) hidden++
  }
  if (!count || vertexZero / count > 0.01 || hidden / count > 0.25) {
    throw new Error('Splat assignment quality check failed [ErrorID 7]')
  }
}

async function convert(file, fitArms, useGPU) {
  let reason = 'webgl'
  let renderer, controls, resizeObserver, preview, inputUrl, baseUrl, outputUrl
  let progressObserver
  let lost = false
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(65, 960 / 720, 0.01, 2000)
  const release = async () => {
    resizeObserver?.disconnect()
    controls?.dispose()
    renderer?.setAnimationLoop(null)
    try {
      if (preview) await preview.remove(scene)
    } finally {
      VRMUtils.deepDispose(scene)
      scene.clear()
      renderer?.dispose()
    }
  }
  try {
    renderer = new THREE.WebGLRenderer({ powerPreference: 'high-performance', antialias: false })
    renderer.domElement.addEventListener('webglcontextlost', event => {
      event.preventDefault()
      lost = true
      send({ type: 'failed', reason: 'webgl' })
    }, { once: true })
    renderer.setSize(960, 720, false)
    document.body.prepend(renderer.domElement)
    camera.position.set(0, 0.8, 2.4)
    camera.lookAt(0, 0, 0)
    reason = 'conversion'
    const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    if (appleMobile) globalThis.tf.env().set('WEBGL_DELETE_TEXTURE_THRESHOLD', 32 * 1024 ** 2)
    inputUrl = URL.createObjectURL(file)
    const base = await fetch(asset('models/sakurada-fumiriya.vrm'))
    if (!base.ok) throw new Error('Base VRM is unavailable')
    baseUrl = URL.createObjectURL(await base.blob())
    const fileName = file.name.replace(/\.ply$/i, '.gvrm')
    progressObserver = new MutationObserver(() => send({ type: 'progress' }))
    progressObserver.observe(document.getElementById('loaddisplay'), {
      childList: true, characterData: true, subtree: true
    })
    const result = await preprocess(
      baseUrl, inputUrl, scene, camera, renderer, null, useGPU, false, false, fileName, false, null,
      {
        exportOnly: true,
        fitArms,
        poseModelType: appleMobile ? 'lite' : 'full',
        poseInputHeight: appleMobile ? 360 : 720,
        poseConfigURL: asset('vroid-pose.json').href,
        onStage: stage => send({ type: 'stage', stage }),
        onValidate: validateQuality
      }
    )
    try {
      await result.promise2
    } finally {
      outputUrl = result.gvrm.url
    }
    if (lost) return
    if (!outputUrl) throw new Error('GVRM export did not produce a file')
    const gvrm = await (await fetch(outputUrl)).blob()
    if (!gvrm.size || gvrm.size > maxAvatarBytes) {
      send({ type: 'failed', reason: 'size' })
      return
    }

    reason = 'preview'
    send({ type: 'stage', stage: 'preview' })
    VRMUtils.deepDispose(scene)
    scene.clear()
    scene.background = new THREE.Color(0x171a20)
    camera.position.set(0, 0.8, 2.4)
    camera.lookAt(0, 0, 0)
    preview = await GVRM.load(outputUrl, scene, camera, renderer, fileName)
    if (lost) return
    controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.minDistance = 0.15
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5))
    const resize = () => {
      const width = window.innerWidth
      const height = window.innerHeight
      if (!width || !height) return
      renderer.setSize(width, height)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
    }
    resizeObserver = new ResizeObserver(resize)
    resizeObserver.observe(document.documentElement)
    resize()
    renderer.setAnimationLoop(() => {
      controls.update()
      preview.update()
      renderer.render(scene, camera)
    })
    window.addEventListener('pagehide', () => {
      void release().catch(error => console.warn(error))
    }, { once: true })
    send({ type: 'converted', gvrm })
  } catch (error) {
    const errorId = error.message?.match(/\[ErrorID (\d+)\]/)?.[1]
    if (!lost) send({ type: 'failed', reason, errorId })
  } finally {
    progressObserver?.disconnect()
    for (const url of [inputUrl, baseUrl, outputUrl]) {
      if (url) URL.revokeObjectURL(url)
    }
    if (!controls) await release().catch(error => console.warn(error))
  }
}

function onRequest(event) {
  if (event.source !== window.parent || event.origin !== window.location.origin) return
  const { type, file, fitArms, useGPU } = event.data ?? {}
  if (type !== 'convert' || !(file instanceof File) || !/\.ply$/i.test(file.name)) return
  window.removeEventListener('message', onRequest)
  send({ type: 'stage', stage: 'prepare' })
  void convert(file, fitArms === true, useGPU === true)
}

window.addEventListener('message', onRequest)
send({ type: 'ready' })
