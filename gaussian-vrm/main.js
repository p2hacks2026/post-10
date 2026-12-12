// Copyright (c) 2025 naruya
// Licensed under the MIT License. See LICENSE file in the project root for full license information.


import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TrackballControls } from 'three/addons/controls/TrackballControls.js';
import { VRButton } from 'three/addons/webxr/VRButton.js';
import { preprocess } from './apps/preprocess/preprocess.js';
import { GVRM, GVRMUtils } from './gvrm-format/gvrm.js';
import { openBundledBaseVrm } from './config/base-vrm.js';
import { FPSCounter } from './apps/fps.js';
import { setupVR } from './apps/vr.js';


// UI
const container = document.getElementById('threejs-container');
let width = window.innerWidth;
let height = window.innerHeight;


// params
const params = new URL(window.location.href).searchParams;
let gsPath = params.get('gs') ?? undefined;
let gvrmPath = params.get('gvrm') ?? undefined;
let vrmPath = params.get('vrm') ?? undefined;
let compactGvrm = params.get('gvrm-format') !== 'standard';
const stage = params.get('stage');
const useVR = params.has('vr');
const useGPU = !params.has('cpu');
const noBG = params.has('nobg');
const noCheck = params.has('nocheck');
const savePly = params.has('saveply');
const size = params.get('size');
if (size) {
  const match = size.match(/([\d]+),([\d]+)/);
  width = parseInt(match[1]);
  height = parseInt(match[2]);
  document.body.style.backgroundColor = 'gray';
}
let gsFileName, fileName;
const localInputs = [];

async function setupPathsFromUrlOrSelect() {
  if (gvrmPath || gsPath) return;

  const panel = document.getElementById('select-container');
  const background = document.getElementById('select-background');
  const title = document.getElementById('title');
  const input = document.getElementById('file-input');
  const base = document.getElementById('base-vrm-input');
  const open = document.getElementById('select-button');
  const baseField = document.getElementById('base-vrm-field');
  const outputFormat = document.getElementById('gvrm-format');
  const outputFormatField = document.getElementById('gvrm-format-field');
  outputFormat.value = compactGvrm ? 'compact' : 'standard';
  panel.style.display = background.style.display = title.style.display = 'block';
  document.getElementById('twitter-link').classList.add('visible');
  const isPly = () => input.files[0] ? /\.ply$/i.test(input.files[0].name) : Boolean(gsPath);
  const update = () => {
    baseField.hidden = !isPly() || Boolean(vrmPath);
    outputFormatField.hidden = !isPly();
    const selected = input.files[0];
    const supported = selected ? /\.(ply|gvrm)$/i.test(selected.name) : Boolean(gsPath);
    open.disabled = !supported;
  };
  input.addEventListener('change', update);
  base.addEventListener('change', update);
  update();

  await new Promise(resolve => open.addEventListener('click', resolve, { once: true }));
  const selected = input.files[0];
  if (selected) {
    const url = URL.createObjectURL(selected);
    localInputs.push(url);
    if (isPly()) {
      gsFileName = selected.name;
      gsPath = url;
    } else {
      gvrmPath = url;
      fileName = selected.name;
    }
  }
  if (isPly() && !vrmPath && base.files[0]) {
    vrmPath = URL.createObjectURL(base.files[0]);
    localInputs.push(vrmPath);
  }
  compactGvrm = outputFormat.value === 'compact';
  panel.style.display = background.style.display = title.style.display = 'none';
}

await setupPathsFromUrlOrSelect();


// renderer
const renderer = new THREE.WebGLRenderer({ antialias: true });
container.appendChild(renderer.domElement);
renderer.setSize(width, height);
// renderer.setPixelRatio(window.devicePixelRatio);
// renderer.outputEncoding = THREE.sRGBEncoding || THREE.LinearSRGBColorSpace;


// camera
const camera = new THREE.PerspectiveCamera(65.0, width / height, 0.01, 2000.0);
camera.position.set(0.0, 0.8, 2.4);
camera.aspect = width / height;
camera.updateProjectionMatrix();


// custom camera controls (Orbit for rotate, Track for zoom)
const controls = new OrbitControls(camera, renderer.domElement);
controls.screenSpacePanning = true;
controls.target.set(0.0, 0.0, 0.0);
controls.minDistance = 0.1;
controls.maxDistance = 1000;
controls.enableDamping = true;
// controls.rotateSpeed = 0.5;
// controls.dampingFactor = 0.1;
controls.enableZoom = false;
controls.enablePan = false;
controls.update();

const controls2 = new TrackballControls(camera, renderer.domElement);
controls2.noRotate = true;
controls2.target.set(0.0, 0.0, 0.0);
controls2.noPan = false;
controls2.noZoom = false;
controls2.zoomSpeed = 0.25;
// controls2.dynamicDampingFactor = 0.1;
// controls2.dummyDampingFactor = 0.15;
// controls2.smoothFactor = 0.25;
controls2.useDummyMouseWheel = true;
controls2.update();


// scene
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x000000);
const light = new THREE.DirectionalLight(0xffffff, Math.PI);
light.position.set(10.0, 10.0, 10.0);
scene.add(light);
// const axesHelper = new THREE.AxesHelper(1);
// scene.add(axesHelper);
// const gridHelper = new THREE.GridHelper(1000, 200, 0xdfdfdf, 0xdfefdf);
// scene.add(gridHelper);


const motions = [
  { name: 'Idle', url: './motions/ekza/idle.vrma' },
  { name: 'Walk', url: './motions/ekza/walk.vrma' }
];
let currentMotion = 0;
let vrControllers = null;
let gvrm;
let switchingAvatar = false;
let activeMotionName;
let stateAnim = 'play';

function updateStatusList() {
  document.getElementById('avatar-list').textContent = fileName;
  const list = document.getElementById('animation-list');
  list.replaceChildren();
  const names = new Set(motions.map(motion => motion.name));
  if (activeMotionName) names.add(activeMotionName);
  for (const name of names) {
    const item = document.createElement('div');
    item.className = 'status-item';
    item.classList.toggle('active', name === activeMotionName);
    item.textContent = name;
    list.appendChild(item);
  }
}

async function playMotion(url, name, format) {
  if (!gvrm?.isReady || gvrm.character.isLoading() || switchingAvatar) return false;
  await gvrm.changeFBX(url, format);
  activeMotionName = name;
  stateAnim = 'play';
  updateStatusList();
  return true;
}

async function advanceMotion() {
  const index = (currentMotion + 1) % motions.length;
  const motion = motions[index];
  if (await playMotion(motion.url, motion.name, 'vrma')) currentMotion = index;
}

function reportError(error) {
  const display = document.getElementById('error-display');
  const message = document.createElement('p');
  message.textContent = error.message || String(error);
  display.append(message);
  if (message.textContent.includes('[ErrorID 10]') && useGPU) {
    const retryURL = new URL(location.href);
    retryURL.searchParams.set('cpu', '');
    const retry = document.createElement('a');
    retry.href = retryURL.href;
    retry.textContent = 'Retry in CPU mode';
    display.append(retry);
  }
  display.style.visibility = 'visible';
}

const fpsc = new FPSCounter();

// Mobile detection and UI setup
// Check User-Agent for mobile devices
let isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
let panelsVisible = true;

function togglePanels() {
  panelsVisible = !panelsVisible;
  const modeButton = document.getElementById('mobile-mode-button');

  if (panelsVisible) {
    document.getElementById('command-list').style.display = 'block';
    document.getElementById('status-list').style.display = 'block';
    modeButton.textContent = 'Hide Panels';
  } else {
    document.getElementById('command-list').style.display = 'none';
    document.getElementById('status-list').style.display = 'none';
    modeButton.textContent = 'Show Panels';
  }
}

// Auto-hide panels on mobile devices
if (isMobile) {
  console.log('Mobile device detected');
  panelsVisible = false;
  document.getElementById('command-list').style.display = 'none';
  document.getElementById('status-list').style.display = 'none';
  document.getElementById('mobile-mode-button').textContent = 'Show Panels';
}

// Function to show control buttons after GVRM is loaded
function showControlButtons() {
  document.getElementById('bottom-left-buttons').style.display = 'flex';
  document.getElementById('mobile-controls').classList.add('visible');
}

// Toggle panels button handler
document.getElementById('mobile-mode-button').addEventListener('click', function() {
  togglePanels();
});

// Home button handler
document.getElementById('home-button').addEventListener('click', function() {
  location.reload();
});

// VR button handler
document.getElementById('vr-button').addEventListener('click', function() {
  // Setup VR with controller and interactive panels
  if (!vrControllers && gvrm) {
    vrControllers = setupVR(renderer, scene, camera, () => gvrm, () => advanceMotion().catch(reportError));
  }

  // Adjust character position for VR (avatar belly is at origin)
  // Move character to height 0.8 and 1m away from origin
  if (gvrm && gvrm.character && gvrm.character.currentVrm) {
    gvrm.character.currentVrm.scene.position.y = 0;
    gvrm.character.currentVrm.scene.position.z = -0.5;
  }

  // Create and click the VR button to start session
  const vrButton = VRButton.createButton(renderer);
  vrButton.click();
});


async function finishLoading() {
  if (panelsVisible) {
    document.getElementById('command-list').style.display = 'block';
    document.getElementById('status-list').style.display = 'block';
  }
  updateStatusList();
  showControlButtons();
  const motion = motions[currentMotion];
  await playMotion(motion.url, motion.name, 'vrma');
}

async function loadFirstAvatar() {
  try {
    if (gvrmPath) {
      fileName ??= gvrmPath.split('/').pop();
      gvrm = await GVRM.load(gvrmPath, scene, camera, renderer, fileName);
    } else if (gsPath) {
      if (!vrmPath) {
        vrmPath = await openBundledBaseVrm();
        localInputs.push(vrmPath);
      }
      const sourceName = gsFileName ?? new URL(gsPath, location.href).pathname.split('/').pop();
      const suffix = compactGvrm ? '.gvrm' : '-standard.gvrm';
      fileName = sourceName.replace(/\.ply$/i, '') + suffix;
      const result = await preprocess(vrmPath, gsPath, scene, camera, renderer, stage, useGPU, noBG, noCheck, fileName, savePly, null, { compactGvrm });
      if (!result) return;
      gvrm = result.gvrm;
      await result.promise2;
    }
    window.gvrm = gvrm;
    await finishLoading();
  } catch (error) {
    reportError(error);
  } finally {
    if (!gvrm?.isReady) document.getElementById('bottom-left-buttons').style.display = 'flex';
    for (const url of localInputs) URL.revokeObjectURL(url);
  }
}

void loadFirstAvatar();

window.addEventListener('resize', function (event) {
  if (size) return;
  width = window.innerWidth;
  height = window.innerHeight;
  // renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(width, height);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);
});


window.addEventListener('dragover', function (event) {
  event.preventDefault();
});

window.addEventListener('drop', async event => {
  event.preventDefault();
  const file = event.dataTransfer.files[0];
  if (!gvrm?.isReady || !file || !/\.(fbx|vrma)$/i.test(file.name)) return;
  const url = URL.createObjectURL(file);
  try {
    await playMotion(url, file.name, /\.vrma$/i.test(file.name) ? 'vrma' : 'fbx');
  } catch (error) {
    reportError(error);
  } finally {
    URL.revokeObjectURL(url);
  }
});

window.addEventListener('keydown', function (event) {
  if (!gvrm?.isReady) return;
  if (event.code === "Space" && gvrm.character.action) {
    if (stateAnim === "play") {
      gvrm.character.action.reset();
      gvrm.character.action.stop();
      stateAnim = "pause";
    } else {
      stateAnim = "play";
      if (gvrm.character.action) {
        gvrm.character.action.play();
      }
    }
  }
  if (event.code === "KeyV") {
    GVRMUtils.removePMC(scene, gvrm.pmc);
    gvrm.updatePMC();
    GVRMUtils.addPMC(scene, gvrm.pmc);
  }
  if (event.code === "KeyC") {
    GVRMUtils.visualizePMC(gvrm.pmc, null);
  }
  if (event.code === "KeyX") {
    GVRMUtils.visualizeVRM(gvrm.character, null);
  }
  if (event.code === "KeyZ") {
    GVRMUtils.visualizeBoneAxes(gvrm, null);
  }
});


const avatarInput = document.getElementById('switch-avatar-input');
const selectAvatar = () => {
  if (gvrm?.isReady && !switchingAvatar && !gvrm.character.isLoading()) avatarInput.click();
};
avatarInput.addEventListener('change', async () => {
  const file = avatarInput.files[0];
  avatarInput.value = '';
  if (!file || switchingAvatar || gvrm.character.isLoading()) return;
  switchingAvatar = true;
  const url = URL.createObjectURL(file);
  try {
    const next = await GVRM.load(url, scene, camera, renderer, file.name);
    const previous = gvrm;
    gvrm = next;
    window.gvrm = next;
    fileName = file.name;
    activeMotionName = undefined;
    await previous.remove(scene);
  } catch (error) {
    reportError(error);
    return;
  } finally {
    URL.revokeObjectURL(url);
    switchingAvatar = false;
  }
  await finishLoading().catch(reportError);
});

window.addEventListener('keydown', event => {
  if (!gvrm?.isReady || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.code === 'KeyG') selectAvatar();
  if (event.code === 'KeyA') void advanceMotion().catch(reportError);
  if (event.code === 'KeyP') {
    const mesh = gvrm.gs.splatMesh;
    mesh.setPointCloudModeEnabled(!mesh.pointCloudModeEnabled);
  }
});
document.getElementById('mobile-switch-avatar').addEventListener('click', selectAvatar);
document.getElementById('mobile-switch-animation').addEventListener('click', () => void advanceMotion().catch(reportError));

function animate() {
  if (!gvrm) return;

  gvrm.update();

  controls.update();
  controls2.update();

  // Update VR controller debug info
  if (vrControllers) {
    vrControllers.update();
  }

  renderer.render(scene, camera);

  fpsc.update();
}


renderer.setAnimationLoop(animate);
