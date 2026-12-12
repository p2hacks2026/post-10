# GVRM Mocap UI リデザイン(デスクトップツール型)実装依頼

UI を After Effects / Blender / Figma のようなデスクトップ制作ツールの形に作り直してください。見た目の参考は同梱の `ui-reference.dc.html` です(デザイン用の独自形式。`{{...}}` は値の差し込み、`<sc-for>` は繰り返し。CSS と構造を読む用。そのまま使わない)。

**まず計画だけ出してください(コードはまだ書かない)。** 計画には次を入れること。
- 既存 ID → 新しい配置の対応表
- 変更するファイル
- 下の「注意が要るところ」それぞれの方針

計画に OK が出てから実装に入ってください。

---

## 守ること

- **機能は一つも減らさない。** `index.html` にある既存の ID は全部残す。要素の種類(`video`・`canvas`・`input type` など)も変えない。今のイベントの配線はそのまま使う。
- 既存のショートカット(Space 録画、K 一時停止、← → コマ送り)はそのまま動くこと。入力欄にフォーカスがあるときに発火しないことも確認する。
- `npm test` と `tsc` が通ること。テストが ID や構造に依存していて変える必要があれば、理由を書いて直す。
- ライセンス方針 B(配布してよいものだけ):
  - フォント:`@fontsource/zen-kaku-gothic-new`(OFL-1.1)の **400 だけ**を入れる。Google Fonts の CDN は使わない。
  - 電源スイッチの CSS:Uiverse.io の Nawsome 氏の作品(MIT)。ファイルの先頭に出典と MIT の表記を入れる(末尾の付録)。
- 第三者の動画・モデル(ずんだもんなど)は今まで通り repo や `public/` に入れない。
- **デザインにだけあるもの(実装しない)**
  - プレビュー上部の「グラデ/ディザ/ドット/ネオン」切り替え
  - タイムラインの ◆ キーフレーム
  - ビューポートの床グリッド(three.js の既存グリッドがあればその色だけテーマに合わせる)

## 文字

- フォントは全部 **Zen Kaku Gothic New、太さは全部 Regular(400)**。
  - `b` / `strong` / `button` / `summary` / `th` / `output` も含めて `font-weight: 400` にする。太字はどこにも使わない。
  - 強調は太さではなく、色とサイズで付ける。
- 数字は `font-variant-numeric: tabular-nums`。
- 文字サイズ:

  | 用途 | サイズ |
  |---|---|
  | 本文の基準 | 11.5px |
  | ラベル | 11px |
  | 補足・ヒント | 10.5px |
  | ルーラーの目盛り | 9.5px |
  | パネル見出し | 13px |
  | ロゴ | 14px |
  | タイムコード | 15px |

- 文章は最小限。説明はツールチップ(`title`)へ回し、画面には短いラベルだけを置く。

## 画面の割り付け(1920×1080 基準、CSS grid)

```
rows:    30px / minmax(0,1fr) / 214px / 22px
columns: 264px / minmax(0,1fr) / 34px / 300px
areas:   "menu menu menu menu" "left view rail insp" "tl tl tl tl" "status status status status"
gap: 2px(gap の色は --gap)、ページ全体はスクロールしない(height: 100vh)
```

- 1280×720 まで崩れないこと。左右のパネルの幅はそのままで、ビューポートが縮む。
- 左パネルとインスペクタの中身だけ縦スクロールする。

### 上の帯(30px)
- 左:ロゴ「GVRM Mocap」(色は --c5)と、プロジェクト名。プロジェクト名はわかる範囲で、なければ「untitled」。
- 右:配色プリセットの切り替え(各プリセットを色の点5つの小さなボタンで表示、名前は `title` に入れる)と、ダーク/ライトの切り替え(◐ / ◑)。

### 左パネル「ソース」(264px)
`<details>` で開け閉めできるセクションにする。行は「右寄せのラベル 78px + 操作」の形。

| セクション | 中身(ID) |
|---|---|
| カメラ | `cameraSelect`、電源スイッチ、`modelSize`(Lite/Full/Heavy の連結ボタン)、`fov`(単位 °)、`mirror` |
| キャリブレーション | `calibDistance`(単位 m)、`calibrate`(主ボタン「実行」)、`calibInfo` |
| 動画 | `videoFileButton`+`videoFile`(主ボタン「動画を開いて解析…」)、`analyzeFps`+`analyzeFpsCustom`、`videoCalib`(移動を記録)、`videoCalibTime`(秒)、`videoDistance`(m)、`analyzeRow`(`analyzeProgress` の細いバー、`analyzeText`、`analyzeCancel` は × ボタン) |
| プロジェクト | `saveProject`、`projectFile`、`vrmaFile`、`fbxFile` |

**電源スイッチ**は付録の CSS で作り、`--s: .2` で小さくする。ON で既存の `startCamera`、OFF で既存の `stopCamera` と同じ処理を呼ぶ。
- 既存の `startCamera` / `stopCamera` のボタンは DOM に残す。非表示にするかどうかはテストを見て決め、計画に書く。
- カメラの起動に失敗したら、スイッチを OFF に戻す。

### 中央のビューポート
- 上に高さ 26px の帯を置く。
  - 「プレビュー」タブ(下線は --c5)
  - `modeBadge`(背景 --c4、文字 --on、「● LIVE」など)
  - `avatarName`(色は --muted)
  - 右端に `resetCamera`(⟲ のアイコンボタン、説明は `title`)
- 下は three.js の canvas(`avatarCanvas`)。
- 右上にカメラの小窓(幅 240px)を重ねる。
  - 中身:既存の `video` + `overlay`、`recBadge` / `recTime`(--c5)、`cameraHint`(短く「カメラ停止中」など)。
  - `countdown` は今まで通り。
- `snapFrame`(書き出し範囲の点線)は、インスペクタの「画像」タブを開いているときに表示する(今の「画像欄を見ている間」の動きを置き換える)。
- 左下に小さな XYZ 軸のマーク(静的な SVG の飾りでよい)。

### 右端の縦アイコン(34px)+ インスペクタ(300px)
- 縦アイコンは `role="tablist"`。28px 角のボタンに1文字ずつ、選択中は背景 --c1・文字白。
  - 並び:人(アバター)・補(補正)・手(手・顔)・出(書き出し)・画(画像・動画)・調(後ろ向きの調査)
- インスペクタの上にはタブ名を出す。
- 選んだタブは localStorage に保存する。

| タブ | 中身(ID) |
|---|---|
| アバター | `loadSample` / `avatarFile` / `useStick` を横並び。校正:`avatarCalib`、回転 `calibYaw` / `calibPitch` / `calibRoll`(Y・P・R の前置きラベル付き入力を1行)、移動 `calibMove`(×) |
| 補正 | `fixHands`、`backFacing` + `backNote`、平滑化:`smoothing` と `smoothPreset`(弱/中/強/カスタム)、`smoothCustom` 行(`smoothMinCutoff` / `smoothBeta`)、`smoothZeroLag` + `smoothRangeOnly`、フットロック:`footLock` + `footLockRangeOnly` |
| 手・顔 | `handsOn`、`faceOn`、`hfTiming`(体・手・顔の ms を数字で横並び)、`hfNote` |
| 書き出し | `fps`(30/60)、`rootMode`(含める/In Place)、`exportFBX` / `exportVRMA` / `exportBVH` を縦に並べた大きめのボタン(高さ 40px)。各ボタンの下に入るデータを小さく書く(FBX:体・指、VRMA:体・指・表情・視線、BVH:体・指)。VRMA は主ボタン色 |
| 画像・動画 | `snapBox` の中身すべて:`animKind`、`animFpsLabel` + `animFps`、`animQualityLabel` + `animQuality`、`animLoopLabel` + `animLoop`、`clipRangeRow`、`snapPreset`、`snapCustom`(`snapW` / `snapH`)、`snapTransparent`、`snapBgLabel` + `snapBg`、`snapTrimRow`(`snapTrim` / `snapMargin`)、`snapExport`(幅いっぱい、背景 --c5)、`animRow`、`snapNote`。既存の「形式によって行を出し分ける」処理はそのまま |
| 後ろ向きの調査 | `facingBox` の中身すべて:`facingRanges`、`facingRun`、`facingCsv`、`facingGraph`、`facingStats` |

### 下のタイムライン(214px)
- **上の帯(30px)**:左から順に並べる。
  - `record`(24×22、背景 --c5 の ●)
  - `playRange`(▶)
  - `pausePlayback`(❚❚)
  - `backToLive`(小さな文字ボタン)
  - `playbackTime`(タイムコード、色 --c4)
  - 右寄せで `trimStart` + `trimStartOut`(イン)、`trimEnd` + `trimEndOut`(アウト)。range の色は --c4。
- **左にレイヤー名の列(150px)、右にトラック**。
  - いちばん上に `timeline` をルーラーとして置く(秒の目盛り)。
  - イン〜アウトの範囲を、ルーラーの下端に --c4 の帯で描く。
  - 再生位置は --c5 の縦線を全トラックに通す。
  - 既存のシーク操作(クリックやドラッグ)は今のまま動かす。
- **レイヤー(各 24px)**:体、手 L、手 R、顔、後ろ向き、ルート。録画・解析済みのデータから「あるフレームの区間」を色の帯で描く。
  - 体 = --c1、手 = --c3、顔 = --c2、後ろ向き = --c5(判定した区間)、ルート = --c4(移動を記録しているとき)
  - データがなければ空の行にする。
  - ライブ中は空でよい。
  - 帯の計算は、既存のデータ構造から取れる範囲で行う。新しく記録する項目は増やさない。どこから取るかは計画に書く。

### 一番下のステータスバー(22px)
- 左に `status`、右に `stats`。
- 右端に小さく(不透明度 0.6)クレジット。
  - 文言:「UI: Uiverse.io (MIT) · Zen Kaku Gothic New (OFL)」

## 配色テーマ

5色のプリセット + ダーク/ライト。どちらも localStorage に保存する。初期値は「ピンクサンド + ダーク」。

| プリセット | c1 | c2 | c3 | c4 | c5 |
|---|---|---|---|---|---|
| ピンクサンド | #1381A2 | #8999A8 | #D7AEB2 | #FF9B99 | #FF6E83 |
| ネオンレイヴ | #3D5AFE | #6E6E78 | #B03DFE | #FFE600 | #FF1E56 |
| ディザ | #5B3FD9 | #7C7AA0 | #9FE9FF | #33B7B0 | #C6F7EC |
| テキスタイル | #8C2A1C | #8C6A5A | #F2E3C6 | #E8B04B | #C8492B |
| ミントソーダ | #0F9D8A | #7FA7A3 | #BFE3D0 | #FFD36E | #FF7A59 |

**色の役割**

| 色 | 使うところ |
|---|---|
| c1 | 選択中・ON・主ボタン(文字は白) |
| c4 | タイムコード・イン/アウト・LIVE バッジ |
| c5 | 録画・再生位置・ロゴ・書き出しボタン |

`--on: #1E1418` は c4 / c5 の上に載せる文字色。

**モードごとのトークン**(`:root` の CSS 変数。`data-theme` 属性で切り替える)

ダーク:
```
--gap:#08080A
--panel:color-mix(in oklab,var(--c1) 7%,#1B1B20)
--panel2:color-mix(in oklab,var(--c1) 8%,#26262D)
--field:color-mix(in oklab,var(--c1) 6%,#121216)
--vbg:#0B0B0E
--ink:#E9E5E7
--muted:color-mix(in oklab,var(--c2) 55%,#FFFFFF 10%)
--line:color-mix(in srgb,#FFFFFF 9%,transparent)
--grid:color-mix(in srgb,var(--c3) 22%,transparent)
```

ライト:
```
--gap:color-mix(in oklab,var(--c2) 30%,#D8D6D8)
--panel:color-mix(in oklab,var(--c3) 6%,#F4F2F3)
--panel2:#FFFFFF
--field:color-mix(in oklab,var(--c2) 10%,#FFFFFF)
--vbg:#FAF8F8
--ink:#25202A
--muted:color-mix(in oklab,var(--c2) 70%,#000000)
--line:color-mix(in srgb,#000000 11%,transparent)
--grid:color-mix(in srgb,var(--c1) 22%,transparent)
```

## 部品の決まり

| 部品 | 決まり |
|---|---|
| 入力欄・セレクト | 高さ 20px、角丸 4px、背景 --field、枠 1px --line、数字は中央寄せ。フォーカス時は 1px --c1 の outline |
| 前置きラベル付き入力 | 枠の中の左に Y / P / R / min / β / W / H / px などを --muted で小さく出す |
| ボタン | 高さ 22px、角丸 4px、背景 --panel2、枠 --line。主ボタンは背景・枠 --c1、文字白 |
| トグル | 24×13 の小さなスイッチ。ON で --c1 |
| チェックボックス | 「範囲のみ」など補助のもの。`accent-color: var(--c1)` |
| 連結ボタン(ラジオ) | 枠でつながったボタン。選択中は背景 --c1、文字白 |
| 進捗 | 高さ 4px のバー(--c1 → --c5 のグラデーション)+ 数字 + × |
| フォーカス | すべての操作要素で `:focus-visible` を見えるようにする |
| 動き | `prefers-reduced-motion` のときはトランジションとアニメーションを止める |

## ビューポートの背景(注意が要るところ)

デザインでは、ビューポートの背景を --vbg にし、テーマ色のノイズのグラデーションを薄く敷いています。

- 実装では、`renderer` のクリア色を --vbg にする方法と、canvas を透過にして CSS で背景を敷く方法の、どちらかを選ぶ。
  - ノイズは毎フレーム描かず、テーマを変えたときに1回だけ生成する。
- **どちらの方法でも、PNG・動画の書き出しの結果は変えないこと。** 透過 PNG、`snapBg` の背景色、MP4 / WebM / GIF / 連番は、今のテストと同じ結果になること。
- テーマを切り替えたら、three.js 側の色(グリッドなど、あれば)も更新する。

## 進め方

1. 計画を出す(上記)→ OK をもらう。
2. テーマのトークンとフォントの導入(`@fontsource` の import、localStorage での保存)。
3. grid の割り付けと各パネルへの移設(既存 ID と配線を壊さない)。
4. タイムラインのレイヤー表示。
5. 仕上げ:impeccable と Vercel の Web Interface Guidelines で点検し、直したことを箇条書きにする。
6. 報告:
   - `npm test` / `tsc` の結果
   - 既存 ID の欠けがないことの確認結果(スクリプトで照合)
   - 1920×1080 と 1280×720、ダーク/ライトのスクリーンショット
   - 書き出し(PNG 透過・MP4)が以前と同じであることの確認

---

## 付録:電源スイッチの CSS(Uiverse.io / Nawsome、MIT)

ファイル先頭に次を入れる:`/* Rocker switch — based on Uiverse.io by Nawsome (MIT License) */`

使い方:`<label class="rocker" style="--s:.2" title="カメラの電源"><input type="checkbox" id="cameraPower"><span class="box"><span class="btn"><span class="light"></span><span class="dots"></span><span class="chars"></span><span class="shine"></span><span class="shadow"></span></span></span></label>`

```css
.rocker{--s:.42;display:inline-block;width:calc(150px*var(--s));height:calc(195px*var(--s));position:relative;vertical-align:middle}
.rocker .box{position:absolute;left:0;top:0;width:150px;height:195px;box-sizing:border-box;transform:scale(var(--s));transform-origin:0 0;background:#000;border-radius:5px;padding:20px;perspective:700px;box-shadow:0 0 1px 2px #000,inset 0 2px 2px -2px #fff,inset 0 0 2px 15px #47434c,inset 0 0 2px 22px #000;cursor:pointer}
.rocker input{position:absolute;opacity:0;width:100%;height:100%;margin:0;z-index:3;cursor:pointer}
.rocker .btn{display:block;height:100%;position:relative;transition:all .3s cubic-bezier(1,0,1,1);transform-origin:center center -20px;transform:translateZ(20px) rotateX(-25deg);transform-style:preserve-3d;background:linear-gradient(#980000 0%,#6f0000 30%,#6f0000 70%,#980000 100%)}
.rocker .light{position:absolute;inset:0;opacity:0;background-image:radial-gradient(#ffc97e,#ff1818 40%,transparent 70%)}
.rocker .dots{position:absolute;inset:0;background-image:radial-gradient(transparent 30%,rgba(101,0,0,.7) 70%);background-size:10px 10px}
.rocker .chars{position:absolute;inset:0;background:linear-gradient(#fff,#fff) 50% 20%/5% 20%,radial-gradient(circle,transparent 50%,#fff 52%,#fff 70%,transparent 72%) 50% 80%/33% 25%;background-repeat:no-repeat}
.rocker .shine{position:absolute;inset:0;opacity:.3;transition:all .3s cubic-bezier(1,0,1,1);background:linear-gradient(#fff,transparent 3%) 50% 50%/97% 97%,linear-gradient(rgba(255,255,255,.5),transparent 50%,transparent 80%,rgba(255,255,255,.5)) 50% 50%/97% 97%;background-repeat:no-repeat}
.rocker .shadow{position:absolute;inset:0;transition:all .3s cubic-bezier(1,0,1,1);background:linear-gradient(transparent 70%,rgba(0,0,0,.8))}
.rocker input:checked + .box .btn{transform:translateZ(20px) rotateX(25deg);box-shadow:0 -10px 20px #ff1818}
.rocker input:checked + .box .light{opacity:1;animation:rk-flicker .2s infinite .3s}
.rocker input:checked + .box .shine{opacity:1}
.rocker input:checked + .box .shadow{opacity:0}
.rocker input:focus-visible + .box{outline:6px solid var(--ink)}
@keyframes rk-flicker{0%{opacity:1}80%{opacity:.8}100%{opacity:1}}
@media (prefers-reduced-motion:reduce){.rocker .light{animation:none}}
```
