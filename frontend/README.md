# OTUGE フロントエンド

## はじめに

Node.js 22.12以降（動作確認は24 LTS）と npm を用意する。リポジトリ直下から次を実行する。

```sh
cd frontend
npm ci
npm run dev
```

[http://localhost:5173](http://localhost:5173/) を開く。初期状態ではSupabase、Google認証、環境変数の設定は不要。上部の「開発用モック」から状態を切り替えられる。保存するとブラウザーに変更が反映される。

| 確認したい画面 | 開発サーバーのパス | 最初に開くファイル |
| --- | --- | --- |
| 未ログイン・ログイン・新規登録 | `/`、`/login`、`/signup` | `src/pages/Hero.tsx`、`src/pages/AccessPage.tsx` |
| 初回登録・外部LLM同意 | `/setup?scenario=setup` | `src/pages/ProfileSetup.tsx` |
| 分身登録 | `/setup/avatar?scenario=avatar` | `src/avatar/registration.tsx` |
| オツゲ生成中 | `/fortune?scenario=waiting` | `src/pages/FortunePage.tsx` |
| オツゲ表示 | `/fortune?scenario=published` | `src/pages/FortunePage.tsx` |
| 静止ポーズの描画 | `/fortune?scenario=staticPose` | `src/avatar/renderStill.ts` |
| 配信停止中・再開待ち | `/fortune?scenario=stopped`、`/fortune?scenario=resuming` | `src/pages/FortunePage.tsx` |
| 生成エラー・認証切れ | `/fortune?scenario=failed`、`/fortune?scenario=expired` | `src/pages/FortunePage.tsx`、`src/auth/AccountRoute.tsx` |
| 公開待ち（初回済み・次の公開前） | `/fortune?scenario=nextWaiting` | `src/pages/FortunePage.tsx` |
| 画像の描画失敗 | `/fortune?scenario=renderFailed` | `src/pages/FortunePage.tsx`（描画処理の接続までは開発用モックでだけ再現） |
| 画像URLの読込失敗 | `/fortune?scenario=imageFailed` | `src/pages/FortunePage.tsx`（描画処理の接続までは開発用モックでだけ再現） |
| 画像の保存失敗 | `/fortune?scenario=saveFailed` | `src/components/CardActions.tsx`（押すと約0.8秒後に失敗する） |
| 登録情報編集 | `/settings?scenario=settings` | `src/pages/EditProfile.tsx` |
| 再同意が必要（同意文の版更新前の登録・性別と生年月日が未入力） | `/settings?scenario=reconsent`、`/setup?scenario=reconsent` | `src/pages/EditProfile.tsx`、`src/pages/ProfileSetup.tsx` |

シナリオはURLで共有できる。架空のデータに対する変更はメモリ内に保存し、再読み込みで初期状態に戻る。生成エラーでは再試行から生成中へ、配信停止中では再開操作から再開待ちへ遷移する。オツゲのチェキは仮の表示領域。画面は骨格なので、フォームと変換、描画・PNG保存は以下の担当タスクで実装する。

## Figmaから実装を始める

1. [デザインの受け渡し](../docs/design.md)から担当のFigmaフレームを開く。
2. 上の表で対象画面を開き、担当ファイルと同じ領域のCSSから変更する。各画面の専用CSSは該当するコンポーネントから読み込む。画面固有のスタイルは親クラスなどで適用範囲を限定する。
3. `src/components/` は共通ヘッダーなど、`src/styles/base.css` は共通スタイルに使う。共通スタイルやルートの変更は担当間で調整する。
4. データは画面のpropsまたは `useRuntime().api`（`src/api/runtime.ts`）を使う。fixtureは `src/api/fixtures.ts` にあり、実APIと同じレスポンス型を使う。画面で直接fixtureを読み込むと本番ビルドに入り得るので、追加の表示パターンは開発用シナリオとして登録する。
5. 幅402pxを起点にスマホ表示を確認し、対象Figmaフレーム、確認したURLと状態、素材の出典をPRに記載する。

## オツゲ画面のカメラ・チェキ素材

`/fortune?scenario=staticPose` を開き、「検証用GVRM」から手元の `.gvrm` を選ぶ。開発用のAポーズを適用し、お告げIDで画像と切り出し位置を決めた[背景](src/assets/avatar-backgrounds/README.md)と合成してチェキに表示する。ファイルはブラウザー内で読み込み、再読み込みすると選択を解除する。

URLで繰り返し検証する場合は、`VITE_MOCK_GVRM_URL` に同一オリジンかCORSを許可した検証用GVRMのURLを指定して起動する。ファイルを選んだ場合は選択したGVRMを使う。

カメラ・チェキ・床は `public/models/polaroidAnimation.glb`（`/models/polaroidAnimation.glb` で配信）を `src/pages/FortuneScene.tsx` で真上から描く。チェキ `Plane.001` の写真面に分身の静止画を重ね、新着の初回だけ「排出 → 現像と本文フェードイン」を再生する。再閲覧と「視差効果を減らす」設定では完成した状態から表示し、3D表示に失敗した端末では `FortunePage.css` の静止チェキに切り替える。`.glb` を差し替えるときは、アニメーション1本（それが動かすノードをチェキとして扱う。名前は `Plane.001`・`Plane.003` など版によって違ってよい。台紙の形状はそのノード自身かその子のメッシュで、写真面は台紙の位置に合わせて置く）・焼き込み済みテクスチャの構成を保つ。glTF-Transform の圧縮（`EXT_meshopt_compression`・`KHR_mesh_quantization`・WebPテクスチャ）に対応している。床（`Plane`）は背景として先に描くため、台紙の反りが床面より下がっても隠れない。ファイルに含まれるライトは使わない（ライティングはテクスチャに焼き込み済み）。`public/` の中身は誰でも取得できるため本人データは置かず、素材の出典・利用条件・クレジットを担当Issueに記録する。Figmaに仮で入っているカメラ写真・テクスチャ・キャラクター画像はリポジトリに入れない。

### 素材のクレジット

| 素材 | 出典・ライセンス | OTUGEでの扱い |
| --- | --- | --- |
| `public/models/polaroidAnimation.glb` のカメラ | "[vintage polaroid camera](https://skfb.ly/oWZ7J)" by emenzies is licensed under [Creative Commons Attribution 4.0](http://creativecommons.org/licenses/by/4.0/) | OTUGE用に改変（床・チェキ・排出アニメーションを追加）。ライセンス上、作者名・出典・ライセンス・改変の有無の表記が必要 |
| オツゲのポーズ（静止ポーズの骨格データ。モーション素材 `otuge-all-motions` から抽出し、DBに登録） | 次の動画から、gvrm-mocap（[MediaPipe](https://github.com/google-ai-edge/mediapipe) Pose Landmarker。ライブラリは Apache License 2.0、学習済みモデルも [Google のモデルカード](https://storage.googleapis.com/mediapipe-assets/Model%20Card%20BlazePose%20GHUM%203D.pdf)で Apache License 2.0）で骨の回転だけを推定して作成（モーション制作者の記録による。Mixamo の素材は使っていない。骨名を Mixamo 形式に合わせただけ）。DVIDS の動画は米国政府の職員が職務で作成したもので、DVIDS がパブリックドメインと表示している。<br>・"[3rd Marine Division Barracks Friendly Workout Series Arms](https://www.dvidshub.net/video/745430)" DVIDS video 745430 (Public Domain)<br>・"[3rd Marine Division Barracks Friendly Chest Workout](https://www.dvidshub.net/video/746328)" DVIDS video 746328 (Public Domain)<br>・"[Fit For Duty - Xtreme Wednesday Workouts: Episode 8](https://www.dvidshub.net/video/282128)" DVIDS video 282128 (Public Domain)<br>・"[Fit for Duty: Operation Deep Impact [HD]](https://www.dvidshub.net/video/156480)" DVIDS video 156480 (Public Domain)<br>・"[Urumi in Kalaripayattu](https://commons.wikimedia.org/wiki/File:Urumi_in_Kalaripayattu.webm)" Wikimedia Commons ([CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/))<br>DVIDS の利用条件: https://www.dvidshub.net/about/copyright （各ページの表示は 2026-12-12 に確認）<br>The appearance of U.S. Department of War (DoW) visual information does not imply or constitute DoW endorsement. | 元の動画・映像・音声は、アプリにもリポジトリにも含めない。骨格の数値だけを使う。DVIDS の断り書きを、アプリ内のクレジット（`AvatarCredits`）とこの表に載せる。映っている人・撮影者の名前は載せない。軍が推奨しているように見える使い方をしない |

## コマンド

`frontend/` で実行する。

| コマンド | 確認すること |
| --- | --- |
| `npm ci` | ロックファイルから依存パッケージを取得できる |
| `npm run dev` | `http://localhost:5173/` で画面を開ける |
| `npm run typecheck` | TypeScriptの型エラーがない |
| `npm run build` | 型チェック後、`dist/` に通常配信用のSPAが出力される |
| `npm run preview` | `http://localhost:4173/` で `dist/` を確認できる |

## 開発用Supabaseへ接続する

`frontend/.env.example` を `frontend/.env.local` にコピーし、`VITE_API_MODE=live`、開発用の `VITE_SUPABASE_URL` と公開可能な `VITE_SUPABASE_ANON_KEY` を設定して開発サーバーを再起動する。APIの起点を変更する場合だけ `VITE_OTUGE_API_BASE_URL` を設定する。Google OAuthの許可リダイレクトは `http://localhost:5173/auth/callback`（開発用ワイルドカードなら `http://localhost:5173/**`）。APIにはSupabase Authのアクセストークンを送り、分身のアップロードと取得には認証付きStorageクライアントを使う。

`VITE_` 変数はブラウザーから参照できるため、サービスロールキーなどの秘密情報を入れない。モックを明示して開発するときは `VITE_API_MODE=mock` を使う。ビルド時はすべてのViteモードで実接続側のみを出力する。接続先のないビルドでもHeroは開け、認証・アカウント画面に設定の案内が出る。本番へ渡す公開環境変数はビルド前に設定する。Cloudflare Workers Static AssetsのSPA設定は `wrangler.jsonc` に置いている。

[API契約](../specs/002-oracle-web-mvp/contracts/api.md) · [画面・描画契約](../specs/002-oracle-web-mvp/contracts/client-render.md)

## 並行実装の担当案

担当は案。既存Issueの担当を維持し、実装を始めるときに本人同士で確定する。各タスクはこの基盤PRのブランチから着手できる。統合後は `integration/mvp` を起点にする。

| 担当案・タスク | 担当範囲 | 完了条件と受け渡し |
| --- | --- | --- |
| デザイナーA（`oliveoiler`）・T007の画面部分、T008、T019 | Hero、ログイン、新規登録、初回登録、登録情報編集、共通ヘッダー・フッター。主に `pages/{Hero,AccessPage,ProfileSetup,EditProfile}.tsx` と `components/AppLayout.tsx` | Figmaとスマホ幅で照合。必須2項目と任意2項目、要約プロンプトのコピー、同意、入力を保った失敗表示をモックで確認。分身の表示・差し替えと配信操作は共有する部品の受け口を用意 |
| デザイナーB（`DAVM26`）・T014の画面部分、T021、T024のボタン | `pages/FortunePage.tsx`、`delivery/DeliveryControls.tsx`、`components/CardActions.tsx` と画面専用CSS。カメラ・チェキ・新着演出 | 仮画像と本文で生成中、公開、描画失敗、停止、再開待ちを確認。白チェキ排出から現像と本文フェードインが同時に進み、再閲覧・動き軽減では静止画へ。画像準備前は保存ボタンを無効化。新着演出は仮画像で進め、GLB検証（T029）は独立 |
| FE統括・3D（`shun-god`）・T007の認証部分、T010、T014の描画部分、T023、T024のPNG処理 | `auth/`、`api/`、`avatar/`。既存のPLY→GVRM変換、プレビュー、静止画、PNG合成と実API接続の統合 | 許諾済み素材で変換・モデル確認・GVRMのみ送信。画面へ描画状態とPNG Blobを渡し、同じ結果で描画だけ再試行。PNGにはチェキと本文を含め、Android・iPhoneで保存確認。ログアウトと別アカウントで前のデータが残らないことを確認 |
| FE統括＋BE担当・T016、T027 | 開発用Supabaseへの接続と結合確認 | 初回登録から本人画像・本文の表示までスマホで通す。続いて配信停止・翌日再開、編集、PNG保存、ログアウトを確認。API契約の要調整事項はBE担当へ共有 |

Three.jsは既存の[静止画検証](../spikes/gaussian-vrm-spike.html)と同じ0.170系を使用し、Gaussian-VRMは公開npmパッケージを依存に入れている。T010では既存の変換実装を連携し、T014の画面は仮画像で先行する。[画面差分 #5](https://github.com/p2hacks2026/post-10/issues/5) · [初回素材 #6](https://github.com/p2hacks2026/post-10/issues/6) · [分身変換 #3](https://github.com/p2hacks2026/post-10/issues/3)

## 分身登録

`/setup/avatar?scenario=avatar` は、アカウントへのログインなしで分身登録の流れを確認できる開発用モックです。Scaniverseで書き出したスプラットのPLYを選び、変換後にドラッグやピンチで全身を確認します。腕の補正を切り替えた場合は、変換し直した結果を登録します。

変換とプレビューは同一オリジンの専用フレームで実行します。選択したPLYと変換結果はブラウザ内のメモリで受け渡します。実接続では、登録ボタンを押した後に、最大50 MiBのGVRMを予約し、認証済みのSupabase Storageへ送信してから確定します。実接続の確認には [#15の予約・確定API](https://github.com/p2hacks2026/post-10/issues/15) が必要です。

変換はGaussian-VRMの [pops-7フォーク](https://github.com/pops-7/gaussian-vrm/tree/ddc9cca22c3922b030c0def90c57c1b2fb4da943) をベースにしています。点を骨と頂点に割り当てる処理はGPU（WebGL 2）が既定です。変換に失敗した場合は、同じPLYをCPUに切り替えて再試行できます。姿勢推定は両方式ともTensorFlow.jsのWebGLバックエンドで行い、iPhone・iPadではLiteモデルと小さい推定画像を選びます。

分身の登録・差し替えでは軽量版GVRMを生成します。テクスチャを省いた素体を使い、固定長の頂点だけを持つ対応PLYでは描画時に完全に透明になる点とその割り当てを取り除きます。出力はZIPのDEFLATE方式で圧縮し、読み込み時は従来の無圧縮版にも対応します。

変換中はキャンセルできます。進捗通知が5分間途絶えた場合は自動で中止します。どちらの場合も、同じPLYを選択したまま再試行できます。ログアウトやアカウント切り替え時には、選択中のPLYと変換結果を画面のメモリから破棄します。

| 使用技術・素材 | 出典と利用条件 |
| --- | --- |
| Scaniverse | 撮影・PLY書き出し用の外部アプリ。[公式の書き出し案内](https://www.nianticspatial.com/capture/scaniverse-release-notes) |
| Gaussian-VRM | naruyaのMITライセンス実装とpops-7のモバイル向け改修。[MITライセンス](public/avatar-engine/licenses/gaussian-vrm.txt) |
| GaussianSplats3D | フォークに含まれる `@mkkellogg/gaussian-splats-3d@0.4.7` ベースの改変版。MITライセンス表記は[同梱ソース](src/avatar/vendor/gaussian-vrm/gaussian-splats-3d.module.js)内 |
| TensorFlow.js / BlazePose | Googleの端末内姿勢推定ライブラリとモデル。[モデルの出典](https://www.kaggle.com/models/mediapipe/blazepose-3d) · [Apache License 2.0](public/avatar-engine/licenses/apache-2.0.txt) |
| 桜田 史利矢 | 姿勢を割り当てる素体として同梱。pixivのCC0モデルをpops-7が腕の比率を調整。[出典・改変内容](public/avatar-engine/licenses/sakurada-fumiriya.md) |
