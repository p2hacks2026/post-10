// 描画の中核。lab.html（スクリプトから Playwright で操作）と viewer.html（手で見る）から使う。window.__lab にも公開する。
import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { VRMHumanBoneList, VRMUtils } from '@pixiv/three-vrm';
import { GVRM } from '/vendor/gvrm-format/gvrm.js';
import { MIXAMO_VRM_RIG_MAP, extractStaticPoseFromFBX, applyPoseReference, applyPoseApp, poseDistance } from '/src/pose-core.js';

const HUMANOID = new Set(VRMHumanBoneList);
let renderer = null, scene = null, camera = null, avatar = null, avatarUrl = null;
const fbxCache = new Map();
const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r4 = (v) => Number(v.toFixed(4));

async function loadFbx(url) {
  let a = fbxCache.get(url);
  if (!a) { a = await new FBXLoader().loadAsync(url); fbxCache.set(url, a); }
  a.updateMatrixWorld(true);
  return a;
}
function pickClip(asset, clipName) {
  return (clipName && THREE.AnimationClip.findByName(asset.animations, clipName)) || asset.animations[0];
}

// ---- FBX の情報 ----
async function fbxInfo({ fbxUrl }) {
  const a = await loadFbx(fbxUrl);
  const bones = []; a.traverse((o) => { if (o.isBone) bones.push(o.name); });
  const clips = a.animations.map((c) => {
    const times = c.tracks[0]?.times ?? [];
    const rigs = new Set(c.tracks.map((t) => t.name.split('.')[0]));
    return { name: c.name, duration: r4(c.duration), keyCount: times.length,
      fps: times.length > 1 ? r4((times.length - 1) / (times[times.length - 1] - times[0])) : null,
      trackCount: c.tracks.length, mappedBones: [...rigs].filter((n) => MIXAMO_VRM_RIG_MAP[n]).length,
      unmappedRigs: [...rigs].filter((n) => !MIXAMO_VRM_RIG_MAP[n]) };
  });
  return { boneCount: bones.length, mappedBoneCount: bones.filter((n) => MIXAMO_VRM_RIG_MAP[n]).length,
    unmappedBones: bones.filter((n) => !MIXAMO_VRM_RIG_MAP[n]), clips };
}

// ---- 動きの量（フレームごとの骨の角速度の合計、度/フレーム）と腰の高さ ----
async function motionProfile({ fbxUrl, clipName }) {
  const a = await loadFbx(fbxUrl);
  const clip = pickClip(a, clipName);
  const qt = clip.tracks.filter((t) => t.name.endsWith('.quaternion') && MIXAMO_VRM_RIG_MAP[t.name.split('.')[0]]);
  if (!qt.length) throw new Error('Mixamo形式の骨の回転トラックが見つかりません');
  const times = Array.from(qt[0].times);
  const speed = new Array(times.length).fill(0);
  const qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
  for (const t of qt) {
    if (t.times.length !== times.length) continue;
    for (let i = 1; i < times.length; i++) { qa.fromArray(t.values, (i - 1) * 4); qb.fromArray(t.values, i * 4); speed[i] += qa.angleTo(qb) * 180 / Math.PI; }
  }
  speed[0] = speed[1] ?? 0;
  const hips = a.getObjectByName('mixamorigHips');
  const hp = clip.tracks.find((t) => t.name === 'mixamorigHips.position');
  const restY = Math.abs(hips?.position.y || 1);
  const hipsY = hp && hp.times.length === times.length ? times.map((_, i) => r4(hp.values[i * 3 + 1] / restY)) : null;
  return { clipName: clip.name, duration: clip.duration, times: times.map(r4), speed: speed.map(r4), hipsYRatio: hipsY };
}

function extract({ fbxUrl, clipName, t, inPlace = true }) {
  return loadFbx(fbxUrl).then((a) => {
    const clip = pickClip(a, clipName);
    const r = extractStaticPoseFromFBX(a, { clipName: clip.name, frameSeconds: t, inPlace });
    return { staticPose: r._cleanStaticPose, sourceClipName: r.sourceClipName, duration: r.sourceDurationSeconds,
      frameSeconds: r.extractedFrameSeconds, boneCount: r.boneCount, unmappedTrackCount: r.unmappedTrackCount };
  });
}
async function extractMany({ fbxUrl, clipName, times }) {
  const out = [];
  for (const t of times) out.push(await extract({ fbxUrl, clipName, t }));
  return out;
}
function distanceMatrix({ poses }) {
  return poses.map((a) => poses.map((b) => poseDistance(a, b)));
}

// ---- 作業用の描画（検証ツール方式。preserveDrawingBuffer で何枚も撮る） ----
function newRenderer(width, height) {
  const old = document.getElementById('view');
  const canvas = document.createElement('canvas');
  canvas.id = 'view'; canvas.width = width; canvas.height = height;
  old.replaceWith(canvas);
  if (renderer) renderer.dispose();
  renderer = new THREE.WebGLRenderer({ canvas, alpha: true, premultipliedAlpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
}
async function loadGvrm({ gvrmUrl, width = 672, height = 928 }) {
  if (avatar && scene) { await GVRM.remove(avatar, scene).catch(() => {}); avatar = null; }
  newRenderer(width, height);
  scene = new THREE.Scene();
  renderer.setClearColor(0, 0);
  camera = new THREE.PerspectiveCamera(34, width / height, 0.01, 100);
  camera.position.set(1.38, 0.88, 3.45); camera.lookAt(0, 0.8, 0);
  avatar = await GVRM.load(gvrmUrl, scene, camera, renderer);
  // 分身の位置は本番アプリ（renderStill.ts）と同じまま（置き直さない）。カメラの座標を本番と一致させるため。
  avatar.character.transitionDuration = 0;
  avatarUrl = gvrmUrl;
  const vrm = avatar.character.currentVrm;
  return { gvrmUrl, modelScale: Number(avatar.modelScale.toFixed(6)), splatCount: avatar.gs?.splatCount ?? 0,
    vrmMetaVersion: vrm.meta?.metaVersion ?? 'unknown', hipPos0: vrm.hipPos0.toArray().map(r4) };
}
function applyPose({ pose, mode = 'reference' }) {
  if (mode === 'app') { applyPoseApp(avatar, pose, HUMANOID); return; }
  applyPoseReference(avatar, pose);
}

// 元のモーションを FBX のまま再生して t 秒の姿勢にする（回転と腰の位置だけ。抽出結果との比較用）
async function applySourceMotion({ fbxUrl, clipName, t }) {
  const asset = await loadFbx(fbxUrl);
  const vrm = avatar.character.currentVrm;
  const isVrm0 = vrm.meta?.metaVersion === '0';
  const src = pickClip(asset, clipName);
  const restInv = new THREE.Quaternion(), parentRest = new THREE.Quaternion(), q = new THREE.Quaternion();
  const motionHipsHeight = asset.getObjectByName('mixamorigHips').position.y;
  // 腰の高さは静止ポーズの適用（hipPos0.y * yRatio）と同じ基準にそろえる
  const hipsScale = Math.abs(vrm.hipPos0.y) / motionHipsHeight;
  const tracks = [];
  for (const track of src.tracks) {
    const [rig, prop] = track.name.split('.');
    const boneName = MIXAMO_VRM_RIG_MAP[rig];
    const nodeName = vrm.humanoid?.getNormalizedBoneNode(boneName)?.name;
    const rigNode = asset.getObjectByName(rig);
    if (!nodeName || !rigNode) continue;
    if (prop === 'quaternion') {
      rigNode.getWorldQuaternion(restInv).invert();
      rigNode.parent.getWorldQuaternion(parentRest);
      const v = new Float32Array(track.values.length);
      for (let i = 0; i < v.length; i += 4) {
        q.fromArray(track.values, i).premultiply(parentRest).multiply(restInv);
        v[i] = isVrm0 ? -q.x : q.x; v[i + 1] = q.y; v[i + 2] = isVrm0 ? -q.z : q.z; v[i + 3] = q.w;
      }
      tracks.push(new THREE.QuaternionKeyframeTrack(`${nodeName}.quaternion`, track.times, v));
    } else if (prop === 'position' && boneName === 'hips') {
      tracks.push(new THREE.VectorKeyframeTrack(`${nodeName}.position`, track.times, track.values.map((x, i) => (isVrm0 && i % 3 !== 1 ? -x : x) * hipsScale)));
    }
  }
  const character = avatar.character;
  if (character.currentMixer) character.currentMixer.stopAllAction();
  vrm.humanoid.resetNormalizedPose();
  const mixer = new THREE.AnimationMixer(vrm.scene);
  const action = mixer.clipAction(new THREE.AnimationClip('source', src.duration, tracks));
  character.currentMixer = mixer; character.action = action; character.currentAction = action;
  action.play(); action.time = Math.max(0, Math.min(t, src.duration)); mixer.update(0); action.paused = true;
  vrm.update(0); vrm.scene.updateMatrixWorld(true); character.skinnedMesh?.skeleton?.update();
  return { duration: src.duration };
}

function skeletonPoints() {
  const pts = [];
  const bones = avatar.character.skinnedMesh?.skeleton?.bones || [];
  for (const b of bones) { const p = new THREE.Vector3(); b.getWorldPosition(p); pts.push(p); }
  if (!pts.length) {
    for (const name of HUMANOID) { const n = avatar.character.currentVrm.humanoid.getRawBoneNode(name); if (n) { const p = new THREE.Vector3(); n.getWorldPosition(p); pts.push(p); } }
  }
  return pts;
}
function hipsXZ() {
  const p = new THREE.Vector3();
  avatar.character.currentVrm.humanoid.getRawBoneNode('hips').getWorldPosition(p);
  return [p.x, p.z];
}

// 不透明な画素の外接矩形から、上下左右の余白（px）と画像の端に触れているかを返す
function alphaMargins(canvas) {
  const c = document.createElement('canvas'); c.width = canvas.width; c.height = canvas.height;
  const ctx = c.getContext('2d'); ctx.drawImage(canvas, 0, 0);
  const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3] > 24) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  }
  if (maxX < 0) return { empty: true };
  const m = { left: minX, right: width - 1 - maxX, top: minY, bottom: height - 1 - maxY };
  return { ...m, touchesEdge: Object.values(m).some((v) => v <= 1), fillRatio: r4(((maxX - minX + 1) * (maxY - minY + 1)) / (width * height)) };
}

async function renderNow({ camera: cam, background = null, trackHipsXZ = false, settleFrames = 8, settleMs = 120 }) {
  const { width, height, fov, near = 0.01, far = 100, position, lookAt } = cam;
  renderer.setSize(width, height, false);
  scene.background = null; renderer.setClearColor(0, 0);
  camera.fov = fov; camera.aspect = width / height; camera.near = near; camera.far = far; camera.updateProjectionMatrix();
  const [dx, dz] = trackHipsXZ ? hipsXZ() : [0, 0];
  camera.position.set(position[0] + dx, position[1], position[2] + dz);
  camera.lookAt(lookAt[0] + dx, lookAt[1], lookAt[2] + dz);
  camera.updateMatrixWorld(true);
  for (let i = 0; i < settleFrames; i++) { avatar.update(); renderer.render(scene, camera); await nextFrame(); }
  if (settleMs) await sleep(settleMs);
  for (let i = 0; i < 3; i++) { avatar.update(); renderer.render(scene, camera); await nextFrame(); }
  const margins = alphaMargins(renderer.domElement);
  let dataUrl = renderer.domElement.toDataURL('image/png');
  if (background) dataUrl = await flatten(dataUrl, background);
  return { dataUrl, margins };
}

async function loadImage(src) { const img = new Image(); img.src = src; await img.decode(); return img; }
async function flatten(dataUrl, color) {
  const img = await loadImage(dataUrl);
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const ctx = c.getContext('2d'); ctx.fillStyle = color; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0);
  return c.toDataURL('image/png');
}

// 方位角（0=正面、+は分身の左手側＝画面の右側から）・仰角・画角から、全身が収まるカメラを計算する
function fitCamera({ azimuthDeg = 0, elevationDeg = 8, fov = 34, width = 672, height = 928, margin = 0.08, pad = 0.12 }) {
  const pts = skeletonPoints();
  const box = new THREE.Box3().setFromPoints(pts);
  const r = pad * avatar.modelScale;
  const center = box.getCenter(new THREE.Vector3());
  const az = THREE.MathUtils.degToRad(azimuthDeg), el = THREE.MathUtils.degToRad(elevationDeg);
  const d = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), d).normalize();
  const up = new THREE.Vector3().crossVectors(d, right).normalize();
  const tanV = Math.tan(THREE.MathUtils.degToRad(fov) / 2) * (1 - margin);
  const tanH = tanV * (width / height);
  let dist = 0;
  // 骨の位置を半径 r の球とみなし、すべてが画角に入る距離を求める
  for (const p of pts) {
    const rel = p.clone().sub(center);
    const along = rel.dot(d) + r;
    dist = Math.max(dist, along + (Math.abs(rel.dot(right)) + r) / tanH, along + (Math.abs(rel.dot(up)) + r) / tanV);
  }
  const pos = center.clone().add(d.multiplyScalar(dist));
  const r3 = (v) => Number(v.toFixed(3));
  return { width, height, fov, near: 0.01, far: 100, position: pos.toArray().map(r3), lookAt: center.toArray().map(r3),
    scaleWithAvatar: true, referenceModelScale: Number(avatar.modelScale.toFixed(6)) };
}

// ---- 本番アプリと同じ描画（renderStill.ts と同じ手順を1枚だけ） ----
async function renderApp({ gvrmUrl, staticPose, camera: view }) {
  const log = (m) => { if (window.__debug) console.log('renderApp', m, performance.now() | 0); };
  const r = new THREE.WebGLRenderer({ alpha: true, premultipliedAlpha: true, antialias: false });
  const sc = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(view.fov, view.width / view.height, view.near, view.far);
  const target = new THREE.Vector3().fromArray(view.lookAt);
  const canvas = r.domElement;
  let av;
  try {
    canvas.style.position = 'fixed'; canvas.style.top = '0'; canvas.style.left = '0'; canvas.style.visibility = 'hidden';
    r.setSize(view.width, view.height);
    document.body.append(canvas);
    r.setClearColor(0, 0);
    cam.position.fromArray(view.position); cam.lookAt(target);
    log('load'); av = await GVRM.load(gvrmUrl, sc, cam, r); log('loaded');
    if (view.scaleWithAvatar && view.referenceModelScale) {
      const s = (av.modelScale || 1) / view.referenceModelScale;
      cam.position.multiplyScalar(s); cam.lookAt(target.multiplyScalar(s));
    }
    applyPoseApp(av, staticPose, HUMANOID); log('posed');
    cam.updateMatrixWorld(true); sc.updateMatrixWorld(true);
    const viewer = av.gs.viewer.viewer;
    await viewer.sortPromise; log('s1'); await viewer.runSplatSort(true, true); log('s2'); await viewer.sortPromise; log('sorted');
    r.render(sc, cam);
    const margins = alphaMargins(canvas);
    return { dataUrl: canvas.toDataURL('image/png'), margins, modelScale: Number(av.modelScale.toFixed(6)) };
  } finally {
    // 後片付け（GVRM.remove）はヘッドレス環境で終わらないことがあるため、結果を返した後に行い、待たない。
    // スクリプト側は1枚ごとにページを読み込み直してメモリを解放する。
    const cleanup = async () => {
      log('cleanup');
      try { if (av) { av.gs.viewer.viewer.disposeSortWorker(); await GVRM.remove(av, sc); } VRMUtils.deepDispose(sc); } catch {}
      canvas.remove(); r.dispose(); r.forceContextLoss(); log('removed');
    };
    setTimeout(() => { void cleanup(); }, 0);
  }
}

// 背景との合成。背景画像（local-data/backgrounds/<backgroundId>.png など）があれば全面に敷く（cover）。
// なければ本番アプリの既定背景（renderStill.ts の composeStill と同じグラデーション）。
async function compose({ transparent, backgroundUrl = null }) {
  const img = await loadImage(transparent);
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const ctx = c.getContext('2d');
  if (backgroundUrl) {
    const bg = await loadImage(backgroundUrl);
    const s = Math.max(c.width / bg.width, c.height / bg.height);
    ctx.drawImage(bg, (c.width - bg.width * s) / 2, (c.height - bg.height * s) / 2, bg.width * s, bg.height * s);
  } else {
    const colors = ['#ffe99e', '#8178ff', '#ff009b'];
    const g = ctx.createLinearGradient(0, 0, c.width, c.height);
    colors.forEach((col, i) => g.addColorStop(i / (colors.length - 1), col));
    ctx.fillStyle = g; ctx.fillRect(0, 0, c.width, c.height);
  }
  ctx.drawImage(img, 0, 0);
  return c.toDataURL('image/png');
}

// 一覧画像（コンタクトシート）。items: [{ url, label, sub, mark }]
async function sheet({ items, cols = 6, cellW = 224, cellH = 309, title = '' }) {
  const head = title ? 44 : 0, lab = 40;
  const rows = Math.ceil(items.length / cols);
  const c = document.createElement('canvas'); c.width = cols * cellW; c.height = head + rows * (cellH + lab);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#111'; ctx.font = 'bold 20px sans-serif'; if (title) ctx.fillText(title, 12, 30);
  for (let i = 0; i < items.length; i++) {
    const it = items[i]; const x = (i % cols) * cellW, y = head + Math.floor(i / cols) * (cellH + lab);
    try {
      const img = await loadImage(it.url);
      const s = Math.min(cellW / img.width, cellH / img.height);
      ctx.drawImage(img, x + (cellW - img.width * s) / 2, y, img.width * s, img.height * s);
    } catch { ctx.fillStyle = '#fdd'; ctx.fillRect(x, y, cellW, cellH); }
    if (it.mark) { ctx.strokeStyle = it.mark; ctx.lineWidth = 4; ctx.strokeRect(x + 2, y + 2, cellW - 4, cellH - 4); }
    ctx.fillStyle = '#111'; ctx.font = 'bold 15px sans-serif'; ctx.fillText(String(it.label ?? ''), x + 6, y + cellH + 17);
    ctx.fillStyle = '#555'; ctx.font = '12px sans-serif'; ctx.fillText(String(it.sub ?? ''), x + 6, y + cellH + 34);
    ctx.strokeStyle = '#ddd'; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH + lab - 1);
  }
  return c.toDataURL('image/png');
}

// 2枚の透過画像の一致度（alphaのIoUとRGBの平均差）
async function imageDiff({ a, b }) {
  const [ia, ib] = await Promise.all([loadImage(a), loadImage(b)]);
  const get = (img) => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, c.width, c.height).data; };
  const da = get(ia), db = get(ib);
  let inter = 0, uni = 0, diff = 0, n = 0;
  for (let i = 0; i < da.length; i += 4) {
    const pa = da[i + 3] > 24, pb = db[i + 3] > 24;
    if (pa && pb) inter++; if (pa || pb) uni++;
    if (pa || pb) { diff += (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2])) / 3; n++; }
  }
  return { alphaIoU: uni ? r4(inter / uni) : 1, meanRgbDiff: n ? r4(diff / n) : 0 };
}

export const getView = () => ({ renderer, scene, camera, avatar });
export { fbxInfo, motionProfile, extract, loadGvrm, applyPose, applySourceMotion, renderNow, fitCamera, compose, sheet };
window.__lab = { fbxInfo, motionProfile, extract, extractMany, distanceMatrix, loadGvrm, applyPose, applySourceMotion,
  renderNow, fitCamera, renderApp, compose, sheet, imageDiff };
