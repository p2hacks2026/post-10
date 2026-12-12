# Gaussian-VRM モバイル対応フォーク

[naruya/gaussian-vrm](https://github.com/naruya/gaussian-vrm) をベースに、スマートフォンでの GVRM 生成とアニメーション再生を改善したフォークです。

- **生成** — PLY から GVRM を生成し、CPU と GPU を切り替えられます。
- **再生** — GVRM を開いて VRMA・FBX アニメーションを再生できます。タッチ操作と FPS 表示に対応しています。
- **起動** — `node mobile-server.js` でローカルサーバーを起動できます。詳しくは [モバイル版の使い方](./MOBILE.md) を参照してください。

原版は SUI 2025 Demo Track の **Instant Skinned Gaussian Avatars for Web, Mobile and VR Applications** の公式実装です。[原版プロジェクト](https://gaussian-vrm.github.io/) · [原版デモ](https://naruya.github.io/gaussian-vrm/) · [論文](https://arxiv.org/abs/2510.13978)

全身の PLY を選べば、同梱の調整版「桜田 史利矢」（CC0）で GVRM を生成できます。生成ページとローカルの `index.html` では、手元の素体 VRM に切り替えることもできます。GVRM 単体を選べばそのまま再生できます。 [素体の出典・改変内容](./models/LICENSE.md)

同梱の待機・歩行モーションは CC0 です。以下の原版のコード例に出てくる素材は、利用条件を確認のうえ各自で用意してください。 [同梱VRMAの出典](./motions/ekza/LICENSE.md)


# Gaussian-VRM

**Gaussian-VRM (GVRM)** is a three.js implementation of **Instant Skinned Gaussian Avatars**. GVRM is built on top of [three-vrm](https://github.com/pixiv/three-vrm) and [gaussian-splats-3d](https://github.com/mkkellogg/GaussianSplats3D). GVRM can handle avatars as standard three.js objects, allowing you to directly reuse VRM format avatar operations (such as movement and animations).

**For detailed usage instructions, please check 👉 [Gaussian-VRM Examples](./examples/) 👈**

## Quick Example

```javascript
// GVRM
const gvrm = await GVRM.load('./assets/author.gvrm', scene, camera, renderer);  // 1/3
await gvrm.changeFBX('./assets/Idle.fbx');  // 2/3

renderer.setAnimationLoop(() => {
  gvrm.update();  // 3/3
  renderer.render(scene, camera);
});
```

The three steps are:

1. Load GVRM file
2. Change animation
3. Update every frame

That's all! (Super easy!) The full JavaScript code can be seen below:

```javascript
import * as THREE from 'three';
import { GVRM } from 'gvrm';

const canvas = document.getElementById('canvas');
const renderer = new THREE.WebGLRenderer({ canvas });
renderer.setSize(640, 480);

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(65, 640 / 480, 0.01, 100);
camera.position.set(0, 0.4, 1.5);

// GVRM
const gvrm = await GVRM.load('./assets/author.gvrm', scene, camera, renderer);  // 1/3
await gvrm.changeFBX('./assets/Idle.fbx');  // 2/3

renderer.setAnimationLoop(() => {
    gvrm.update();  // 3/3
    renderer.render(scene, camera);
});
```


**For more usage, please check 👉 [Gaussian-VRM Examples](./examples/) 👈**


## Advanced Examples

### Embed in Your Website

<img src="https://i.gyazo.com/250c99bd3bed7f30e3ca2ab064da88cc.png" width="640px">

### Playable Avatar

<img src="https://i.gyazo.com/ec1ba83eb39d6ecf08605feaa880c1fd.png" width="640px">

### Webcam control / Splat Effects

(coming soon!)

## Sample Avatars

Six sample avatars and original scan data are available on Google Drive:
🔗 [Sample Avatars (Google Drive)](https://drive.google.com/drive/folders/1R9QXjUiDZf0vo7E4GnmnvyB_KB9-N2F8?usp=drive_link)  
These avatars are released under the **MIT License**,
**as long as they are not used in ways that violate public order or morality.**

<img width="640" alt="samples" src="https://i.gyazo.com/9df98a958283f7d5bcc539d61e6dfab4.png" />

## Extra Animation Files

If you would like to use animation files with the sample avatars, the easiest way is to download them from [Mixamo](https://www.mixamo.com/).

**Recommended download settings:**
- **Format:** FBX ASCII (.fbx)  
- **Skin:** Without Skin  
- **Frames per Second:** 60  
- **Keyframe Reduction:** None  

## License

- **Source Code**
  This repository's source code is licensed under the [MIT License](./LICENSE.txt).
  👉 Unlike other related research, this work does **not** use SMPL, any deep learning models,  
  or mesh optimizers with restrictive licenses — therefore, it can be released under the MIT License! 🎉🎉

- **Assets** (`./assets` and `./examples/assets/` directories)
  The files under these directories are **not covered by the MIT License**.  
  They are provided solely for research purposes and **may not be used, modified, or redistributed**
  without explicit permission.

  Certain sample avatars are separately provided under the MIT License
  — see the [Sample Avatars](#sample-avatars) section above for details.


## Acknowledgements

This work was supported by the Ochiai Pavilion at the Osaka/Kansai Expo 2025.<br>
This work was supported by JSPS KAKENHI Grant Number [23KJ0284](https://kaken.nii.ac.jp/ja/grant/KAKENHI-PROJECT-23KJ0284/).

The VRM model in this repository is freely usable for any purpose, except standalone redistribution of the original, unmodified model. The model can be found at [JOKER's store](https://jokerconentsshop.booth.pm/). Thanks!

## Bibtex

```bibtex
@misc{kondo2025instantskinnedgaussianavatars,
      title={Instant Skinned Gaussian Avatars for Web, Mobile and VR Applications},
      author={Naruya Kondo and Yuto Asano and Yoichi Ochiai},
      year={2025},
      eprint={2510.13978},
      archivePrefix={arXiv},
      primaryClass={cs.CG},
      url={https://arxiv.org/abs/2510.13978},
}
```
