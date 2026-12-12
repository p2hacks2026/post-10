// 画面と操作のつなぎ込み。処理そのものは各部品(pose / solve / avatar / export / record)にある。
import { PoseTracker, type ModelSize } from './pose/tracker';
import { HandTracker } from './hand/handTracker';
import { FaceTracker } from './face/faceTracker';
import { HandFaceCapture } from './pose/capture';
import { POSE_CONNECTIONS, LM } from './pose/landmarks';
import { footLock } from './solve/footLock';
import {
  SAMPLE_AVATAR_KEY,
  STICK_AVATAR_KEY,
  avatarKey,
  calibrateFrame,
  calibrateMotion,
  mergeStore,
  normalizeCalibration,
  normalizeStore,
  type AvatarCalibrationStore,
} from './avatar/calibration';
import {
  MotionPipeline,
  SMOOTH_PRESETS,
  blendSmoothedRange,
  computeCalibration,
  solveSequence,
  backFacingOf,
  DEFAULT_HIP_HEIGHT,
  type HandsBehindHeadState,
} from './solve/solver';
import { AvatarView } from './avatar/avatarView';
import { bake, type RootMode } from './export/resample';
import { exportVRMA } from './export/vrma';
import { exportBVH } from './export/bvh';
import { BACK_FACING, CUE_LABELS, cuesToCsv, facingCues, parseRanges, scoreCues, yawJumps, type CueName, type FacingCue } from './solve/facing';
import { drawFacingGraph } from './record/facingGraph';
import { checkSnapshotSize, opaqueBounds, snapshotLayout, type Size } from './avatar/snapshot';
import {
  ANIM_PRESETS,
  clipFrameTimes,
  clipRange,
  clipRunUpTimes,
  dropLoopEnd,
  KIND_DEFAULT_SIZE,
  KIND_EXT,
  KIND_FPS,
  KIND_LABEL,
  QUALITY_LABEL,
  kindName,
  bakeWithRunUp,
  estimateBytes,
  evenSize,
  formatBytes,
  frameCount,
  type AnimKind,
  type Quality,
} from './export/animation';
import { gifSink, videoSink, webmAlphaSupported, zipSink, type FrameSink } from './export/encoders';
import { MEMORY_LIMIT, canPickFile, fileOutput, memoryOutput, pickFile, type Output } from './export/output';
import { exportMixamoFBXBinary } from './export/fbx';
import { createProject, download, parseProject, timestampName } from './record/project';
import { analyzeVideo } from './record/videoAnalyzer';
import { analyzePhoto, PHOTO_SECONDS, PHOTO_WARN, stillFrames } from './record/photo';
import { PlaybackClock } from './record/playbackClock';
import type { Calibration, MotionFrame, RawFrame, SolverOptions } from './types';
import '@fontsource/zen-kaku-gothic-new/400.css';
import { segmented } from './ui/segmented';
import { cssColor, initTheme } from './ui/theme';
import { initTabs } from './ui/tabs';
import { spans } from './ui/layers';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- 画面の部品 ----------
const ui = {
  status: $('status'),
  stats: $('stats'),
  video: $<HTMLVideoElement>('video'),
  overlay: $<HTMLCanvasElement>('overlay'),
  countdown: $('countdown'),
  recBadge: $('recBadge'),
  recTime: $('recTime'),
  cameraHint: $('cameraHint'),
  avatarName: $('avatarName'),
  resetCamera: $<HTMLButtonElement>('resetCamera'),
  modeBadge: $('modeBadge'),
  cameraSelect: $<HTMLSelectElement>('cameraSelect'),
  cameraPower: $<HTMLInputElement>('cameraPower'),
  projectName: $('projectName'),
  startCamera: $<HTMLButtonElement>('startCamera'),
  stopCamera: $<HTMLButtonElement>('stopCamera'),
  modelSize: $<HTMLSelectElement>('modelSize'),
  fov: $<HTMLInputElement>('fov'),
  mirror: $<HTMLInputElement>('mirror'),
  fixHands: $<HTMLInputElement>('fixHands'),
  smoothing: $<HTMLInputElement>('smoothing'),
  smoothPreset: $<HTMLSelectElement>('smoothPreset'),
  smoothCustom: $('smoothCustom'),
  smoothMinCutoff: $<HTMLInputElement>('smoothMinCutoff'),
  smoothBeta: $<HTMLInputElement>('smoothBeta'),
  smoothZeroLag: $<HTMLInputElement>('smoothZeroLag'),
  smoothRangeOnly: $<HTMLInputElement>('smoothRangeOnly'),
  footLock: $<HTMLInputElement>('footLock'),
  footLockRangeOnly: $<HTMLInputElement>('footLockRangeOnly'),
  handsOn: $<HTMLInputElement>('handsOn'),
  faceOn: $<HTMLInputElement>('faceOn'),
  hfTiming: $('hfTiming'),
  hfNote: $('hfNote'),
  avatarCalib: $<HTMLInputElement>('avatarCalib'),
  calibYaw: $<HTMLInputElement>('calibYaw'),
  calibPitch: $<HTMLInputElement>('calibPitch'),
  calibRoll: $<HTMLInputElement>('calibRoll'),
  calibMove: $<HTMLInputElement>('calibMove'),
  calibDistance: $<HTMLInputElement>('calibDistance'),
  calibInfo: $('calibInfo'),
  record: $<HTMLButtonElement>('record'),
  playRange: $<HTMLButtonElement>('playRange'),
  pausePlayback: $<HTMLButtonElement>('pausePlayback'),
  playbackTime: $<HTMLOutputElement>('playbackTime'),
  backToLive: $<HTMLButtonElement>('backToLive'),
  timeline: $<HTMLCanvasElement>('timeline'),
  trimStart: $<HTMLInputElement>('trimStart'),
  trimEnd: $<HTMLInputElement>('trimEnd'),
  trimStartOut: $<HTMLOutputElement>('trimStartOut'),
  trimEndOut: $<HTMLOutputElement>('trimEndOut'),
  fps: $<HTMLSelectElement>('fps'),
  rootMode: $<HTMLSelectElement>('rootMode'),
  exportFBX: $<HTMLButtonElement>('exportFBX'),
  exportVRMA: $<HTMLButtonElement>('exportVRMA'),
  exportBVH: $<HTMLButtonElement>('exportBVH'),
  snapBox: $<HTMLDetailsElement>('snapBox'),
  snapPreset: $<HTMLSelectElement>('snapPreset'),
  snapCustom: $('snapCustom'),
  snapW: $<HTMLInputElement>('snapW'),
  snapH: $<HTMLInputElement>('snapH'),
  snapTransparent: $<HTMLInputElement>('snapTransparent'),
  snapBg: $<HTMLInputElement>('snapBg'),
  snapTrim: $<HTMLInputElement>('snapTrim'),
  snapMargin: $<HTMLInputElement>('snapMargin'),
  snapExport: $<HTMLButtonElement>('snapExport'),
  snapNote: $('snapNote'),
  animKind: $<HTMLSelectElement>('animKind'),
  animFps: $<HTMLSelectElement>('animFps'),
  animFpsLabel: $('animFpsLabel'),
  animQuality: $<HTMLSelectElement>('animQuality'),
  animQualityLabel: $('animQualityLabel'),
  animLoop: $<HTMLInputElement>('animLoop'),
  animLoopLabel: $('animLoopLabel'),
  snapBgLabel: $('snapBgLabel'),
  snapTrimRow: $('snapTrimRow'),
  animRow: $('animRow'),
  animProgress: $<HTMLProgressElement>('animProgress'),
  animText: $<HTMLOutputElement>('animText'),
  animCancel: $<HTMLButtonElement>('animCancel'),
  clipRangeRow: $('clipRangeRow'),
  clipStart: $<HTMLInputElement>('clipStart'),
  clipEnd: $<HTMLInputElement>('clipEnd'),
  backFacing: $<HTMLInputElement>('backFacing'),
  backNote: $('backNote'),
  facingRanges: $<HTMLInputElement>('facingRanges'),
  facingRun: $<HTMLButtonElement>('facingRun'),
  facingCsv: $<HTMLButtonElement>('facingCsv'),
  facingGraph: $<HTMLCanvasElement>('facingGraph'),
  facingStats: $('facingStats'),
  snapFrame: $('snapFrame'),
  saveProject: $<HTMLButtonElement>('saveProject'),
  fbxFile: $<HTMLInputElement>('fbxFile'),
  videoFile: $<HTMLInputElement>('videoFile'),
  videoFileButton: $('videoFileButton'),
  analyzeFps: $<HTMLSelectElement>('analyzeFps'),
  analyzeFpsCustom: $<HTMLInputElement>('analyzeFpsCustom'),
  videoCalib: $<HTMLInputElement>('videoCalib'),
  videoCalibTime: $<HTMLInputElement>('videoCalibTime'),
  videoDistance: $<HTMLInputElement>('videoDistance'),
  analyzeRow: $('analyzeRow'),
  analyzeProgress: $<HTMLProgressElement>('analyzeProgress'),
  analyzeText: $<HTMLOutputElement>('analyzeText'),
  photoFile: $<HTMLInputElement>('photoFile'),
  photoFileButton: $('photoFileButton'),
  photoSeconds: $<HTMLInputElement>('photoSeconds'),
  photoBack: $<HTMLInputElement>('photoBack'),
};

// 連結ボタン。select は隠して残し、コードから value・disabled を書き換えたら refresh() で映す
const seg = {
  modelSize: segmented(ui.modelSize),
  smoothPreset: segmented(ui.smoothPreset),
  fps: segmented(ui.fps),
  rootMode: segmented(ui.rootMode),
  animKind: segmented(ui.animKind),
};

function setStatus(text: string, error = false) {
  ui.status.textContent = text;
  ui.status.classList.toggle('error', error);
  if (error) console.error(text);
}

// ---------- 状態 ----------
const avatar = new AvatarView($<HTMLCanvasElement>('avatarCanvas'));
let tracker: PoseTracker | null = null;
let trackerLoading: Promise<void> | null = null;
let source: 'none' | 'camera' = 'none';
/** 動画の解析中(中止用) */
let analyzing: AbortController | null = null;
let stream: MediaStream | null = null;

const options: SolverOptions = {
  horizontalFov: 60,
  mirror: false,
  fixHandsBehindHead: true,
  smoothing: true,
  smoothPreset: 'mid',
  smoothMinCutoff: SMOOTH_PRESETS.mid.minCutoff,
  smoothBeta: SMOOTH_PRESETS.mid.beta,
  smoothZeroLag: false,
  smoothRangeOnly: false,
  footLock: false,
  footLockRangeOnly: false,
  hands: false,
  face: false,
};
let pipeline = new MotionPipeline({ ...options });
let calibration: Calibration | null = null;

type Mode = 'live' | 'playback' | 'clip';
let mode: Mode = 'live';
// 範囲の再生の時間(一時停止・シーク)。ファイルの再生はミキサーの timeScale で止める
const clock = new PlaybackClock();

// 録画(F7)
let recState: 'idle' | 'countdown' | 'recording' = 'idle';
let recStartT = 0;
let recording: RawFrame[] = [];
// 録画済みデータ(書き出しの元)
let recorded: RawFrame[] = [];
let recordedCalib: Calibration | null = null;
let recordedOptions: SolverOptions = { ...options };
let solvedCache: MotionFrame[] | null = null;
/** 「選択範囲だけに適用」用の、平滑化なしの結果と、範囲ごとに混ぜた結果(範囲が同じなら使い回す) */
let plainCache: MotionFrame[] | null = null;
let blendCache: { start: number; end: number; frames: MotionFrame[] } | null = null;
/** フットロック後の結果。元になった結果(base)と In Place かどうかが同じなら使い回す。範囲のみの混ぜ合わせも範囲ごとに持つ */
let lockCache: { base: MotionFrame[]; inPlace: boolean; locked: MotionFrame[]; blend: { start: number; end: number; frames: MotionFrame[] } | null } | null = null;

/** アバターの校正(ON/OFF は全体で 1 つ、値はアバターごと)。OFF のときは、モーションをそのままアバターに渡す */
let avatarCalib: AvatarCalibrationStore = { enabled: false, byAvatar: {} };
let avatarId = STICK_AVATAR_KEY;
const currentCalib = () => normalizeCalibration(avatarCalib.byAvatar[avatarId]);
/** ライブ・解析中のプレビュー用(足の固定はフレーム列が要るので、範囲の再生だけ) */
function showOnAvatar(m: MotionFrame) {
  if (exporting) return; // アニメーションの書き出し中は、書き出しが姿勢を決める
  avatar.applyMotion(avatarCalib.enabled ? calibrateFrame(m, currentCalib(), avatar.motionHipHeight) : m);
}

// キャリブレーション
/** アニメーションの書き出し中(中止用)。ライブ・再生が姿勢を書き換えないようにする */
let exporting: AbortController | null = null;

let calibState: 'idle' | 'countdown' | 'collecting' = 'idle';
let calibFrames: RawFrame[] = [];
let calibStartT = 0;
const CALIB_SECONDS = 1.5;

let lastRaw: RawFrame | null = null;
let lastMotion: MotionFrame | null = null;

function setMode(m: Mode) {
  const wasClip = mode === 'clip';
  mode = m;
  if (m === 'clip') resetClipRange(); // 新しく読み込んだクリップの範囲は、既定でクリップ全体
  if (m === 'clip' || wasClip) updateSnapUi(); // 書き出し欄の範囲の入力を、クリップの秒 ⇄ 録画データの範囲に切り替える
  ui.backToLive.disabled = m === 'live';
  if (m === 'live') {
    avatar.stopClip();
    clock.resume(); // 一時停止のまま「ライブに戻る」しても、次の再生が止まったまま始まらないように
    avatar.setHipHeight(calibration?.hipHeight ?? DEFAULT_HIP_HEIGHT);
    pipeline.reset();
  }
  refreshPlaybackUi();
}

// ---------- 一時停止 ----------
/** プレビューの状態のバッジ。ライブ(録画中は REC)・再生(範囲もファイルも)・一時停止の 4 つだけを短く出す */
function modeLabel(paused: boolean): string {
  if (mode === 'live') return recState === 'recording' ? '● REC' : '● LIVE';
  return paused ? '❚❚ 停止' : '▶ 再生';
}

const isPaused = () => (mode === 'playback' ? clock.paused : mode === 'clip' && avatar.paused);

function togglePause() {
  if (mode === 'playback') clock.toggle();
  else if (mode === 'clip') avatar.setPaused(!avatar.paused);
  refreshPlaybackUi();
}

/** 一時停止を解除して表示も戻す(新しい再生を始めるとき、アバターを読み込み直したとき) */
function resetPause() {
  clock.resume();
  avatar.setPaused(false);
  refreshPlaybackUi();
}

function setText(el: HTMLElement, text: string) {
  if (el.textContent !== text) el.textContent = text;
}

function refreshPlaybackUi() {
  const paused = isPaused();
  setText(ui.modeBadge, modeLabel(paused));
  ui.pausePlayback.disabled = mode === 'live';
  // ボタンはいつも ❚❚。押されている(一時停止中)かは aria-pressed と色で出す(▶ が範囲の再生と 2 つ並ばないように)
  ui.pausePlayback.setAttribute('aria-pressed', String(paused));
  const [t, d] = mode === 'playback' && range ? [Math.min(clock.time, range.dur), range.dur] : mode === 'clip' ? [avatar.clipTime, avatar.clipDuration] : [0, 0];
  setText(ui.playbackTime, mode === 'live' ? '' : `${t.toFixed(2)} / ${d.toFixed(2)} 秒`);
}
// クリップの位置はミキサーの中で進むので、表示は一定間隔で読み直す
setInterval(refreshPlaybackUi, 100);

// ---------- 入力(F1) ----------
const nowT = () => performance.now() / 1000;

async function ensureTracker() {
  const size = ui.modelSize.value as ModelSize;
  if (tracker && tracker.size === size) return;
  if (trackerLoading) return trackerLoading;
  trackerLoading = (async () => {
    setStatus(`姿勢推定モデル(${size})を読み込み中…`);
    try {
      tracker?.close();
      tracker = null;
      tracker = await PoseTracker.create(size);
      setStatus(`姿勢推定の準備ができました(${size} / ${tracker.delegate})`);
    } catch (e) {
      setStatus(`姿勢推定モデルを読み込めませんでした: ${(e as Error).message}`, true);
    } finally {
      trackerLoading = null;
    }
  })();
  return trackerLoading;
}

// ---------- 手・顔の推定(オンのときだけ読み込む。体の推定とは別のモジュール) ----------
let handFace: HandFaceCapture | null = null;
let handFaceLoading: Promise<void> | null = null;
/** 体・手・顔の 1 コマあたりの処理時間(ms)。体は指数移動平均 */
let poseMs: number | null = null;
const notePoseMs = (ms: number) => (poseMs = poseMs === null ? ms : poseMs * 0.9 + ms * 0.1);

/** オンになっている手・顔のモデルを読み込む(写真は want で両方を指定する)。読み込めなかった側はオフに戻す */
async function ensureHandFace(want = { hands: options.hands === true, face: options.face === true }) {
  const needHands = want.hands && !handFace?.hands;
  const needFace = want.face && !handFace?.face;
  if (!needHands && !needFace) return;
  if (handFaceLoading) return handFaceLoading;
  handFaceLoading = (async () => {
    setStatus('手・顔の推定モデルを読み込み中…(初回は数秒かかります)');
    handFace ??= new HandFaceCapture(null, null);
    const failed: string[] = [];
    if (needHands) handFace.hands = await HandTracker.create().catch((e) => (failed.push(`手: ${(e as Error).message}`), null));
    if (needFace) handFace.face = await FaceTracker.create().catch((e) => (failed.push(`顔: ${(e as Error).message}`), null));
    if (failed.length) {
      // スイッチがオンなのに読み込めなかった側だけオフに戻す(写真のためにオフのまま読み込んだときは、何も変えない)
      const patch = { hands: options.hands === true && !!handFace.hands, face: options.face === true && !!handFace.face };
      if (patch.hands !== (options.hands === true) || patch.face !== (options.face === true)) applyCorrection(patch);
      setStatus(`手・顔の推定モデルを読み込めませんでした(${failed.join(' / ')})`, true);
    } else {
      setStatus(`手・顔の推定の準備ができました(${[handFace.hands && `手 ${handFace.hands.delegate}`, handFace.face && `顔 ${handFace.face.delegate}`].filter(Boolean).join(' / ')})`);
    }
  })().finally(() => (handFaceLoading = null));
  return handFaceLoading;
}

/** 手・顔の推定を足す範囲(コマごと)。ライブは、両方オンなら手と顔を交互のコマに回す(それぞれ 2 コマに 1 回)。片方だけなら毎コマ */
let liveIndex = 0;
function liveWant() {
  const h = options.hands === true && !!handFace?.hands;
  const f = options.face === true && !!handFace?.face;
  liveIndex++;
  const both = h && f;
  return { hands: h && (!both || liveIndex % 2 === 0), face: f && (!both || liveIndex % 2 === 1) };
}

function updateHandFaceTiming() {
  const ms = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toFixed(1));
  setText(ui.hfTiming, `体 ${ms(poseMs)} · 手 ${ms(handFace?.timing.hand)} · 顔 ${ms(handFace?.timing.face)} ms`);
}
setInterval(updateHandFaceTiming, 500);

function stopStream() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

async function listCameras() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const current = ui.cameraSelect.value;
  ui.cameraSelect.innerHTML = '<option value="">カメラ(既定)</option>';
  devices
    .filter((d) => d.kind === 'videoinput')
    .forEach((d, i) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `カメラ ${i + 1}`;
      ui.cameraSelect.append(opt);
    });
  ui.cameraSelect.value = current;
}

// 開始・停止のたびに増やす。開始の途中で停止が押されたとき、遅れて届いた結果を捨てるために使う
let cameraGen = 0;
// 停止だけで増やす。録画・キャリブレーションのカウントダウン中に停止されたことを、待ち終わった後に知るために使う
let stopGen = 0;

async function startCamera() {
  const gen = ++cameraGen;
  ui.startCamera.disabled = true; // 開始中の二重押しを防ぐ
  try {
    stopStream();
    const deviceId = ui.cameraSelect.value;
    const s = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
    });
    if (gen !== cameraGen) return s.getTracks().forEach((t) => t.stop()); // 待っている間に停止された
    stream = s;
    ui.video.removeAttribute('src');
    ui.video.srcObject = stream;
    ui.video.loop = false;
    await ui.video.play();
    if (gen !== cameraGen) return;
    source = 'camera';
    ui.stopCamera.disabled = false;
    ui.cameraHint.hidden = true;
    void listCameras();
    await ensureTracker();
    if (gen !== cameraGen) return;
    startLoop();
  } catch (e) {
    if (gen !== cameraGen) return; // 停止で中断されただけ
    releaseCamera();
    setStatus(`カメラを開始できませんでした: ${(e as Error).message}`, true);
  } finally {
    if (gen === cameraGen) ui.startCamera.disabled = false;
  }
}

/** カメラを手放して画面を初期状態に戻す。録画データとキャリブレーション値は触らない */
function releaseCamera() {
  stopLoop(); // 止めないと、次に開始したとき古い予約と新しい予約でループが二重に回る
  stopStream();
  ui.video.srcObject = null;
  source = 'none';
  lastRaw = null;
  lastMotion = null;
  ui.stopCamera.disabled = true;
  ui.startCamera.disabled = false;
  ui.cameraPower.checked = false; // 停止・開始の失敗・解析の開始など、カメラを手放したら電源スイッチも OFF に戻す
  ui.stats.textContent = '';
  // 解析中は左の画面を解析中のコマの表示に使っているので、触らない
  if (analyzing) return;
  const c = ui.overlay;
  const g = c.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, c.width, c.height);
  ui.cameraHint.hidden = false;
}

function stopCamera() {
  cameraGen++;
  stopGen++;
  // 録画中なら、ここまでの録画を残す。カウントダウン中なら録画を始めない
  const wasRecording = recState === 'recording';
  if (wasRecording) stopRecording();
  else {
    recState = 'idle';
    ui.countdown.hidden = true;
  }
  // 計測は続けられないのでやめる。完了済みのキャリブレーション値は残す
  const abortedCalib = calibState !== 'idle';
  calibState = 'idle';
  releaseCamera();
  if (abortedCalib) setStatus('カメラを停止したので、キャリブレーションを中止しました');
  else if (!wasRecording) setStatus('カメラを停止しました');
}

// ---------- メインループ ----------
let loopRunning = false;
let frameHandle = 0;
let fpsCount = 0;
let fpsTime = performance.now();
let trackFps = 0;

type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

function startLoop() {
  if (loopRunning) return;
  loopRunning = true;
  scheduleNext();
}

function stopLoop() {
  loopRunning = false;
  const v = ui.video as FrameVideo;
  if (v.cancelVideoFrameCallback) v.cancelVideoFrameCallback(frameHandle);
  else cancelAnimationFrame(frameHandle);
}

function scheduleNext() {
  const v = ui.video as FrameVideo;
  // 動画の新しいフレームごとに 1 回だけ推定する(なければ描画のたび)
  frameHandle = v.requestVideoFrameCallback ? v.requestVideoFrameCallback(onVideoFrame) : requestAnimationFrame(onVideoFrame);
}

function onVideoFrame() {
  try {
    processFrame();
  } catch (e) {
    console.error(e);
  }
  if (loopRunning) scheduleNext();
}

function processFrame() {
  if (analyzing) return; // 解析中は左の画面を解析中のコマの表示に使う
  if (source === 'none' || !tracker || ui.video.readyState < 2) {
    drawOverlay(null);
    return;
  }
  const t = nowT();
  const t0 = performance.now();
  const raw = tracker.detect(ui.video, t);
  notePoseMs(performance.now() - t0);
  lastRaw = raw;
  // 手・顔(オンのときだけ)。体の推定の結果から切り出して推定し、同じコマに足す
  if (raw && (options.hands || options.face) && mode === 'live') {
    if (!handFace?.hands && options.hands) void ensureHandFace();
    else if (!handFace?.face && options.face) void ensureHandFace();
    if (handFace) handFace.run(raw, ui.video, liveWant());
  }

  fpsCount++;
  const now = performance.now();
  if (now - fpsTime > 1000) {
    trackFps = (fpsCount * 1000) / (now - fpsTime);
    fpsCount = 0;
    fpsTime = now;
  }

  if (!raw) {
    drawOverlay(null);
    updateStats();
    return;
  }

  if (calibState === 'collecting') {
    calibFrames.push(raw);
    if (t - calibStartT >= CALIB_SECONDS) finishCalibration();
  }
  if (recState === 'recording') {
    recording.push({ ...raw, t: t - recStartT });
    ui.recTime.textContent = (t - recStartT).toFixed(1);
  }
  if (mode === 'live') {
    lastMotion = pipeline.process(raw, calibration);
    showOnAvatar(lastMotion);
  }
  // 補正中の前腕を色分けするので、描くのは当てはめの後
  drawOverlay(raw, ui.video, mode === 'live' ? handsFixedOnScreen(pipeline) : undefined);
  updateStats();
}

function updateStats() {
  const parts = [`推定 ${trackFps.toFixed(0)} fps`];
  if (tracker) parts.push(tracker.delegate);
  if (!lastRaw) parts.push('人物が見つかりません');
  else if (lastMotion && calibration) {
    const [x, , z] = lastMotion.hipsPosition;
    parts.push(`左右 ${x >= 0 ? '+' : ''}${x.toFixed(2)} m`, `前後 ${z >= 0 ? '+' : ''}${z.toFixed(2)} m`);
  }
  if (lastMotion) parts.push(`信頼度 ${(lastMotion.confidence * 100).toFixed(0)}%`);
  ui.stats.textContent = parts.join(' · ');
}

/** 補正中の手を、画面に映っている左右(鏡写しのときは入れ替わっている)で返す */
function handsFixedOnScreen(p: MotionPipeline): HandsBehindHeadState {
  const { left, right } = p.handsBehindHead;
  return p.options.mirror ? { left: right, right: left } : { left, right };
}

function drawOverlay(raw: RawFrame | null, v: HTMLVideoElement | ImageBitmap = ui.video, fixed?: HandsBehindHeadState) {
  const c = ui.overlay;
  // 写真(ImageBitmap)は videoWidth を持たないので、width / height を使う
  const [w, h] = v instanceof HTMLVideoElement ? [v.videoWidth, v.videoHeight] : [v.width, v.height];
  if (!w) return;
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  const g = c.getContext('2d')!;
  g.drawImage(v, 0, 0, c.width, c.height);
  if (!raw) return;
  const P = (i: number) => [raw.image[i].x * c.width, raw.image[i].y * c.height] as const;
  const vis = (i: number) => (raw.image[i].visibility ?? 1) > 0.35;
  g.lineWidth = Math.max(2, c.width / 400);
  for (const [a, b] of POSE_CONNECTIONS) {
    if (!vis(a) || !vis(b)) continue;
    // 左半身 = 橙、右半身 = 水色(本人から見た左右)
    const left = [a, b].some((i) => i % 2 === 1 && i >= 11);
    g.strokeStyle = left ? '#e8b04b' : '#5ec8f2';
    // 頭の後ろの手を補正している前腕は赤紫(手首の奥行きを推定ではなく補正で決めている印)
    if (fixed && ((fixed.left && a === LM.leftElbow && b === LM.leftWrist) || (fixed.right && a === LM.rightElbow && b === LM.rightWrist))) g.strokeStyle = '#d6409f';
    g.beginPath();
    g.moveTo(...P(a));
    g.lineTo(...P(b));
    g.stroke();
  }
  g.fillStyle = '#fff';
  for (let i = 11; i < 33; i++) {
    if (!vis(i)) continue;
    const [x, y] = P(i);
    g.beginPath();
    g.arc(x, y, g.lineWidth * 1.5, 0, Math.PI * 2);
    g.fill();
  }
  // 奥行き推定に使う胴体の線
  const sh = [(P(LM.leftShoulder)[0] + P(LM.rightShoulder)[0]) / 2, (P(LM.leftShoulder)[1] + P(LM.rightShoulder)[1]) / 2] as const;
  const hp = [(P(LM.leftHip)[0] + P(LM.rightHip)[0]) / 2, (P(LM.leftHip)[1] + P(LM.rightHip)[1]) / 2] as const;
  g.setLineDash([6, 6]);
  g.strokeStyle = '#ffffffaa';
  g.beginPath();
  g.moveTo(...sh);
  g.lineTo(...hp);
  g.stroke();
  g.setLineDash([]);
}

// ---------- カウントダウン ----------
async function countdown(seconds: number) {
  ui.countdown.hidden = false;
  for (let s = seconds; s > 0; s--) {
    ui.countdown.textContent = String(s);
    await new Promise((r) => setTimeout(r, 1000));
  }
  ui.countdown.hidden = true;
}

// ---------- キャリブレーション ----------
async function startCalibration() {
  if (source === 'none' || !tracker) return setStatus('先にカメラを開始してください(動画は「動画を選んで解析」から)', true);
  if (calibState !== 'idle' || recState !== 'idle') return;
  calibState = 'countdown';
  setStatus(`${ui.calibDistance.value} m の位置で、全身を映して正面を向いて立ってください`);
  const gen = stopGen;
  await countdown(3);
  if (gen !== stopGen) return; // 待っている間にカメラが止められた(状態は停止側で戻してある)
  calibFrames = [];
  calibStartT = nowT();
  calibState = 'collecting';
  setStatus('計測中… そのまま動かないでください');
}

/** 足首まで映っているか(キャリブレーションには全身が必要) */
function fullBodyVisible(frames: RawFrame[]) {
  const ankles =
    frames.reduce((s, f) => s + ((f.image[LM.leftAnkle].visibility ?? 0) + (f.image[LM.rightAnkle].visibility ?? 0)) / 2, 0) /
    Math.max(1, frames.length);
  return ankles >= 0.5;
}

function finishCalibration() {
  calibState = 'idle';
  if (calibFrames.length < 5 || !fullBodyVisible(calibFrames)) {
    setStatus('全身(足首まで)が映っていないため、キャリブレーションできませんでした。カメラから離れてやり直してください', true);
    return;
  }
  const distance = Number(ui.calibDistance.value) || 2;
  calibration = computeCalibration(calibFrames, distance, { ...options });
  pipeline.reset();
  avatar.setHipHeight(calibration.hipHeight);
  ui.calibInfo.textContent = `完了: 距離 ${distance.toFixed(1)} m・胴体 ${calibration.torsoPixels.toFixed(0)} px・腰の高さ ${calibration.hipHeight.toFixed(2)} m(画角や鏡写しを変えたらやり直してください)`;
  setStatus('キャリブレーションしました。前後左右の移動が記録されます');
}

function clearCalibration(reason: string) {
  if (!calibration) return;
  calibration = null;
  avatar.setHipHeight(DEFAULT_HIP_HEIGHT);
  ui.calibInfo.textContent = `未実施(${reason}ので解除しました): 前後の移動は記録されません。`;
}

// ---------- 録画(F7)と範囲指定(F8) ----------
async function toggleRecording() {
  if (recState === 'recording') return stopRecording();
  if (recState === 'countdown' || analyzing) return;
  if (calibState !== 'idle') return setStatus('キャリブレーションが終わってから録画してください', true);
  if (source === 'none' || !tracker) return setStatus('先にカメラを開始してください(動画は「動画を選んで解析」から)', true);
  if (mode !== 'live') setMode('live');
  recState = 'countdown';
  const gen = stopGen;
  await countdown(3);
  if (gen !== stopGen) return; // 待っている間にカメラが止められたので、録画は始めない
  recording = [];
  recStartT = nowT();
  recordedCalib = calibration;
  recordedOptions = { ...options };
  recState = 'recording';
  ui.record.classList.add('active');
  ui.record.textContent = '■';
  ui.record.setAttribute('aria-label', '録画を停止');
  ui.record.title = '録画を停止(Space)';
  ui.recBadge.hidden = false;
  refreshPlaybackUi(); // バッジを ● REC に
  setStatus(calibration ? '録画中' : '録画中(キャリブレーションしていないので、前後左右の移動は記録されません)');
}

function stopRecording() {
  recState = 'idle';
  ui.record.classList.remove('active');
  ui.record.textContent = '●';
  ui.record.setAttribute('aria-label', '録画');
  ui.record.title = '録画(Space)';
  ui.recBadge.hidden = true;
  refreshPlaybackUi();
  if (recording.length < 5) {
    setStatus('録画が短すぎるか、人物が映っていませんでした', true);
    return;
  }
  setRecorded(recording, recordedCalib, recordedOptions, null);
  setStatus(`${recording.length} フレーム(${recording.at(-1)!.t.toFixed(1)} 秒)を録画しました。範囲を決めて書き出せます`);
}

function setRecorded(frames: RawFrame[], calib: Calibration | null, opts: SolverOptions, trim: { start: number; end: number } | null) {
  recorded = frames;
  recordedCalib = calib;
  recordedOptions = opts;
  clearSolved();
  facingCache = null;
  ui.facingGraph.hidden = true;
  ui.facingStats.textContent = '';
  ui.facingRun.disabled = ui.facingCsv.disabled = false;
  // 開いたプロジェクトの設定(値がなければ、補正あり・平滑化あり・中・遅れなしオフ・範囲のみオフ)に、
  // 補正の欄とライブの当てはめも合わせる
  const before = JSON.stringify(correctionOf(options));
  const c = correctionOf(opts);
  // 写真のクリップは手・顔ありで記録するが、手・顔のスイッチはライブの推定も決めるので、読み込む前のままにする
  if (opts.still) Object.assign(c, { hands: options.hands === true, face: options.face === true });
  Object.assign(options, c);
  updateCorrectionUi();
  if (JSON.stringify(correctionOf(options)) !== before) pipeline = new MotionPipeline({ ...options });
  const dur = frames.at(-1)!.t;
  for (const el of [ui.trimStart, ui.trimEnd]) {
    el.max = dur.toFixed(2);
    el.disabled = false;
  }
  ui.trimStart.value = String(trim?.start ?? 0);
  ui.trimEnd.value = String(trim?.end ?? dur);
  // 写真のクリップ(開いたプロジェクトも)なら、長さと向きを写真の欄に映す
  if (opts.still) {
    ui.photoSeconds.value = String(Number(dur.toFixed(2)));
    ui.photoBack.checked = opts.still.back;
  }
  for (const b of [ui.playRange, ui.exportFBX, ui.exportVRMA, ui.exportBVH, ui.saveProject]) b.disabled = false;
  onTrimInput();
}

function clearSolved() {
  solvedCache = plainCache = blendCache = lockCache = null;
}

/** 平滑化までの結果(「選択範囲だけに平滑化」もここ) */
function smoothedFrames(): MotionFrame[] {
  if (!solvedCache) solvedCache = solveSequence(recorded, recordedCalib, recordedOptions);
  if (!recordedOptions.smoothRangeOnly || recordedOptions.smoothing === false) return solvedCache;
  // 範囲だけに平滑化: 「なし」の結果も作り、範囲の内側は「あり」・外側は「なし」にして境目だけ混ぜる
  const { start, end } = trimRange();
  if (blendCache?.start === start && blendCache.end === end) return blendCache.frames;
  plainCache ??= solveSequence(recorded, recordedCalib, { ...recordedOptions, smoothing: false });
  blendCache = { start, end, frames: blendSmoothedRange(solvedCache, plainCache, start, end) };
  return blendCache.frames;
}

/**
 * 書き出し・範囲の再生に使う結果: 平滑化 → フットロック。フットロックは、書き出しと同じ移動の扱い
 * (In Place かどうか)で計算する。「選択範囲だけに適用」は、範囲の内側だけフットロック後、外側は前の段の結果にして境目を混ぜる
 */
function solved(): MotionFrame[] {
  const base = smoothedFrames();
  if (!recordedOptions.footLock) return base;
  const inPlace = ui.rootMode.value === 'inplace';
  if (lockCache?.base !== base || lockCache.inPlace !== inPlace) {
    const locked = footLock(base, { hipHeight: recordedCalib?.hipHeight ?? DEFAULT_HIP_HEIGHT, calibrated: recordedCalib !== null, inPlace });
    lockCache = { base, inPlace, locked, blend: null };
  }
  if (!recordedOptions.footLockRangeOnly) return lockCache.locked;
  const { start, end } = trimRange();
  if (lockCache.blend?.start !== start || lockCache.blend.end !== end) {
    lockCache.blend = { start, end, frames: blendSmoothedRange(lockCache.locked, base, start, end) };
  }
  return lockCache.blend.frames;
}

function trimRange() {
  let start = Number(ui.trimStart.value);
  let end = Number(ui.trimEnd.value);
  if (end < start) [start, end] = [end, start];
  return { start, end };
}

function onTrimInput() {
  const { start, end } = trimRange();
  ui.trimStartOut.textContent = start.toFixed(2);
  ui.trimEndOut.textContent = end.toFixed(2);
  drawTimeline();
  updateSnapUi(); // 動画のコマ数・サイズの目安が範囲で変わる
}

let playhead: number | null = null;

// タイムラインの寸法(style.css の --ruler・--row と同じ。左のレイヤー名の行と高さを合わせる)
const RULER_H = 20;
const ROW_H = 24;
const TL_COLORS = ['--c1', '--c2', '--c3', '--c4', '--c5', '--ink', '--muted', '--line', '--grid', '--panel'] as const;
/** タイムラインに使うテーマの色(テーマを変えたときに読み直す) */
let tlColor: Record<(typeof TL_COLORS)[number], string> | null = null;
/** インスペクタで開いているタブ(tabs.ts が知らせる) */
let inspectorTab = '';

/**
 * なぜ: 録画・解析済みのデータを、レイヤー(体・手 L・手 R・顔・後ろ向き・ルート)ごとに「データのあるコマの区間」の帯で見せ、
 * 範囲(イン〜アウト)と再生位置を重ねるため。体の行には推定の信頼度の線も描く(低いところは推定が怪しい。点線は 50%)
 */
function drawTimeline() {
  const c = ui.timeline;
  const dpr = devicePixelRatio;
  const w = (c.width = Math.round(c.clientWidth * dpr));
  const h = (c.height = Math.round(c.clientHeight * dpr));
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, w, h);
  const k = tlColor;
  if (!k) return;
  const R = RULER_H * dpr;
  const H = ROW_H * dpr;
  // 行の区切り
  g.fillStyle = k['--line'];
  for (let i = 0; i <= 6; i++) g.fillRect(0, R + i * H - dpr, w, dpr);
  const dur = recorded.at(-1)?.t ?? 0;
  if (dur <= 0) return;
  const X = (t: number) => (t / dur) * w;
  // ルーラー: ラベルが 48px 以上離れる間隔で秒の目盛り
  const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => X(s) >= 48 * dpr) ?? 600;
  g.font = `${9.5 * dpr}px 'Zen Kaku Gothic New', sans-serif`;
  for (let i = 0; i * step <= dur + 1e-9; i++) {
    const x = Math.round(X(i * step));
    g.fillStyle = k['--grid'];
    g.fillRect(x, 0, dpr, R);
    g.fillStyle = k['--muted'];
    g.fillText(step < 1 ? (i * step).toFixed(1) : String(i * step), x + 3 * dpr, 12 * dpr);
  }
  // レイヤーの帯
  const times = recorded.map((f) => f.t);
  const band = (row: number, color: string, list: [number, number][]) => {
    g.fillStyle = color;
    for (const [a, b] of list) g.fillRect(X(a), R + row * H + 5 * dpr, Math.max(dpr, X(b) - X(a)), H - 11 * dpr);
  };
  band(0, k['--c1'], spans(times, (i) => recorded[i].world.length > 0));
  band(1, k['--c3'], spans(times, (i) => recorded[i].hands?.left !== undefined));
  band(2, k['--c3'], spans(times, (i) => recorded[i].hands?.right !== undefined));
  band(3, k['--c2'], spans(times, (i) => recorded[i].face !== undefined));
  if (recordedOptions.still) {
    if (recordedOptions.still.back) band(4, k['--c5'], [[times[0], dur]]);
  } else if (recordedOptions.backFacing === true) band(4, k['--c5'], backInfo().ranges.map(([a, b]): [number, number] => [a, Math.min(b, dur)]));
  if (recordedCalib) band(5, k['--c4'], [[times[0], dur]]); // キャリブレーション(カメラ)か「移動も記録」(動画)をしたデータだけ、腰が移動する
  // 体の行に信頼度の線
  const frames = solved();
  const top = R + 3 * dpr;
  const Y = (v: number) => R + H - 4 * dpr - v * (H - 7 * dpr);
  g.strokeStyle = k['--ink'];
  g.lineWidth = dpr;
  g.globalAlpha = 0.75;
  g.beginPath();
  frames.forEach((f, i) => (i === 0 ? g.moveTo(X(f.t), Y(f.confidence)) : g.lineTo(X(f.t), Y(f.confidence))));
  g.stroke();
  g.globalAlpha = 0.35;
  g.setLineDash([3 * dpr, 3 * dpr]);
  g.beginPath();
  g.moveTo(0, Y(0.5));
  g.lineTo(w, Y(0.5));
  g.stroke();
  g.setLineDash([]);
  // 範囲外を暗くし、イン〜アウトをルーラーの下端に帯で描く
  const { start, end } = trimRange();
  g.globalAlpha = 0.6;
  g.fillStyle = k['--panel'];
  g.fillRect(0, top - 3 * dpr, X(start), h);
  g.fillRect(X(end), top - 3 * dpr, w - X(end), h);
  g.globalAlpha = 1;
  g.fillStyle = k['--c4'];
  g.fillRect(X(start), R - 6 * dpr, X(end) - X(start), 5 * dpr);
  g.fillRect(X(start), R, dpr, h - R);
  g.fillRect(X(end) - dpr, R, dpr, h - R);
  // 再生位置
  if (playhead !== null) {
    const x = X(playhead);
    g.fillStyle = k['--c5'];
    g.fillRect(x - dpr / 2, 0, dpr, h);
    g.beginPath();
    g.moveTo(x - 5 * dpr, 0);
    g.lineTo(x + 5 * dpr, 0);
    g.lineTo(x, 7 * dpr);
    g.fill();
  }
}

// 範囲の再生(書き出し時と同じ計算で確認する)
let playToken = 0;
const RANGE_FPS = 60;
let range: { baked: MotionFrame[]; start: number; dur: number } | null = null;
let renderedAt = -1;

/** 時計の位置の姿勢を出す。位置が変わっていなければ(一時停止中)何もしない */
function renderRange() {
  if (!range || exporting) return;
  const t = clock.time;
  if (t === renderedAt) return;
  renderedAt = t;
  avatar.applyMotion(range.baked[Math.min(range.baked.length - 1, Math.floor(t * RANGE_FPS))]);
  playhead = range.start + Math.min(t, range.dur);
  drawTimeline();
}

function playRange() {
  const { start, end } = trimRange();
  const rootMode = ui.rootMode.value as RootMode;
  const plain = bake(solved(), { fps: RANGE_FPS, rootMode, start, end });
  // アバターに合わせて校正(OFF なら plain のまま)。接地中の足の固定はフレーム列が要るので、ここで全フレーム分を計算する
  const baked = calibrateMotion(plain, avatar.body, avatarCalib.enabled ? currentCalib() : null, {
    motionHipHeight: recordedCalib?.hipHeight ?? DEFAULT_HIP_HEIGHT,
    inPlace: rootMode === 'inplace',
  });
  if (baked.length < 2) return setStatus('範囲が短すぎます', true);
  setMode('playback');
  avatar.setHipHeight(recordedCalib?.hipHeight ?? DEFAULT_HIP_HEIGHT);
  const token = ++playToken;
  const dur = baked.at(-1)!.t;
  range = { baked, start, dur };
  renderedAt = -1;
  clock.start(dur + 1 / RANGE_FPS); // start で一時停止も解除される
  refreshPlaybackUi();
  const step = () => {
    if (token !== playToken) return; // 新しい再生に引き継がれた
    if (mode !== 'playback') {
      playhead = null;
      range = null;
      drawTimeline();
      return;
    }
    renderRange();
    requestAnimationFrame(step);
  };
  step();
}

/** 一時停止中に、タイムラインのクリック・ドラッグ(または ← →)でその位置に移動して姿勢を出す(範囲の再生のときだけ) */
function seekRange(seconds: number) {
  if (mode !== 'playback' || !range || !clock.paused) return;
  clock.seek(seconds);
  renderRange();
  refreshPlaybackUi();
}

// ---------- 書き出し(F9) ----------
function bakedForExport() {
  const { start, end } = trimRange();
  const fps = Number(ui.fps.value);
  const baked = bake(solved(), { fps, rootMode: ui.rootMode.value as RootMode, start, end });
  if (baked.length < 2) throw new Error('範囲が短すぎます');
  return { baked, fps, hipHeight: recordedCalib?.hipHeight ?? DEFAULT_HIP_HEIGHT };
}

async function onExportVRMA() {
  try {
    const { baked, fps, hipHeight } = bakedForExport();
    const glb = exportVRMA(baked, { hipHeight, fps });
    download(glb, timestampName('vrma'), 'model/gltf-binary');
    // 書き出したファイルをそのままアバターで再生して確認する
    const duration = await avatar.playVRMA(glb);
    setMode('clip');
    setStatus(`VRMA を書き出しました(${baked.length} フレーム・${duration.toFixed(2)} 秒)。プレビューは書き出したファイルを再生しています`);
  } catch (e) {
    setStatus(`VRMA を書き出せませんでした: ${(e as Error).message}`, true);
  }
}

async function onExportFBX() {
  try {
    const { baked, fps, hipHeight } = bakedForExport();
    // Blender は binary の FBX しか読めないので、ダウンロードは binary(Mixamo のファイルと同じ種類)
    const fbx = exportMixamoFBXBinary(baked, { hipHeight, fps });
    download(fbx, timestampName('fbx'), 'application/octet-stream');
    const note = `FBX を書き出しました(${baked.length} フレーム・単位 cm。Blender で読み込むときは Scale を調整)`;
    // 書き出したファイルをそのまま再生して確認する(GVRM は changeFBX、それ以外は VRMA と同じ形に変換して再生)
    const { duration } = await avatar.playMixamoFBX(new Blob([fbx]));
    setMode('clip');
    setStatus(`${note}。プレビューは書き出したファイルを再生しています(${duration.toFixed(2)} 秒)`);
  } catch (e) {
    setStatus(`FBX を書き出せませんでした: ${(e as Error).message}`, true);
  }
}

function onExportBVH() {
  try {
    const { baked, fps, hipHeight } = bakedForExport();
    download(exportBVH(baked, { hipHeight, fps }), timestampName('bvh'), 'text/plain');
    setStatus('BVH を書き出しました(単位 cm。Blender で読み込むときは Scale を 0.01 に)');
  } catch (e) {
    setStatus(`BVH を書き出せませんでした: ${(e as Error).message}`, true);
  }
}

// ---------- 画像(PNG)の書き出し ----------
/** 画像に書き出せる最大サイズ(GPU とブラウザの上限) */
const snapMax = avatar.maxSnapshotSize();

/** 「画像」欄のサイズ。カスタムの入力が整数でなければ、そのまま checkSnapshotSize に渡して理由を出す */
function snapSize(): Size {
  const p = ANIM_PRESETS.find((x) => x.id === ui.snapPreset.value);
  if (p?.id === 'custom') return { w: Number(ui.snapW.value), h: Number(ui.snapH.value) };
  return p?.size ?? avatar.previewPixelSize;
}

/** 透過の WebM を符号化できるか(起動時に 1 回確認。今の Chrome は未対応で、対応したら自動で選べるようになる) */
let webmAlpha = false;

/** なぜ画像に書き出すサイズを選べなくするか: 上限を超えると、ブラウザが黙って小さい画像にしたり失敗するため */
function initSnapUi() {
  for (const p of ANIM_PRESETS) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.label;
    const reason = p.size ? checkSnapshotSize(p.size, snapMax) : null;
    if (reason) {
      o.disabled = true;
      o.title = reason;
      o.textContent += `(${reason})`;
    }
    ui.snapPreset.append(o);
  }
  const short: Record<AnimKind, string> = { png: 'PNG', mp4: 'MP4', webm: 'WebM', gif: 'GIF', zip: '連番' }; // 連結ボタンの表示(元の名前は title に出る)
  for (const [k, label] of Object.entries(KIND_LABEL)) {
    const o = new Option(label, k);
    o.dataset.short = short[k as AnimKind];
    ui.animKind.append(o);
  }
  for (const [q, label] of Object.entries(QUALITY_LABEL)) ui.animQuality.append(new Option(label, q));
  ui.animQuality.value = 'mid';
  setKind('png');
  void webmAlphaSupported().then((ok) => {
    webmAlpha = ok;
    updateSnapUi();
  });
}

/** 形式を変えたとき: fps の選択肢とサイズを、その形式の既定にする */
function setKind(kind: AnimKind) {
  ui.animKind.value = kind;
  seg.animKind.refresh();
  ui.animFps.replaceChildren(...KIND_FPS[kind].map((f) => new Option(`${f}`, `${f}`)));
  const preset = ANIM_PRESETS.find((p) => p.id === KIND_DEFAULT_SIZE[kind]);
  const usable = preset?.size && !checkSnapshotSize(preset.size, snapMax);
  ui.snapPreset.value = usable ? KIND_DEFAULT_SIZE[kind] : 'preview';
  updateSnapUi();
}

const animKind = () => ui.animKind.value as AnimKind;
const hasAlpha = (kind: AnimKind) => kind !== 'mp4' && (kind !== 'webm' || webmAlpha);
/** 書き出しの背景を透過にするか(形式が透過に対応していて、チェックが入っているとき) */
const wantsTransparent = (kind: AnimKind) => hasAlpha(kind) && ui.snapTransparent.checked;
/** 「画像・動画」の書き出しサイズ(動画は偶数に切る) */
function exportSize(kind: AnimKind): Size {
  const s = snapSize();
  return kind === 'mp4' || kind === 'webm' ? evenSize(s) : s;
}

/** 表示の更新(サイズの確認・使えない理由・プレビュー上の枠)。枠は欄を開いている間だけ出す */
function updateSnapUi() {
  const kind = animKind();
  const anim = kind !== 'png';
  const custom = ui.snapPreset.value === 'custom';
  ui.snapCustom.hidden = !custom;
  ui.animFpsLabel.hidden = !anim;
  ui.animQualityLabel.hidden = kind !== 'mp4' && kind !== 'webm';
  ui.animLoopLabel.hidden = kind !== 'gif';
  ui.snapTrimRow.hidden = anim;
  ui.snapTransparent.disabled = !hasAlpha(kind);
  const transparent = wantsTransparent(kind);
  ui.snapBg.disabled = transparent && kind !== 'gif'; // GIF の透過は、半透明の縁を混ぜる色として背景色を使う
  ui.snapBgLabel.textContent = transparent && kind === 'gif' ? '縁をなじませる色' : '背景色';
  ui.snapMargin.disabled = !ui.snapTrim.checked;
  const preview = avatar.previewPixelSize;
  const previewOpt = ui.snapPreset.querySelector<HTMLOptionElement>('option[value="preview"]');
  if (previewOpt) previewOpt.textContent = `プレビューと同じ(${preview.w}×${preview.h})`;
  const size = exportSize(kind);
  let reason = checkSnapshotSize(size, snapMax);
  const notes = [reason ?? `${size.w}×${size.h} px(この環境の上限 ${snapMax.w}×${snapMax.h})`];
  ui.clipRangeRow.hidden = !(anim && mode === 'clip');
  if (anim && !reason) {
    const fps = Number(ui.animFps.value);
    const bytes = (n: number) => formatBytes(estimateBytes(kind, size, n, fps, ui.animQuality.value as Quality));
    if (mode === 'clip') {
      // 読み込み再生中: クリップの時間で指定する(録画データの範囲とは別)
      const r = clipRange(avatar.clipDuration, Number(ui.clipStart.value), Number(ui.clipEnd.value));
      const n = r ? clipFrameTimes(r.start, r.end, fps).length : 0;
      if (!r) reason = 'クリップの範囲(秒)を確かめてください';
      else if (n < 2) reason = '範囲が短すぎます(2 コマ以上になる範囲にしてください)';
      else notes.push(`クリップの ${r.start.toFixed(2)}〜${r.end.toFixed(2)} 秒(クリップの長さ ${avatar.clipDuration.toFixed(2)} 秒)・${n} コマ・出力は約 ${bytes(n)}(目安)。最後のコマは終わりちょうどで、最初と最後がほぼ同じ姿勢なら最後のコマを省きます`);
    } else {
      const { start, end } = trimRange();
      const n = recorded.length === 0 ? 0 : frameCount(start, end, fps);
      if (recorded.length === 0) reason = '録画・解析したデータがありません';
      else if (n < 2) reason = '範囲が短すぎます(2 コマ以上になる範囲にしてください)';
      else notes.push(`範囲 ${start.toFixed(2)}〜${end.toFixed(2)} 秒・${n} コマ・出力は約 ${bytes(n)}(目安)`);
    }
    if (reason) notes[0] = reason;
    if (kind === 'mp4') notes.push('MP4 は透過できないため、背景色で塗ります。透過が必要なら「連番 PNG」');
    if (kind === 'webm' && !webmAlpha) notes.push('このブラウザの動画エンコーダーは透過に対応していないため、WebM も背景色で塗ります。透過が必要なら「連番 PNG」');
    if (kind === 'gif') notes.push('GIF の透過は 1 ビット(透明か不透明か)で、半透明の縁は背景色と混ぜて決めます');
    notes.push(canPickFile() ? '保存先は書き出しを押すと選びます(ディスクへ直接書きます)' : 'このブラウザには保存ダイアログがないため、メモリにためてからダウンロードします(大きいと失敗します。Chrome・Edge を勧めます)');
  }
  ui.snapExport.textContent = `${anim ? kindName(kind) : 'PNG'} を書き出す`;
  ui.snapExport.disabled = reason !== null || exporting !== null;
  ui.snapFrame.hidden = inspectorTab !== 'snap' || checkSnapshotSize(size, snapMax) !== null;
  if (!ui.snapFrame.hidden) {
    const { frame } = snapshotLayout(size, { w: avatar.renderer.domElement.clientWidth, h: avatar.renderer.domElement.clientHeight });
    Object.assign(ui.snapFrame.style, {
      left: `${frame.left * 100}%`,
      top: `${frame.top * 100}%`,
      width: `${frame.width * 100}%`,
      height: `${frame.height * 100}%`,
    });
    if (frame.width > 1) notes.push('書き出しはプレビューより左右が広く写ります(枠は左右にはみ出しています)');
  }
  ui.snapNote.textContent = notes.join(' / ');
}

async function onExportSnapshot() {
  ui.snapExport.disabled = true;
  try {
    const size = snapSize();
    let canvas = avatar.snapshot(size, ui.snapTransparent.checked ? null : ui.snapBg.value);
    if (ui.snapTrim.checked) {
      const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      const box = opaqueBounds(data, canvas.width, canvas.height, Number(ui.snapMargin.value) || 0);
      if (!box) throw new Error('アバターが写っていないため、余白を詰められません(透明な画像になります)。カメラを動かして写してください');
      const cut = document.createElement('canvas');
      cut.width = box.w;
      cut.height = box.h;
      cut.getContext('2d')!.drawImage(canvas, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
      canvas = cut;
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('PNG に変換できませんでした');
    download(blob, timestampName('png', 'snapshot'), 'image/png');
    setStatus(`画像を書き出しました(${canvas.width}×${canvas.height} px${ui.snapTransparent.checked ? '・背景透過' : ''})`);
  } catch (e) {
    setStatus(`画像を書き出せませんでした: ${(e as Error).message}`, true);
  } finally {
    updateSnapUi();
  }
}

// ---------- アニメーション(動画・GIF・連番 PNG)の書き出し ----------
const MIME: Record<AnimKind, string> = { png: 'image/png', mp4: 'video/mp4', webm: 'video/webm', gif: 'image/gif', zip: 'application/zip' };

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve));
const hexToRgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

/** 書き出し中は、設定・再生・録画・キャリブレーションを触れなくする(中止ボタンだけ残す)。解除する関数を返す */
function lockUi(): () => void {
  const panels = [...document.querySelectorAll<HTMLElement>('[data-lock]')]; // 「画像・動画」タブ以外のパネル・タブ・タイムライン・配色
  const rows = [...ui.snapBox.children].filter((el) => el !== ui.animRow && el !== ui.snapNote) as HTMLElement[];
  const all = [...panels, ...rows];
  for (const el of all) el.inert = true;
  return () => all.forEach((el) => (el.inert = false));
}

/**
 * 範囲のアニメーションを 1 コマずつ描いて、動画・GIF・連番 PNG にする。再生用のタイマーではなく、コマごとに「姿勢 → 描画 → 符号化」を進めるので、
 * 重くても飛ばない(時間がかかるだけ)。内容は範囲の再生と同じ(アバターの校正も含む)。
 * 保存ダイアログは、ボタンを押した直後でないと開けない(描画が終わってからでは失敗する)ので、重い処理より先に開く
 */
async function onExportAnimation(kind: Exclude<AnimKind, 'png'>) {
  if (exporting) return;
  const fps = Number(ui.animFps.value);
  const quality = ui.animQuality.value as Quality;
  const size = exportSize(kind);
  const { start, end } = trimRange();
  const rootMode = ui.rootMode.value as RootMode;
  // 読み込み再生中(VRMA・FBX)は、録画データではなく、クリップの時間(秒)で範囲を決める
  const clipMode = mode === 'clip';
  const cr = clipMode ? clipRange(avatar.clipDuration, Number(ui.clipStart.value), Number(ui.clipEnd.value)) : null;
  const clipTimes = cr ? clipFrameTimes(cr.start, cr.end, fps) : [];
  const total = clipMode ? clipTimes.length : frameCount(start, end, fps);
  const bad =
    checkSnapshotSize(size, snapMax) ??
    (clipMode && !cr
      ? 'クリップの範囲(秒)を確かめてください'
      : !clipMode && recorded.length === 0
        ? '録画・解析したデータがありません'
        : total < 2
          ? '範囲が短すぎます'
          : recState !== 'idle' || analyzing || calibState !== 'idle'
            ? '録画・解析・キャリブレーションの途中です'
            : null);
  if (bad) return setStatus(`書き出せません: ${bad}`, true);

  const name = timestampName(KIND_EXT[kind], 'anim');
  const estimate = estimateBytes(kind, size, total, fps, quality);
  let handle: FileSystemFileHandle | null = null;
  try {
    if (canPickFile()) {
      handle = await pickFile(name, MIME[kind], KIND_EXT[kind]); // ← 最初の await(ボタンの直後)
      if (!handle) return setStatus('書き出しをキャンセルしました');
    } else if (estimate > MEMORY_LIMIT) {
      return setStatus(`書き出せません: 出力が約 ${formatBytes(estimate)} になり、メモリに収まりません。保存ダイアログのある Chrome・Edge で書き出してください`, true);
    } else if (estimate > 1024 ** 3 && !confirm(`出力が約 ${formatBytes(estimate)} になります。このブラウザはメモリにためてから保存するため、失敗することがあります。続けますか?`)) {
      return setStatus('書き出しをキャンセルしました');
    }
  } catch (e) {
    return setStatus(`保存先を選べませんでした: ${(e as Error).message}`, true);
  }

  const abort = new AbortController();
  exporting = abort;
  const unlock = lockUi();
  ui.animRow.hidden = false;
  ui.animProgress.value = 0;
  ui.animText.textContent = '準備中…';
  updateSnapUi();
  const prevHip = avatar.motionHipHeight;
  const prev = { time: clock.time }; // 範囲の再生の位置(一時停止かどうかは clock が持っていて、書き出しは触らない)
  let out: Output | null = null;
  let sink: FrameSink | null = null;
  let cap: ReturnType<typeof avatar.beginFrameCapture> | null = null;
  let timeouts = 0;
  let finished = false; // 書き終えたあとの失敗では、できあがったファイルを消さない
  let loopDropped = false;
  try {
    setStatus('書き出しの準備中…');
    await nextTask(); // 表示を更新してから、重い計算に入る
    const transparent = wantsTransparent(kind);
    const bg = ui.snapBg.value;
    const c = avatar.beginFrameCapture(size, transparent ? null : bg, fps, kind === 'gif');
    cap = c; // 失敗しても finally で end() が戻す(クリップの Character.update の差し替えも含む)
    let n: number;
    let warmUp: () => void; // 揺れ物の助走(描かない)
    let place: (i: number) => void; // i コマ目の姿勢にして 1 コマ進める
    if (clipMode) {
      // 時刻の列。最初と最後がほぼ同じ姿勢(ループするクリップ)なら、同じ絵が 2 コマ続かないよう最後を省く
      c.stepClip(clipTimes[0]);
      const first = c.pose();
      c.stepClip(clipTimes[clipTimes.length - 1]);
      const { times, dropped } = dropLoopEnd(clipTimes, first, c.pose());
      loopDropped = dropped;
      const runUp = clipRunUpTimes(cr!.start, fps);
      n = times.length;
      warmUp = () => runUp.forEach((t) => c.stepClip(t));
      place = (i) => c.stepClip(times[i]);
    } else {
      const motionHip = recordedCalib?.hipHeight ?? DEFAULT_HIP_HEIGHT;
      const baked = bakeWithRunUp(solved(), { fps, rootMode, start, end });
      // 助走も含めて校正する(足の固定は前後のコマを使うので、つなげて計算してから分ける)
      const all = calibrateMotion([...baked.runUp, ...baked.frames], avatar.body, avatarCalib.enabled ? currentCalib() : null, { motionHipHeight: motionHip, inPlace: rootMode === 'inplace' });
      const warm = all.slice(0, baked.runUp.length);
      const poses = all.slice(baked.runUp.length);
      n = poses.length;
      avatar.setHipHeight(motionHip);
      warmUp = () => warm.forEach((m) => c.step(m));
      place = (i) => c.step(poses[i]);
    }
    out = handle ? await fileOutput(handle) : memoryOutput(name, MIME[kind]);
    sink =
      kind === 'zip'
        ? zipSink(out, n)
        : kind === 'gif'
          ? gifSink(out, { size, fps, frames: n, transparent, bg: hexToRgb(bg), loop: ui.animLoop.checked })
          : await videoSink(kind, out, { size, fps, frames: n, quality, alpha: transparent });

    // GIF だけ、先に全コマを一度流して色を集める(全コマで 1 つのパレットにするため)。それ以外は 1 回で書く
    const passes = kind === 'gif' ? (['sample', 'write'] as const) : (['write'] as const);
    const t0 = performance.now();
    let lastYield = t0;
    for (const [pi, pass] of passes.entries()) {
      warmUp();
      for (let i = 0; i < n; i++) {
        if (abort.signal.aborted) throw new DOMException('中止', 'AbortError');
        place(i);
        const r = await c.draw(pass === 'write'); // GVRM は並べ替えを待つ(色集めのときは待たない)
        if (r.timedOut) timeouts++;
        if (pass === 'sample') sink.sample!(r.canvas, i);
        else await sink.add(r.canvas, i);
        const done = pi * n + i + 1;
        const left = ((performance.now() - t0) / done) * (passes.length * n - done) / 1000;
        ui.animProgress.value = done / (passes.length * n);
        ui.animText.textContent = `${pass === 'sample' ? '色を集めています' : '書き出し中'} ${i + 1} / ${n} コマ(残り約 ${Math.ceil(left)} 秒)`;
        if (performance.now() - lastYield > 40) {
          await nextTask(); // 進み具合の表示と中止ボタンを効かせる
          lastYield = performance.now();
        }
      }
      if (pass === 'sample') sink.ready!();
    }
    ui.animText.textContent = '仕上げています…';
    await sink.finish();
    finished = true;
    const bytes = handle ? await handle.getFile().then((f) => f.size, () => null) : null;
    setStatus(
      `${kindName(kind)} を書き出しました(${n} コマ・${size.w}×${size.h}・${fps} fps${transparent ? '・背景透過' : ''}${bytes === null ? '' : `・${formatBytes(bytes)}`})` +
        (loopDropped ? '。最初と最後の姿勢がほぼ同じ(ループするクリップ)なので、最後のコマを省きました' : '') +
        (timeouts > 0 ? `。粒子の並べ替えが時間切れになったコマが ${timeouts} 個あります(その部分は粒子の描画が乱れている可能性があります)` : ''),
      timeouts > 0,
    );
  } catch (e) {
    // 書きかけのファイルは捨てる(保存ダイアログで作られた空のファイルも消す)
    if (!finished) {
      await (sink?.abort() ?? out?.abort())?.catch(() => {});
      await (handle as (FileSystemFileHandle & { remove?: () => Promise<void> }) | null)?.remove?.().catch(() => {});
    }
    if ((e as DOMException).name === 'AbortError') setStatus('書き出しを中止しました');
    else setStatus(`書き出せませんでした: ${(e as Error).message}`, true);
  } finally {
    cap?.end(); // サイズ・時計・カメラ操作・プレビューのループを戻す
    avatar.setHipHeight(prevHip);
    exporting = null;
    unlock();
    ui.animRow.hidden = true;
    // 範囲の再生は元の位置に戻し(一時停止もそのまま)、ライブは最後の姿勢に戻す
    if (mode === 'playback' && range) {
      clock.seek(prev.time);
      renderedAt = -1;
      renderRange();
    } else if (mode === 'live' && lastMotion) showOnAvatar(lastMotion);
    refreshPlaybackUi();
    updateSnapUi();
  }
}

/** 読み込んだクリップの範囲の入力を、クリップ全体(0〜長さ)にする */
function resetClipRange() {
  ui.clipStart.value = '0';
  ui.clipEnd.value = String(avatar.clipDuration);
}

function onExport() {
  const kind = animKind();
  if (kind === 'png') void onExportSnapshot();
  else void onExportAnimation(kind);
}

window.addEventListener('beforeunload', (e) => {
  if (exporting) e.preventDefault(); // 書き出し中にページを閉じると、書きかけのファイルが残る
});

// ---------- 後ろ向きの判定(録画・解析済みのデータだけ)と調査 ----------
let backCache: { frames: RawFrame[]; mirror: boolean; res: ReturnType<typeof backFacingOf> } | null = null;

/** 今の録画の後ろ向きの判定(設定のオン・オフに関係なく計算し、フレーム列と鏡写しの設定が同じ間は使い回す) */
function backInfo() {
  if (backCache?.frames !== recorded || backCache.mirror !== recordedOptions.mirror) {
    backCache = { frames: recorded, mirror: recordedOptions.mirror, res: backFacingOf(recorded, recordedOptions) };
  }
  return backCache.res;
}

/** 「後ろ向きを判定」の下の注意書き(判定できないデータ・判定した区間) */
function updateBackNote() {
  ui.backNote.hidden = !options.backFacing;
  if (!options.backFacing) return;
  if (recorded.length === 0) {
    ui.backNote.textContent = '録画・解析済みのデータだけに効きます(ライブには効きません)';
    return;
  }
  const r = backInfo();
  ui.backNote.textContent = !r.usable
    ? '判定できません: 「手」「顔」をオンにして解析・録画したデータが必要です(このデータには顔の観測か、手の左右のラベルがありません)'
    : r.ranges.length === 0
      ? '後ろ向きの区間は見つかりませんでした'
      : `後ろ向き ${r.ranges.length} 区間(タイムラインの赤い帯): ${r.ranges.map(([a, b]) => `${a.toFixed(2)}-${b.toFixed(2)} 秒`).join(', ')}`;
}

let facingCache: FacingCue[] | null = null;

/** 調査用: 生データから手がかりを計算してグラフと数字を出す。正解の区間があれば、手がかりごとの当たり・外れも数える */
function onFacingRun() {
  facingCache = facingCues(recorded);
  const ranges = parseRanges(ui.facingRanges.value);
  ui.facingGraph.hidden = false;
  const judged = backInfo();
  drawFacingGraph(ui.facingGraph, facingCache, ranges, judged.ranges);
  const lines = [`${facingCache.length} コマ。ヨーが 90° を超えて跳んだ時刻: ${yawJumps(facingCache).map((t) => t.toFixed(2)).join(', ') || 'なし'}`];
  lines.push(`判定した後ろ向きの区間: ${judged.usable ? judged.ranges.map(([a, b]) => `${a.toFixed(2)}-${b.toFixed(2)}`).join(', ') || 'なし' : '判定できません(手・顔のデータがありません)'}(窓 ±${BACK_FACING.windowSec} 秒)`);
  if (ranges.length > 0) {
    lines.push(`正解の後ろ向きの区間: ${ranges.map(([a, b]) => `${a}-${b}`).join(', ')}(コマ数: 後ろ向き「寄り」と出た / 出なかった / 判定なし)`);
    const sc = scoreCues(facingCache, ranges);
    for (const k of Object.keys(sc) as CueName[]) {
      const s = sc[k];
      lines.push(`${CUE_LABELS[k]}\n    後ろ向きの区間: ${s.backHit} / ${s.backMiss} / ${s.backNone}    正面の区間(誤検出): ${s.frontFalse} / ${s.frontOk} / ${s.frontNone}`);
    }
  }
  ui.facingStats.textContent = lines.join('\n');
}

function onFacingCsv() {
  facingCache ??= facingCues(recorded);
  download(cuesToCsv(facingCache), timestampName('csv', 'facing'), 'text/csv');
}

// ---------- 動画から作成 ----------
/** 選ばれた解析 fps。「指定」の数値は 1〜120 の整数だけ受け付ける(範囲外のまま解析を始めないため) */
function selectedAnalyzeFps(): number | 'auto' {
  const v = ui.analyzeFps.value;
  if (v === 'auto') return v;
  const n = Number(v === 'custom' ? ui.analyzeFpsCustom.value : v);
  if (!Number.isInteger(n) || n < 1 || n > 120) throw new Error('解析 fps は 1〜120 の整数で指定してください');
  return n;
}

const fmtFps = (v: number) => String(Number(v.toFixed(2)));

async function analyzeFile(file: File) {
  if (analyzing || photoBusy) return;
  if (recState !== 'idle' || calibState !== 'idle') return setStatus('録画・キャリブレーションが終わってから解析してください', true);
  let fps: number | 'auto';
  try {
    fps = selectedAnalyzeFps();
  } catch (e) {
    ui.videoFile.value = '';
    return setStatus((e as Error).message, true);
  }
  const opts: SolverOptions = { ...options };
  if (opts.hands || opts.face) await ensureHandFace(); // 読み込めなかった側は、ここでオフに戻る
  opts.hands = options.hands;
  opts.face = options.face;
  const calibOn = ui.videoCalib.checked;
  const calibTime = Math.max(0, Number(ui.videoCalibTime.value) || 0);
  const distance = Number(ui.videoDistance.value) || 3;

  analyzing = new AbortController();
  ui.analyzeRow.hidden = false;
  ui.videoFileButton.classList.add('disabled');
  ui.cameraHint.hidden = true;
  ui.analyzeProgress.value = 0;
  ui.analyzeText.textContent = '準備中…';
  setMode('live');
  avatar.setHipHeight(DEFAULT_HIP_HEIGHT);
  const preview = new MotionPipeline(opts); // 解析中のプレビュー用(移動なし)
  let t0 = performance.now();
  let fpsLabel = '';
  let fpsNote = '';
  setStatus(`「${file.name}」を解析中…(姿勢推定モデルの準備と fps の判定に数秒かかります)`);
  try {
    const res = await analyzeVideo(file, {
      fps,
      modelSize: ui.modelSize.value as ModelSize,
      signal: analyzing.signal,
      onFps: ({ fps: used, sourceFps, reason }) => {
        // 残り時間は、モデルの準備と fps の判定が終わってからの速さで見積もる
        t0 = performance.now();
        const src = sourceFps ? `元の動画: ${fmtFps(sourceFps)} fps` : '';
        if (reason === 'fallback') {
          fpsLabel = '元の動画の fps が分からない(30 fps で解析) · ';
          fpsNote = '。元の動画の fps を判定できなかったので、30 fps で解析しました';
        } else if (reason === 'capped') {
          fpsLabel = `${src} · `;
          fpsNote = `。指定の ${fps} fps は元の動画(${fmtFps(used)} fps)より高いので、元の fps で解析しました`;
        } else {
          fpsLabel = reason === 'auto' ? `${src} · ` : `${fmtFps(used)} fps で解析 · `;
        }
        setStatus(`「${file.name}」を解析中…(${fmtFps(used)} fps${fpsNote})`);
      },
      // 手・顔は全コマ処理する(ライブと違って間引かない)
      augment: opts.hands || opts.face ? (f, v) => handFace?.run(f, v, { hands: opts.hands === true, face: opts.face === true }) : undefined,
      onProgress: ({ done, total, frame, video, poseMs: ms }) => {
        notePoseMs(ms);
        ui.analyzeProgress.value = done / total;
        const eta = ((performance.now() - t0) / 1000 / done) * (total - done);
        ui.analyzeText.textContent = `${fpsLabel}${done} / ${total}(残り約 ${Math.ceil(eta)} 秒)`;
        const motion = frame ? preview.process(frame, null) : null;
        drawOverlay(frame, video, handsFixedOnScreen(preview));
        if (motion) showOnAvatar(motion);
      },
    });
    if (res.aborted) {
      setStatus('解析を中止しました');
      return;
    }
    if (res.frames.length < 5) throw new Error('人物がほとんど検出できませんでした');

    // 基準時刻の前後 0.5 秒で、カメラのキャリブレーションと同じ計算をする
    let calib: Calibration | null = null;
    let note = '';
    if (calibOn) {
      const win = res.frames.filter((f) => f.t >= calibTime && f.t < calibTime + 0.5);
      if (win.length >= 3 && fullBodyVisible(win)) calib = computeCalibration(win, distance, opts);
      else note = '。基準時刻に全身が映っていないため、移動は記録していません';
    }
    setRecorded(res.frames, calib, opts, null);
    const rate = (res.frames.length / res.total) * 100;
    setStatus(`解析完了: ${fmtFps(res.fps)} fps で ${res.total} コマ中 ${res.frames.length} コマで人物を検出(${rate.toFixed(0)}%)${fpsNote}${note}。範囲を決めて書き出せます`);
    playRange();
  } catch (e) {
    setStatus(`動画を解析できませんでした: ${(e as Error).message}`, true);
  } finally {
    analyzing = null;
    ui.analyzeRow.hidden = true;
    ui.videoFileButton.classList.remove('disabled');
    ui.videoFile.value = ''; // 同じファイルをもう一度選べるように
  }
}

// ---------- 写真から作成 ----------
let photoBusy = false;

/** 写真の長さ(秒)。範囲外なら null(静止したクリップを作らないため) */
function photoSeconds(): number | null {
  const s = Number(ui.photoSeconds.value);
  return Number.isFinite(s) && s >= PHOTO_SECONDS.min && s <= PHOTO_SECONDS.max ? s : null;
}

/** 写真 1 枚のポーズを、静止したクリップの録画データにする。失敗したときは今のデータに触らない */
async function analyzePhotoFile(file: File) {
  if (analyzing || photoBusy) return;
  if (recState !== 'idle' || calibState !== 'idle') return setStatus('録画・キャリブレーションが終わってから写真を読み込んでください', true);
  const seconds = photoSeconds();
  if (seconds === null) return setStatus(`写真の長さは ${PHOTO_SECONDS.min}〜${PHOTO_SECONDS.max} 秒で指定してください`, true);
  photoBusy = true;
  ui.photoFileButton.classList.add('disabled');
  setStatus(`「${file.name}」のポーズを推定中…(Heavy モデルと手・顔のモデルの準備に数秒かかります)`);
  try {
    // 写真は 1 回きりなので、手・顔のオン・オフに関係なく両方推定する
    await ensureHandFace({ hands: true, face: true });
    const res = await analyzePhoto(file, (f, src) => handFace?.run(f, src, { hands: true, face: true }));
    // 写真ではキャリブレーションがないので移動は記録しない(画角は当てはめに効かないが、01 入力の値を残す)
    const opts: SolverOptions = { ...options, horizontalFov: Number(ui.fov.value) || 60, hands: !!handFace?.hands, face: !!handFace?.face, still: { back: ui.photoBack.checked } };
    ui.cameraHint.hidden = true;
    drawOverlay(res.frame, res.bitmap);
    res.bitmap.close();
    setRecorded(stillFrames(res.frame, seconds), null, opts, null);
    const f = res.frame;
    const found = `手 ${[f.hands?.left && '左', f.hands?.right && '右'].filter(Boolean).join('・') || 'なし'} · 顔 ${f.face ? 'あり' : 'なし'}`;
    const low = res.confidence < PHOTO_WARN ? `。推定の信頼度が低めです(${res.confidence.toFixed(2)})。小窓で骨の位置を確認してください` : '';
    setStatus(`写真から ${seconds} 秒の静止したクリップを作りました(${found})${low}。範囲を決めて書き出せます`);
    playRange();
  } catch (e) {
    setStatus(`写真からポーズを作れませんでした: ${(e as Error).message}`, true);
  } finally {
    photoBusy = false;
    ui.photoFileButton.classList.remove('disabled');
    ui.photoFile.value = ''; // 同じファイルをもう一度選べるように
  }
}

/** 写真のクリップの長さを変えたとき: 同じ 1 コマから作り直す(範囲は全体に戻す) */
function onPhotoSeconds() {
  if (!recordedOptions.still || recorded.length === 0) return;
  const seconds = photoSeconds();
  if (seconds === null) return setStatus(`写真の長さは ${PHOTO_SECONDS.min}〜${PHOTO_SECONDS.max} 秒で指定してください`, true);
  setRecorded(stillFrames(recorded[0], seconds), null, recordedOptions, null);
  playRange();
}

/** 「後ろ向きとして扱う」を変えたとき: 写真のクリップだけ当てはめ直す(options に still を入れると、次の録画・解析にも付いてしまうため) */
function onPhotoBack() {
  if (!recordedOptions.still || recorded.length === 0) return;
  recordedOptions = { ...recordedOptions, still: { back: ui.photoBack.checked } };
  clearSolved();
  onTrimInput();
  restartRangePlayback();
}

// ---------- イベント ----------
ui.startCamera.addEventListener('click', () => void startCamera());
ui.stopCamera.addEventListener('click', stopCamera);
// 電源スイッチ: ON で開始、OFF で停止(開始に失敗したら releaseCamera が OFF に戻す)
ui.cameraPower.addEventListener('change', () => (ui.cameraPower.checked ? void startCamera() : stopCamera()));
ui.cameraSelect.addEventListener('change', () => source === 'camera' && void startCamera());
ui.videoFile.addEventListener('change', () => {
  const file = ui.videoFile.files?.[0];
  if (file) void analyzeFile(file);
});
$('analyzeCancel').addEventListener('click', () => analyzing?.abort());
ui.photoFile.addEventListener('change', () => {
  const file = ui.photoFile.files?.[0];
  if (file) void analyzePhotoFile(file);
});
ui.photoSeconds.addEventListener('change', onPhotoSeconds);
ui.photoBack.addEventListener('change', onPhotoBack);
ui.analyzeFps.addEventListener('change', () => (ui.analyzeFpsCustom.hidden = ui.analyzeFps.value !== 'custom'));
ui.modelSize.addEventListener('change', () => void ensureTracker());
ui.fov.addEventListener('change', () => {
  options.horizontalFov = Number(ui.fov.value) || 60;
  pipeline = new MotionPipeline({ ...options });
  clearCalibration('画角を変えた');
});
/** 補正の設定(平滑化まわりは、省略されていたら あり・中・遅れなしオフ・範囲のみオフ) */
function correctionOf(o: SolverOptions) {
  const preset = o.smoothPreset ?? 'mid';
  const base = preset === 'custom' ? SMOOTH_PRESETS.mid : SMOOTH_PRESETS[preset];
  return {
    fixHandsBehindHead: o.fixHandsBehindHead !== false,
    smoothing: o.smoothing !== false,
    smoothPreset: preset,
    smoothMinCutoff: o.smoothMinCutoff ?? base.minCutoff,
    smoothBeta: o.smoothBeta ?? base.beta,
    smoothZeroLag: o.smoothZeroLag === true,
    smoothRangeOnly: o.smoothRangeOnly === true,
    footLock: o.footLock === true,
    footLockRangeOnly: o.footLockRangeOnly === true,
    hands: o.hands === true,
    face: o.face === true,
    backFacing: o.backFacing === true,
  };
}

/** options の補正の設定を、補正の欄に映す */
function updateCorrectionUi() {
  const c = correctionOf(options);
  ui.fixHands.checked = c.fixHandsBehindHead;
  ui.smoothing.checked = c.smoothing;
  ui.smoothPreset.value = c.smoothPreset;
  ui.smoothMinCutoff.value = String(c.smoothMinCutoff);
  ui.smoothBeta.value = String(c.smoothBeta);
  ui.smoothZeroLag.checked = c.smoothZeroLag;
  ui.smoothRangeOnly.checked = c.smoothRangeOnly;
  ui.footLock.checked = c.footLock;
  ui.footLockRangeOnly.checked = c.footLockRangeOnly;
  ui.footLockRangeOnly.disabled = !c.footLock;
  ui.handsOn.checked = c.hands;
  ui.faceOn.checked = c.face;
  ui.backFacing.checked = c.backFacing;
  updateBackNote();
  updateHandFaceNote();
  ui.smoothCustom.hidden = c.smoothPreset !== 'custom';
  // 平滑化なしのときは、強さなどは効かない
  for (const el of [ui.smoothPreset, ui.smoothMinCutoff, ui.smoothBeta, ui.smoothZeroLag, ui.smoothRangeOnly]) el.disabled = !c.smoothing;
  seg.smoothPreset.refresh();
}

/** 手・顔の欄の注意書き(プレビューと書き出しで、出ないものを明示する) */
function updateHandFaceNote() {
  const notes: string[] = [];
  if (options.face) {
    if (avatar.kind === 'gvrm') notes.push('GVRM のプレビューには表情が出ません(指は出ます)。表情は VRM アバターか棒人間で確認できます');
    if (avatar.kind === 'fbx') notes.push('FBX アバターのプレビューには表情が出ません');
    notes.push('FBX(Mixamo 形式)の書き出しには表情は入りません(VRMA に入ります)');
  }
  if (options.hands && avatar.kind === 'fbx') notes.push('FBX アバターのプレビューには指が出ません(書き出しには入ります)');
  ui.hfNote.hidden = notes.length === 0;
  ui.hfNote.textContent = notes.join(' / ');
}

/**
 * 補正の設定を変えたとき: ライブの当てはめを作り直し、録画・解析済みのデータにも同じ設定で当てはめ直す
 * (補正あり・なしや強さを見比べられる。キャリブレーションには影響しない)
 */
function applyCorrection(patch: Partial<SolverOptions>) {
  Object.assign(options, patch);
  updateCorrectionUi();
  pipeline = new MotionPipeline({ ...options });
  if (recorded.length === 0) return;
  recordedOptions = { ...recordedOptions, ...patch };
  clearSolved();
  onTrimInput();
  restartRangePlayback();
}

/** 範囲の再生中なら、位置と一時停止の状態を保ったまま作り直す(補正やアバターの校正を変えたとき) */
function restartRangePlayback() {
  if (mode !== 'playback') return;
  const [t, paused] = [clock.time, clock.paused];
  playRange();
  clock.seek(t);
  if (paused) clock.pause();
  renderRange();
}

/** アバターの校正の欄を、今のアバターの値に合わせる */
function updateAvatarCalibUi() {
  const c = currentCalib();
  ui.avatarCalib.checked = avatarCalib.enabled;
  ui.calibYaw.value = String(c.yaw);
  ui.calibPitch.value = String(c.pitch);
  ui.calibRoll.value = String(c.roll);
  ui.calibMove.value = String(c.moveScale);
  for (const el of [ui.calibYaw, ui.calibPitch, ui.calibRoll, ui.calibMove]) el.disabled = !avatarCalib.enabled;
}

/** 校正を変えたとき: 範囲の再生を作り直し、ライブ中なら今の姿勢にも反映する */
function onAvatarCalibChange() {
  updateAvatarCalibUi();
  restartRangePlayback();
  if (mode === 'live' && lastMotion) showOnAvatar(lastMotion);
}
ui.avatarCalib.addEventListener('change', () => {
  avatarCalib = { ...avatarCalib, enabled: ui.avatarCalib.checked };
  onAvatarCalibChange();
});
for (const el of [ui.calibYaw, ui.calibPitch, ui.calibRoll, ui.calibMove]) {
  el.addEventListener('change', () => {
    // 空欄・範囲外は、normalizeCalibration が既定値・範囲内に直す
    const value = normalizeCalibration({
      yaw: Number(ui.calibYaw.value),
      pitch: Number(ui.calibPitch.value),
      roll: Number(ui.calibRoll.value),
      moveScale: Number(ui.calibMove.value),
    });
    avatarCalib = { ...avatarCalib, byAvatar: { ...avatarCalib.byAvatar, [avatarId]: value } };
    onAvatarCalibChange();
  });
}
ui.fixHands.addEventListener('change', () => applyCorrection({ fixHandsBehindHead: ui.fixHands.checked }));
ui.backFacing.addEventListener('change', () => applyCorrection({ backFacing: ui.backFacing.checked }));
ui.smoothing.addEventListener('change', () => applyCorrection({ smoothing: ui.smoothing.checked }));
ui.smoothPreset.addEventListener('change', () => {
  const preset = ui.smoothPreset.value as keyof typeof SMOOTH_PRESETS | 'custom';
  // カスタムに切り替えたときは、直前の強さの値から始める
  applyCorrection(preset === 'custom' ? { smoothPreset: preset } : { smoothPreset: preset, ...customValues(SMOOTH_PRESETS[preset]) });
});
for (const el of [ui.smoothMinCutoff, ui.smoothBeta]) {
  el.addEventListener('change', () => {
    const minCutoff = Number(ui.smoothMinCutoff.value);
    const beta = Number(ui.smoothBeta.value);
    // 空欄・マイナスなどは、直前の値に戻す
    if (!(minCutoff >= 0.05) || !(beta >= 0)) return updateCorrectionUi();
    applyCorrection({ smoothPreset: 'custom', smoothMinCutoff: minCutoff, smoothBeta: beta });
  });
}
ui.smoothZeroLag.addEventListener('change', () => applyCorrection({ smoothZeroLag: ui.smoothZeroLag.checked }));
ui.smoothRangeOnly.addEventListener('change', () => applyCorrection({ smoothRangeOnly: ui.smoothRangeOnly.checked }));
ui.footLock.addEventListener('change', () => applyCorrection({ footLock: ui.footLock.checked }));
/** 手・顔: すぐに解き直す(保存済みの観測はオフにしても消さず、使わないだけ)。オンにしたらモデルを読み込む */
async function onHandFaceToggle(patch: Pick<SolverOptions, 'hands' | 'face'>) {
  applyCorrection(patch);
  if (patch.hands || patch.face) await ensureHandFace();
  const missing = (patch.hands && !recorded.some((f) => f.hands)) || (patch.face && !recorded.some((f) => f.face));
  if (recorded.length > 0 && missing) setStatus('この録画・解析結果には手・顔の観測がありません(オンにしてから録画・解析したデータだけに反映されます)');
}
ui.handsOn.addEventListener('change', () => void onHandFaceToggle({ hands: ui.handsOn.checked }));
ui.faceOn.addEventListener('change', () => void onHandFaceToggle({ face: ui.faceOn.checked }));
ui.footLockRangeOnly.addEventListener('change', () => applyCorrection({ footLockRangeOnly: ui.footLockRangeOnly.checked }));
const customValues = (p: { minCutoff: number; beta: number }) => ({ smoothMinCutoff: p.minCutoff, smoothBeta: p.beta });
ui.mirror.addEventListener('change', () => {
  options.mirror = ui.mirror.checked;
  pipeline = new MotionPipeline({ ...options });
  ui.overlay.style.transform = options.mirror ? 'scaleX(-1)' : '';
  clearCalibration('鏡写しを切り替えた');
});

$('loadSample').addEventListener('click', () => void loadAvatar(`${import.meta.env.BASE_URL}assets/sample.gvrm`, 'sample.gvrm', SAMPLE_AVATAR_KEY));
$<HTMLInputElement>('avatarFile').addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = '';
  const model = files.find((f) => /\.(gvrm|vrm|fbx)$/i.test(f.name));
  if (!model) return setStatus('.gvrm / .vrm / .fbx のファイルを選んでください', true);
  // モデル以外のファイル(FBX のテクスチャなど)は、ファイル名で参照できるようにしておく
  const resources = new Map(files.filter((f) => f !== model).map((f) => [f.name.toLowerCase(), URL.createObjectURL(f)]));
  void loadAvatar(URL.createObjectURL(model), model.name, avatarKey(model.name, model.size), resources);
});
$('useStick').addEventListener('click', () => {
  void avatar.useStickFigure().then(updateHandFaceNote);
  ui.avatarName.textContent = '(棒人間)';
  setAvatarId(STICK_AVATAR_KEY);
});

/** 見分けのキー(ファイル名 + サイズ)でアバターを覚える。同じアバターを読み込み直したら、前の校正値が自動で戻る */
function setAvatarId(id: string) {
  avatarId = id;
  updateHandFaceNote();
  updateAvatarCalibUi();
  restartRangePlayback();
}

async function loadAvatar(url: string, name: string, id: string, resources?: Map<string, string>) {
  setStatus(`「${name}」を読み込み中…`);
  const lower = name.toLowerCase();
  try {
    let detail = '';
    if (lower.endsWith('.fbx')) {
      const fbx = await avatar.loadFBX(url, resources);
      detail = `(対応ボーン ${fbx.mapping.size} 本${fbx.hasMesh ? '' : '・メッシュがないので骨だけ表示'})`;
    } else if (lower.endsWith('.vrm')) await avatar.loadVRM(url);
    else await avatar.loadGVRM(url);
    ui.avatarName.textContent = `(${name})`;
    setMode(mode === 'clip' ? 'live' : mode);
    setAvatarId(id);
    setStatus(`「${name}」を読み込みました${detail}`);
  } catch (e) {
    setStatus(`アバターを読み込めませんでした: ${(e as Error).message}`, true);
    // FBX は読み込みに失敗しても元のアバターが残る。GVRM / VRM は先に片付けるので棒人間に戻す
    if (!lower.endsWith('.fbx')) {
      await avatar.useStickFigure();
      ui.avatarName.textContent = '(棒人間)';
      setAvatarId(STICK_AVATAR_KEY);
    }
  } finally {
    resetPause(); // 読み込み直したアバターは止まっていない状態で始める
  }
}

$('calibrate').addEventListener('click', () => void startCalibration());
ui.record.addEventListener('click', () => void toggleRecording());
ui.playRange.addEventListener('click', playRange);
ui.pausePlayback.addEventListener('click', togglePause);

// 一時停止中だけ、タイムラインのクリック・ドラッグでその位置に移動する
const timelineSeconds = (e: PointerEvent) => {
  const { left, width } = ui.timeline.getBoundingClientRect();
  const absolute = Math.min(1, Math.max(0, (e.clientX - left) / width)) * (recorded.at(-1)?.t ?? 0);
  return absolute - (range?.start ?? 0);
};
let scrubbing = false;
ui.timeline.addEventListener('pointerdown', (e) => {
  if (mode !== 'playback' || !clock.paused) return;
  scrubbing = true;
  ui.timeline.setPointerCapture(e.pointerId);
  seekRange(timelineSeconds(e));
});
ui.timeline.addEventListener('pointermove', (e) => scrubbing && seekRange(timelineSeconds(e)));
ui.timeline.addEventListener('pointerup', () => (scrubbing = false));
ui.timeline.addEventListener('pointercancel', () => (scrubbing = false));
ui.backToLive.addEventListener('click', () => setMode('live'));
ui.resetCamera.addEventListener('click', () => avatar.resetCamera());
ui.trimStart.addEventListener('input', onTrimInput);
ui.trimEnd.addEventListener('input', onTrimInput);
ui.exportFBX.addEventListener('click', () => void onExportFBX());
ui.exportVRMA.addEventListener('click', () => void onExportVRMA());
ui.exportBVH.addEventListener('click', onExportBVH);
initSnapUi();
ui.facingRun.addEventListener('click', onFacingRun);
ui.facingCsv.addEventListener('click', onFacingCsv);
window.addEventListener('resize', () => facingCache && !ui.facingGraph.hidden && drawFacingGraph(ui.facingGraph, facingCache, parseRanges(ui.facingRanges.value), backInfo().ranges));
for (const el of [ui.snapPreset, ui.snapW, ui.snapH, ui.snapTransparent, ui.snapTrim, ui.animFps, ui.animQuality]) el.addEventListener('input', updateSnapUi);
ui.animKind.addEventListener('change', () => setKind(animKind()));
ui.animCancel.addEventListener('click', () => exporting?.abort());
for (const el of [ui.clipStart, ui.clipEnd]) el.addEventListener('input', updateSnapUi);
ui.snapBox.addEventListener('toggle', updateSnapUi);
new ResizeObserver(updateSnapUi).observe(avatar.renderer.domElement);
ui.snapExport.addEventListener('click', onExport);

ui.saveProject.addEventListener('click', () => {
  const project = createProject(recorded, recordedCalib, recordedOptions, trimRange(), avatarCalib);
  const name = timestampName('json');
  download(JSON.stringify(project), name, 'application/json');
  ui.projectName.textContent = name;
});
$<HTMLInputElement>('projectFile').addEventListener('change', async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    const p = parseProject(await file.text());
    setRecorded(p.frames, p.calibration, p.options, p.trim);
    // アバターの校正(古いプロジェクトには値がないので、今の設定のまま)
    const store = normalizeStore(p.avatarCalibration);
    if (store) {
      avatarCalib = mergeStore(avatarCalib, store);
      onAvatarCalibChange();
    }
    ui.projectName.textContent = file.name;
    setStatus(`プロジェクトを開きました(${p.frames.length} フレーム)`);
  } catch (err) {
    setStatus(`プロジェクトを開けませんでした: ${(err as Error).message}`, true);
  }
});
$<HTMLInputElement>('vrmaFile').addEventListener('change', async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    const duration = await avatar.playVRMA(await file.arrayBuffer());
    setMode('clip');
    setStatus(`「${file.name}」を再生中(${duration.toFixed(2)} 秒)`);
  } catch (err) {
    setStatus(`VRMA を再生できませんでした: ${(err as Error).message}`, true);
  }
});

ui.fbxFile.addEventListener('change', async () => {
  const file = ui.fbxFile.files?.[0];
  ui.fbxFile.value = '';
  if (!file) return;
  try {
    const { duration, noHips } = await avatar.playMixamoFBX(file);
    setMode('clip');
    setStatus(`「${file.name}」を再生中(${duration.toFixed(2)} 秒)${noHips ? '。腰のトラックがないので、移動なしで再生しています' : ''}`);
  } catch (err) {
    setStatus(`FBX を再生できませんでした: ${(err as Error).message}`, true);
  }
});

window.addEventListener('keydown', (e) => {
  if (exporting) return;
  const tag = (e.target as HTMLElement).tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  if (e.code === 'Space') {
    e.preventDefault(); // ボタンにフォーカスがあっても二重に押されないように
    void toggleRecording();
  } else if (e.code === 'KeyK' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    togglePause(); // 動画プレーヤーと同じ K(Space は録画に使っている)
  } else if ((e.code === 'ArrowLeft' || e.code === 'ArrowRight') && mode === 'playback' && clock.paused) {
    e.preventDefault();
    seekRange(clock.time + (e.code === 'ArrowLeft' ? -1 : 1) / RANGE_FPS); // 一時停止中は 1 コマ送り
  }
});
window.addEventListener('resize', drawTimeline);

// インスペクタのタブ。「画像・動画」を開いている間だけ、プレビューに書き出し範囲の点線を出す
initTabs($('inspTabs'), $('inspTitle'), (tab) => {
  inspectorTab = tab;
  updateSnapUi();
});
// 配色: ビューポートの背景・グリッドとタイムラインの色も合わせる
initTheme($('themePresets'), $<HTMLButtonElement>('themeMode'), (b) => {
  avatar.setBackdrop(b.canvas, b.grid, b.gridCenter);
  tlColor = Object.fromEntries(TL_COLORS.map((n) => [n, cssColor(n)])) as typeof tlColor;
  drawTimeline();
});
// ルーラーの文字はフォントの読み込みを待ってから描く(先に描くと代わりのフォントで描かれたままになる)
void document.fonts.ready.then(drawTimeline);

setStatus('「カメラ」の電源を入れるか、「動画を開いて解析」から始めてください');

// 開発時の動作確認用(本番ビルドには含まれない)
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).mocap = {
    avatar,
    get recorded() {
      return recorded;
    },
    get calibration() {
      return calibration;
    },
    get recordedCalib() {
      return recordedCalib;
    },
    solved: () => solved(),
    get lastMotion() {
      return lastMotion;
    },
    get mode() {
      return mode;
    },
    setRecorded,
    exportVRMA: () => {
      const { baked, fps, hipHeight } = bakedForExport();
      return exportVRMA(baked, { hipHeight, fps });
    },
  };
}
