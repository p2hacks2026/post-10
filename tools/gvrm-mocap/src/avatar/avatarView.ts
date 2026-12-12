// プレビュー(F6): GVRM / VRM / 棒人間 のどれかにモーションを反映して表示する。
//
// GVRM は内部で three-vrm の VRM を動かし、ガウシアンがそのメッシュに追従する。
// なので「VRM の正規化ボーンに回転を書く」だけで GVRM も動く(Mixamo の FBX と同じ仕組み)。
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import { VRMLookAtQuaternionProxy } from '@pixiv/three-vrm-animation';
import { VRMAnimationLoaderPlugin, createVRMAnimationClip, type VRMAnimation } from '@pixiv/three-vrm-animation';
import { GVRM } from '@naruya/gaussian-vrm';
import { EXPRESSION_PRESETS, FINGER_BONES, SOLVED_BONES, type MotionFrame } from '../types';
import { StickFigure } from './stickFigure';
import { loadFbxAvatar, disposeObject, type FbxAvatar } from './fbxAvatar';
import { SKELETON_HIP_HEIGHT } from '../export/skeleton';
import { bodyFromBones, stickBody, type AvatarBody } from './calibration';
import { checkSnapshotSize, type Size } from './snapshot';
import { SORT_TIMEOUT_MS, evalClipAt } from '../export/animation';
import { loadMixamoAnimation } from './mixamoClip';

export type AvatarKind = 'stick' | 'vrm' | 'gvrm' | 'fbx';

/** アニメーションの書き出しで、1 コマずつ描く操作(AvatarView.beginFrameCapture) */
export interface FrameCapture {
  /** 姿勢を入れて、1 コマぶん時間を進める(描かない。揺れ物の助走にも使う) */
  step(m: MotionFrame): void;
  /** 読み込み再生中のクリップを、時刻 t(秒)の姿勢にして、1 コマぶん時間を進める(揺れ物)。ミキサーはリアルタイムでは進めない */
  stepClip(t: number): void;
  /** 今の姿勢(クリップの最初と最後が同じ姿勢か調べる用) */
  pose(): MotionFrame;
  /** 描いて、2D キャンバスにコピーして返す(同じキャンバスを使い回す)。waitSort が true なら GVRM の並べ替えを待つ。待ちが時間切れなら timedOut */
  draw(waitSort: boolean): Promise<{ canvas: HTMLCanvasElement; timedOut: boolean }>;
  end(): void;
}

/** 棒人間の全身が入る箱(カメラを合わせる基準) */
const STICK_BOX = new THREE.Box3(new THREE.Vector3(-0.5, 0, -0.3), new THREE.Vector3(0.5, 1.8, 0.3));

export class AvatarView {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private clock = new THREE.Clock();

  kind: AvatarKind = 'stick';
  private stick = new StickFigure();
  private vrm: VRM | null = null;
  private gvrm: any = null; // GVRM は型定義がないので any
  private fbx: FbxAvatar | null = null;
  /** FBX で VRMA を再生するときの中継(見えない棒人間をクリップで動かし、その姿勢を FBX に写す) */
  private clipProxy: StickFigure | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  /** 再生中のクリップの位置と長さの表示用 */
  private action: THREE.AnimationAction | null = null;
  private clipLength = 0;
  private hipHeight = 0.9;
  /** VRM / GVRM の脚の寸法(読み込み時に測る) */
  private vrmBody: AvatarBody | null = null;
  private ground: THREE.Group;
  private grid: THREE.GridHelper;
  /** アニメーションの書き出し中(プレビューの描画・リサイズ・カメラ操作を止めている) */
  private capturing = false;
  private homeFov = 35;
  /** 表情・視線を反映したあとか(手・顔をオフにしたとき、前の値を戻すため) */
  private expressionsShown = false;
  private fingersShown = false;

  constructor(private canvas: HTMLCanvasElement) {
    // alpha: 画像の書き出しで背景を透過にするため(あとから足せない)。プレビューは scene.background が不透明なので変わらない
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.scene.background = new THREE.Color(0x1b1d22);
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
    this.controls = new OrbitControls(this.camera, canvas);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 2.0));
    const sun = new THREE.DirectionalLight(0xffffff, 1.5);
    sun.position.set(1, 3, 2);
    this.scene.add(sun);

    this.ground = new THREE.Group();
    this.grid = new THREE.GridHelper(6, 12, 0x555a66, 0x30343c);
    this.ground.add(this.grid);
    this.scene.add(this.ground);
    this.scene.add(this.stick);
    this.frame(STICK_BOX); // 起動時の棒人間も、カメラの置き方と「初期位置に戻す」の戻り先を frame() に任せる

    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  /**
   * なぜ: 配色を変えたら、プレビューの背景(テーマ色のノイズ。テーマを変えたときだけ作る)とグリッドの色も合わせるため。
   * 書き出しは enterCapture が背景を透過か背景色に差し替えるので、ここで何を入れても書き出しの結果は変わらない
   */
  setBackdrop(image: HTMLCanvasElement, grid: string, gridCenter: string) {
    const texture = new THREE.CanvasTexture(image);
    texture.colorSpace = THREE.SRGBColorSpace;
    if (this.scene.background instanceof THREE.Texture) this.scene.background.dispose();
    this.scene.background = texture;
    this.ground.remove(this.grid);
    this.grid.dispose();
    this.grid = new THREE.GridHelper(6, 12, gridCenter, grid);
    this.ground.add(this.grid);
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (w === 0 || h === 0 || this.capturing) return; // 書き出し中は、書き出しサイズを保つ(終わったら end() が合わせ直す)
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** モーションの腰の高さ(本人の値)。アバターの大きさへの換算に使う */
  setHipHeight(h: number) {
    this.hipHeight = h;
    this.stick.setHipHeight(h);
  }

  /** setHipHeight で渡された、モーションの腰の高さ */
  get motionHipHeight() {
    return this.hipHeight;
  }

  private async clearAvatar() {
    this.stopClip();
    if (this.gvrm) {
      await GVRM.remove(this.gvrm, this.scene);
      this.gvrm = null;
    }
    if (this.vrm) {
      this.scene.remove(this.vrm.scene);
      VRMUtils.deepDispose(this.vrm.scene);
      this.vrm = null;
    }
    this.vrmBody = null;
    if (this.fbx) {
      this.scene.remove(this.fbx.root);
      if (this.fbx.helper) this.scene.remove(this.fbx.helper);
      disposeObject(this.fbx.root);
      this.fbx = null;
    }
    this.stick.visible = false;
  }

  async useStickFigure() {
    await this.clearAvatar();
    this.kind = 'stick';
    this.stick.visible = true;
    this.frame(STICK_BOX);
  }

  async loadGVRM(url: string) {
    await this.clearAvatar();
    this.gvrm = await GVRM.load(url, this.scene, this.camera, this.renderer);
    this.vrm = this.gvrm.character.currentVrm as VRM;
    this.vrmBody = this.measureVrmBody(this.vrm);
    this.kind = 'gvrm';
    this.frame(new THREE.Box3().setFromObject(this.vrm.scene));
  }

  async loadVRM(url: string) {
    await this.clearAvatar();
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));
    const gltf = await loader.loadAsync(url);
    const vrm = gltf.userData.vrm as VRM;
    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    VRMUtils.rotateVRM0(vrm);
    vrm.scene.traverse((o) => (o.frustumCulled = false));
    this.scene.add(vrm.scene);
    this.vrm = vrm;
    this.vrmBody = this.measureVrmBody(vrm);
    this.kind = 'vrm';
    this.frame(new THREE.Box3().setFromObject(vrm.scene));
  }

  /** 人型のボーンが入った FBX を読み込む(Mixamo・VRoid・Unreal・Blender などの命名に対応) */
  async loadFBX(url: string, resources?: Map<string, string>) {
    const fbx = await loadFbxAvatar(url, resources);
    await this.clearAvatar();
    this.fbx = fbx;
    this.scene.add(fbx.root);
    if (fbx.helper) this.scene.add(fbx.helper);
    this.kind = 'fbx';
    const box = new THREE.Box3().setFromObject(fbx.root);
    if (box.isEmpty() || !fbx.hasMesh) {
      box.makeEmpty();
      fbx.root.traverse((o) => (o as THREE.Bone).isBone && box.expandByPoint(o.getWorldPosition(new THREE.Vector3())));
    }
    this.frame(box);
    return fbx;
  }

  /** 脚の寸法(アバター側の足の固定に使う)。正規化ボーンの休め姿勢から測る。測れなければ null */
  private measureVrmBody(vrm: VRM): AvatarBody | null {
    const hipHeight = vrm.humanoid.normalizedRestPose.hips?.position?.[1];
    if (!hipHeight) return null;
    // VRM 0.x は向きの約束が違う(applyMotion と同じく x, z の符号を反転して、モーションと同じ向きにする)
    const v0 = vrm.meta?.metaVersion === '0';
    const p = (name: 'UpperLeg' | 'LowerLeg' | 'Foot', side: 'left' | 'right') => {
      const v = vrm.humanoid.getNormalizedBoneNode(`${side}${name}` as 'leftUpperLeg')?.position.toArray();
      return v ? (v0 ? [-v[0], v[1], -v[2]] : v) : null;
    };
    const [lu, ll, lf, ru, rl, rf] = [p('UpperLeg', 'left'), p('LowerLeg', 'left'), p('Foot', 'left'), p('UpperLeg', 'right'), p('LowerLeg', 'right'), p('Foot', 'right')];
    if (!lu || !ll || !lf || !ru || !rl || !rf) return null;
    return bodyFromBones(hipHeight, { upper: { left: lu, right: ru }, lower: { left: ll, right: rl }, foot: { left: lf, right: rf } });
  }

  /** 今のアバターの体(脚の寸法)。測れないときは null */
  get body(): AvatarBody | null {
    if (this.kind === 'stick') return stickBody();
    if (this.kind === 'fbx') return this.fbx?.rig.body ?? null;
    return this.vrmBody;
  }

  /** アバター全身が入るようにカメラを合わせ、床を足元に置く */
  private frame(box: THREE.Box3) {
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    this.ground.position.y = box.min.y;
    this.controls.target.copy(center);
    const dist = (size.y * 0.75) / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    this.camera.position.set(center.x, center.y + size.y * 0.05, center.z + Math.max(1.2, dist));
    this.controls.update();
    // 「カメラを初期位置に戻す」の戻り先(位置・注視点・ズームは OrbitControls が覚える)。アバターを読み込み直すたびに更新される
    this.controls.saveState();
    this.homeFov = this.camera.fov;
  }

  /** カメラ(位置・注視点・画角)を、frame() が決めた位置に戻す。書き出しはそのときのカメラを使うので、戻した位置で書き出される */
  resetCamera() {
    this.controls.reset();
    this.camera.fov = this.homeFov;
    this.camera.updateProjectionMatrix();
  }

  /** 1 フレーム分のモーションをアバターに反映する */
  applyMotion(m: MotionFrame) {
    if (this.mixer) this.stopClip();
    if (this.kind === 'stick') {
      this.stick.apply(m);
      return;
    }
    if (this.kind === 'fbx') {
      this.fbx?.rig.apply(m, this.hipHeight);
      return;
    }
    const vrm = this.vrm;
    if (!vrm) return;
    // VRM 0.x は向きの約束が違うので、three-vrm-animation と同じく x, z の符号を反転する
    const v0 = vrm.meta?.metaVersion === '0';
    for (const bone of SOLVED_BONES) {
      const node = vrm.humanoid.getNormalizedBoneNode(bone);
      if (!node) continue;
      const [x, y, z, w] = m.rotations[bone];
      node.quaternion.set(v0 ? -x : x, y, v0 ? -z : z, w);
    }
    const hips = vrm.humanoid.getNormalizedBoneNode('hips');
    const rest = vrm.humanoid.normalizedRestPose.hips?.position;
    if (hips && rest) {
      const s = rest[1] / this.hipHeight; // 本人とアバターの体格差
      const dx = m.hipsPosition[0] * s;
      const dy = (m.hipsPosition[1] - this.hipHeight) * s;
      const dz = m.hipsPosition[2] * s;
      hips.position.set(rest[0] + (v0 ? -dx : dx), rest[1] + dy, rest[2] + (v0 ? -dz : dz));
    }
    this.applyFingers(vrm, m, v0);
    // 表情は GVRM のプレビューには出ない(GVRM に表情を扱う処理がない)ので、VRM だけ
    if (this.kind === 'vrm') this.applyExpressions(vrm, m);
    vrm.humanoid.update();
  }

  /** 指(手がオンのとき)。オフになったら開いた手に戻す */
  private applyFingers(vrm: VRM, m: MotionFrame, v0: boolean) {
    if (!m.fingers && !this.fingersShown) return;
    for (const bone of FINGER_BONES) {
      const node = vrm.humanoid.getNormalizedBoneNode(bone);
      if (!node) continue;
      const [x, y, z, w] = m.fingers?.[bone] ?? [0, 0, 0, 1];
      node.quaternion.set(v0 ? -x : x, y, v0 ? -z : z, w);
    }
    this.fingersShown = !!m.fingers;
  }

  /** 表情(顔がオンのとき)。視線は expressionManager ではなく vrm.lookAt で動かす(視線を表情で動かすアバターで二重にかからないように)。オフになったら戻す */
  private applyExpressions(vrm: VRM, m: MotionFrame) {
    if (!m.expressions && !this.expressionsShown) return;
    const e = m.expressions;
    for (const name of EXPRESSION_PRESETS) vrm.expressionManager?.setValue(name, e?.[name] ?? 0);
    if (vrm.lookAt) {
      vrm.lookAt.yaw = e?.lookYaw ?? 0;
      vrm.lookAt.pitch = e?.lookPitch ?? 0;
    }
    this.expressionsShown = !!e;
  }

  /** VRMA を読み込んで再生する(書き出したファイルの確認用) */
  async playVRMA(data: ArrayBuffer): Promise<number> {
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
    const gltf = await loader.parseAsync(data, '');
    const anim = (gltf.userData.vrmAnimations as VRMAnimation[] | undefined)?.[0];
    if (!anim) throw new Error('VRMA として読めませんでした');
    return this.playAnimation(anim);
  }

  /** VRMA と同じ形のデータ(VRMA の読み込み・FBX の変換の結果)を、今のアバターで再生する */
  private playAnimation(anim: VRMAnimation): number {
    this.stopClip();
    if (this.kind === 'stick' || this.kind === 'fbx') {
      const target = this.kind === 'stick' ? this.stick : (this.clipProxy = new StickFigure());
      const clip = target.clipFromVRMA(anim);
      this.mixer = new THREE.AnimationMixer(target);
      this.action = this.mixer.clipAction(clip).play();
      this.clipLength = anim.duration;
      return anim.duration;
    }
    if (!this.vrm) throw new Error('アバターが読み込まれていません');
    // 視線アニメーション用の部品(ないと警告が出るので先に作っておく)
    if (this.vrm.lookAt && !this.vrm.scene.children.some((c) => c instanceof VRMLookAtQuaternionProxy)) {
      const proxy = new VRMLookAtQuaternionProxy(this.vrm.lookAt);
      proxy.name = 'lookAtQuaternionProxy';
      this.vrm.scene.add(proxy);
    }
    const clip = createVRMAnimationClip(anim, this.vrm);
    this.mixer = new THREE.AnimationMixer(this.vrm.scene);
    this.action = this.mixer.clipAction(clip).play();
    this.clipLength = anim.duration;
    if (this.gvrm) this.gvrm.character.currentMixer = this.mixer; // GVRM の update が進める
    return anim.duration;
  }

  /**
   * Mixamo 形式の FBX を再生する。GVRM は今までどおり GVRM の changeFBX(見た目を変えないため)、
   * それ以外は VRMA と同じ形に変換して playVRMA と同じ流れで再生する。noHips: 腰の位置のトラックがない(移動なしで再生)
   * GVRM 以外のアバターでは再生できないので null を返す。
   */
  async playMixamoFBX(data: Blob): Promise<{ duration: number; noHips: boolean }> {
    if (this.kind !== 'gvrm' || !this.gvrm) {
      const { anim, hasHips } = loadMixamoAnimation(await data.arrayBuffer());
      return { duration: this.playAnimation(anim), noHips: !hasHips };
    }
    this.stopClip();
    const url = URL.createObjectURL(data);
    try {
      await this.gvrm.changeFBX(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    // GVRM が作ったミキサーを持っておく(ライブに戻るときに stopClip で止めるため)
    const character = this.gvrm.character;
    this.mixer = character.currentMixer ?? null;
    if (this.mixer) this.mixer.timeScale = 1; // 前の一時停止を引き継がない
    this.action = character.action ?? null;
    this.clipLength = this.action?.getClip().duration ?? 0;
    return { duration: this.clipLength, noHips: !this.action?.getClip().tracks.some((t) => t.name.endsWith('.position')) };
  }

  /**
   * 再生中のクリップの一時停止 / 再開。GVRM は自分の時計で mixer.update を呼ぶので、こちらから update は止められない。
   * そこで timeScale を 0 にする(0 なら、誰が update を呼んでも進まない)。
   */
  setPaused(paused: boolean) {
    const mixer = this.activeMixer();
    if (mixer) mixer.timeScale = paused ? 0 : 1;
  }

  get paused() {
    return this.activeMixer()?.timeScale === 0;
  }

  /** 一時停止の対象。自分のミキサー、なければ GVRM が changeFBX で作ったもの */
  private activeMixer(): THREE.AnimationMixer | null {
    return this.mixer ?? this.gvrm?.character?.currentMixer ?? null;
  }

  /** 再生中のクリップの現在位置(秒) */
  get clipTime() {
    return this.action?.time ?? 0;
  }

  get clipDuration() {
    return this.clipLength;
  }

  stopClip() {
    if (!this.mixer) return;
    this.mixer.timeScale = 1;
    this.action = null;
    this.clipLength = 0;
    this.mixer.stopAllAction();
    if (this.gvrm) this.gvrm.character.currentMixer = undefined;
    this.mixer = null;
    this.clipProxy = null;
  }

  get playingClip() {
    return this.mixer !== null;
  }

  /** 画像に書き出せる最大サイズ(テクスチャ・レンダーバッファ・ビューポートの上限のうち小さい方) */
  maxSnapshotSize(): Size {
    const gl = this.renderer.getContext();
    const vp = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    const m = Math.min(this.renderer.capabilities.maxTextureSize, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number);
    return { w: Math.min(m, vp[0]), h: Math.min(m, vp[1]) };
  }

  /** プレビューの描画サイズ(表示サイズ × ピクセル比。「プレビューと同じ」の書き出しサイズ) */
  get previewPixelSize(): Size {
    const s = this.renderer.getSize(new THREE.Vector2());
    const r = this.renderer.getPixelRatio();
    return { w: Math.max(1, Math.floor(s.x * r)), h: Math.max(1, Math.floor(s.y * r)) };
  }

  /**
   * GVRM の粒子は、キャンバスの CSS 表示サイズ × devicePixelRatio を「描画サイズ」だと思って大きさを決める(renderer.getSize ではない)。
   * 書き出しサイズに合わせないと、縦横比が違うとき粒子が楕円に歪み、大きいサイズでは粒子の大きさがずれるので、描いている間だけ合わせる。
   * 内部 API(gvrm.gs.viewer.viewer.getRenderDimensions)の差し替えを先に試し、なければキャンバスの CSS サイズを変える。
   * どちらも無理なら例外(歪んだ画像は出さない)。戻す関数を返す
   */
  private fitGvrmSize(out: Size): () => void {
    if (!this.gvrm) return () => {};
    const viewer = this.gvrm.gs?.viewer?.viewer;
    if (viewer && typeof viewer.getRenderDimensions === 'function' && typeof viewer.devicePixelRatio === 'number') {
      const own = Object.prototype.hasOwnProperty.call(viewer, 'getRenderDimensions');
      const orig = viewer.getRenderDimensions;
      const k = viewer.devicePixelRatio;
      viewer.getRenderDimensions = (e: THREE.Vector2) => e.set(out.w / k, out.h / k);
      return () => {
        if (own) viewer.getRenderDimensions = orig;
        else delete viewer.getRenderDimensions;
      };
    }
    const dpr = window.devicePixelRatio || 1;
    const style = this.canvas.style;
    const prev = [style.width, style.height];
    const restore = () => {
      style.width = prev[0];
      style.height = prev[1];
    };
    style.width = `${out.w / dpr}px`;
    style.height = `${out.h / dpr}px`;
    // offsetWidth は整数に丸まるので、dpr が小数のときのずれを許す範囲を決めておく
    const tol = Math.max(1, dpr);
    if (Math.abs(this.canvas.offsetWidth * dpr - out.w) > tol || Math.abs(this.canvas.offsetHeight * dpr - out.h) > tol) {
      restore();
      throw new Error('GVRM の粒子の大きさを書き出しサイズに合わせられないため、書き出しをやめました(粒子が歪むため)');
    }
    return restore;
  }

  /**
   * 書き出し用の描画に切り替える: サイズ・ピクセル比・背景・クリア色・カメラの縦横比・床と骨の表示。
   * 戻す関数を返す(切り替えの途中で例外が起きても、そこまでを戻してから投げる)
   */
  private enterCapture(out: Size, background: string | null): () => void {
    const r = this.renderer;
    const bad = checkSnapshotSize(out, this.maxSnapshotSize());
    if (bad) throw new Error(bad);
    const prevSize = r.getSize(new THREE.Vector2());
    const prevRatio = r.getPixelRatio();
    const prevClear = r.getClearColor(new THREE.Color());
    const prevAlpha = r.getClearAlpha();
    const prevBackground = this.scene.background;
    const prevAspect = this.camera.aspect;
    const prevGround = this.ground.visible;
    const helper = this.fbx?.helper ?? null;
    const prevHelper = helper?.visible ?? false;
    const restoreGvrm = this.fitGvrmSize(out);
    const restore = () => {
      restoreGvrm();
      this.ground.visible = prevGround;
      if (helper) helper.visible = prevHelper;
      this.scene.background = prevBackground;
      r.setClearColor(prevClear, prevAlpha);
      r.setPixelRatio(prevRatio);
      r.setSize(prevSize.x, prevSize.y, false);
      this.camera.aspect = prevAspect;
      this.camera.updateProjectionMatrix();
    };
    try {
      r.setPixelRatio(1);
      r.setSize(out.w, out.h, false);
      const gl = r.getContext();
      if (gl.drawingBufferWidth !== out.w || gl.drawingBufferHeight !== out.h) {
        throw new Error(`ブラウザが ${out.w}×${out.h} の描画領域を確保できませんでした(${gl.drawingBufferWidth}×${gl.drawingBufferHeight} になりました)`);
      }
      this.camera.aspect = out.w / out.h;
      this.camera.updateProjectionMatrix();
      this.ground.visible = false;
      if (helper) helper.visible = false;
      this.scene.background = background ? new THREE.Color(background) : null;
      r.setClearColor(0x000000, 0);
    } catch (e) {
      restore();
      throw e;
    }
    return restore;
  }

  /** 今のアバターの姿勢(MotionFrame の形)。VRM・GVRM は正規化ボーンから読む */
  private currentPose(): MotionFrame {
    if (this.kind === 'stick') return this.stick.toMotionFrame();
    if (this.kind === 'fbx' && this.clipProxy) return this.clipProxy.toMotionFrame();
    const rotations = {} as MotionFrame['rotations'];
    for (const bone of SOLVED_BONES) {
      const q = this.vrm?.humanoid.getNormalizedBoneNode(bone)?.quaternion;
      rotations[bone] = q ? [q.x, q.y, q.z, q.w] : [0, 0, 0, 1];
    }
    const p = this.vrm?.humanoid.getNormalizedBoneNode('hips')?.position;
    return { t: 0, rotations, hipsPosition: p ? [p.x, p.y, p.z] : [0, 0, 0], confidence: 1 };
  }

  /** 描いた直後のキャンバスの中身を、2D キャンバスにコピーする(描いた直後でないと、WebGL の中身は消える) */
  private copyTo(ctx: CanvasRenderingContext2D, w: number, h: number) {
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(this.canvas, 0, 0);
  }

  /**
   * 今のコマのアバターだけを、指定サイズの画像(2D キャンバス)にする。background が null なら透過。
   * 表示中のレンダラーを一時的に書き出しサイズにして 1 回描き、その場で 2D キャンバスにコピーする
   * (画面と同じ描画経路なので色が変わらない。コピーは描いた直後でないと中身が消える)。
   * カメラの位置と縦の画角はそのままで、縦横比だけ書き出しに合わせる。床・グリッド・骨の表示は隠す。
   * 例外が起きても、サイズ・ピクセル比・背景・クリア色・カメラ・表示物は元に戻す
   */
  snapshot(out: Size, background: string | null): HTMLCanvasElement {
    const restore = this.enterCapture(out, background);
    try {
      this.renderer.render(this.scene, this.camera);
      const copy = document.createElement('canvas');
      copy.width = out.w;
      copy.height = out.h;
      const ctx = copy.getContext('2d');
      if (!ctx) throw new Error('画像用のキャンバスを作れませんでした');
      this.copyTo(ctx, out.w, out.h);
      return copy;
    } finally {
      restore();
    }
  }

  /**
   * アニメーションを 1 コマずつ描くための準備(書き出しの間だけ、プレビューの更新を止めて描画を引き継ぐ)。
   * - 時間は fps から決めた固定の 1/fps ずつ進める(GVRM の時計と VRM の update を差し替える)。ループの速さに関係なく、揺れ物が再生と同じ速さで動く
   * - コマごとに step(姿勢を入れて 1 コマぶん進める)→ draw(描いて 2D キャンバスにコピー)。助走のコマは step だけ呼ぶ
   * - 終わったら必ず end() を呼ぶ(サイズ・時計・カメラ操作・プレビューのループを元に戻す)
   * readback が true なら、コピー先の 2D キャンバスを getImageData で読む用にする(GIF)
   */
  beginFrameCapture(out: Size, background: string | null, fps: number, readback: boolean): FrameCapture {
    const dt = 1 / fps;
    const restore = this.enterCapture(out, background);
    const copy = document.createElement('canvas');
    copy.width = out.w;
    copy.height = out.h;
    const ctx = copy.getContext('2d', { willReadFrequently: readback });
    if (!ctx) {
      restore();
      throw new Error('画像用のキャンバスを作れませんでした');
    }
    this.capturing = true;
    this.renderer.setAnimationLoop(null);
    const controlsWere = this.controls.enabled;
    this.controls.enabled = false; // 書き出し中にカメラを動かされないように
    const character = this.kind === 'gvrm' ? this.gvrm?.character : null;
    const origClock = character?.clock;
    if (character) character.clock = { getDelta: () => dt };
    // 読み込み再生中のクリップ。GVRM の Character.update はミキサーを 1/fps だけ勝手に進める(二重に進む)ので、書き出し中は何もしない関数にして、
    // こちらで「時刻を置く → ミキサー 0 秒 → vrm.update」を呼ぶ。end() で必ず戻す
    const mixer = this.activeMixer();
    const action = this.action;
    const clip = mixer && action ? { mixer, action, duration: this.clipLength, time: action.time } : null;
    const ownUpdate = character ? Object.prototype.hasOwnProperty.call(character, 'update') : false;
    const origUpdate = character?.update;
    if (clip) {
      // 読み込み直した直後のクロスフェードはミキサーの時間が進まないと終わらないので、完了させておく(途中の重みで止まらないように)
      character?.previousAction?.stop();
      clip.action.stopFading();
      clip.action.setEffectiveWeight(1);
      if (character) character.update = () => {};
    }
    // GVRM の粒子の並べ替え(別スレッド)の状態。これで「前のコマの並べ替えが終わった」「今の姿勢の並べ替えが終わった」を待つ
    const viewer = this.kind === 'gvrm' ? this.gvrm?.gs?.viewer?.viewer : null;
    const wait = async (done: () => boolean) => {
      const until = performance.now() + SORT_TIMEOUT_MS;
      while (!done()) {
        if (performance.now() > until) return false;
        await new Promise((r) => setTimeout(r, 1));
      }
      return true;
    };
    return {
      step: (m) => {
        this.applyMotion(m);
        if (this.kind === 'gvrm') this.gvrm.update(); // 中で骨 → 粒子の反映と VRM の update(揺れ物)
        else if (this.kind === 'vrm') this.vrm?.update(dt);
      },
      stepClip: (t) => {
        if (!clip) throw new Error('読み込んだクリップがありません');
        evalClipAt(clip.action, clip.mixer, t, clip.duration);
        if (this.kind === 'gvrm') {
          this.vrm?.update(dt);
          this.gvrm.update(); // 粒子を骨に合わせる(character.update は何もしない)
        } else if (this.kind === 'vrm') this.vrm?.update(dt);
        else if (this.kind === 'fbx' && this.clipProxy) this.fbx?.rig.apply(this.clipProxy.toMotionFrame(), SKELETON_HIP_HEIGHT);
      },
      pose: () => this.currentPose(),
      draw: async (waitSort) => {
        let ok = true;
        // 並べ替えは描画のたびに始まり、走っている間は新しく始まらない。前のコマの並べ替えが終わるのを待たないと、今の姿勢で並べ替えられない
        if (viewer && waitSort) ok = await wait(() => !viewer.sortRunning);
        this.renderer.render(this.scene, this.camera);
        if (viewer && waitSort) {
          // 今の姿勢の並べ替えが終わるのを待って、その結果でもう一度描く(待たないと前のコマの並びで粒子がちらつく)
          if (ok && viewer.sortRunning) ok = await wait(() => !viewer.sortRunning); // 前の待ちが時間切れなら、重ねて待たない
          this.renderer.render(this.scene, this.camera);
        }
        this.copyTo(ctx, out.w, out.h); // await をまたがず、描いた直後にコピーする
        return { canvas: copy, timedOut: !ok };
      },
      end: () => {
        if (character) {
          character.clock = origClock;
          origClock?.getDelta?.(); // 書き出しの間にたまった時間を捨てる(次の update で大きな時間が進まないように)
        }
        if (character) {
          if (ownUpdate) character.update = origUpdate;
          else delete character.update;
        }
        if (clip) clip.action.time = clip.time; // 再生位置を戻す(一時停止の timeScale・ループの設定は触っていない)
        this.clock.getDelta();
        this.controls.enabled = controlsWere;
        restore();
        this.capturing = false;
        this.renderer.setAnimationLoop(() => this.tick());
        this.resize();
      },
    };
  }

  private tick() {
    const dt = this.clock.getDelta();
    if (this.kind === 'gvrm' && this.gvrm) {
      this.gvrm.update(); // 中で VRM とミキサーも更新される
    } else {
      this.mixer?.update(dt);
      this.vrm?.update(dt);
      if (this.fbx && this.clipProxy) this.fbx.rig.apply(this.clipProxy.toMotionFrame(), SKELETON_HIP_HEIGHT);
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}
