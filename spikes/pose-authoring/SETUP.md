# 環境構築と素材の配置（最初に1回）

所要時間の目安: 15〜30分（ダウンロード時間による）。Windows・Mac・WSL のどれでも動きます。

## 1. 必要なもの

| もの | 入手先 | 確認方法 |
| --- | --- | --- |
| Node.js 22.12 以上 | https://nodejs.org/ （LTS版） | `node -v` が `v22.12.0` 以上 |
| リポジトリ（clone済み） | チームのGitHub | このファイルがある |
| 素材（下の表） | BE担当（`issy-088`）から **Git以外の方法** で受け取る | — |

Pythonや3Dソフトは不要です。

## 2. ブランチを用意する

リポジトリの直下で（このツールが入っているブランチに切り替えます。ブランチ名はBE担当の案内に従ってください）:

```bash
git fetch origin
git switch chore/pose-designer-handoff
```

自分の作業用ブランチを作る必要はありません（このツールはGitに何も書き込みません）。

## 3. ツールをインストールする

`spikes/pose-authoring/` で:

```bash
cd spikes/pose-authoring
npm install
npm run setup:browser
```

- `npm install`: three.js などの部品を入れます（数十秒）。
- `npm run setup:browser`: 画像を作るためのブラウザ（Chromium、約100MB）を入れます。初回だけ。

## 4. 素材を置く

`spikes/pose-authoring/local-data/` を作り、受け取った素材を次のように置きます。**`local-data/` はGitに入りません。**

```
spikes/pose-authoring/local-data/
├── fbx/          ← FBX（モーション）。例: otuge-all-motions.fbx
├── gvrm/         ← 分身 2人分。例: issy-cc0.gvrm, olive.gvrm（ファイル名順で先頭が作業用）
└── backgrounds/  ← 自分で作った背景画像。ファイル名 = 背景ID（例: bg_gym_morning.png）
```

| 素材 | 受け取るもの | 注意 |
| --- | --- | --- |
| FBX | `otuge-all-motions.fbx` など | FBX制作者の作品。出典・利用条件を制作者に確認して記録する（[DELIVERY.md](DELIVERY.md#出典と利用条件)） |
| 分身（GVRM）2人分 | 本人の同意を得た `.gvrm` | **個人の素材。** 作業以外に使わない・他人に渡さない・作業後は削除する |
| 背景画像 | （自作） | 672×928px 以上、縦横比 21:29。PNG/JPG/WebP。自作か利用許諾済みのもの |

Windowsのエクスプローラーで置く場合、WSLのフォルダは `\\wsl$\Ubuntu\home\<ユーザー名>\...` から開けます。

## 5. 確認する

```bash
npm run doctor
```

最後に **「すべて準備できています。」** と出れば完了です（ブラウザの確認に数十秒かかります）。「要対応」が出たら、その行の指示に従ってください。

## 困ったとき

| 症状 | 対処 |
| --- | --- |
| `ブラウザを起動できません` | `npm run setup:browser` をもう一度。会社のPCなどで入らない場合は、インストール済みのChromeを `OTUGE_CHROME_PATH=<chromeのパス>` で指定して実行 |
| `Mixamo形式の骨名でない` | FBXの骨の名前が `mixamorig:Hips` 形式でない。FBX制作者にMixamo形式で書き出してもらう |
| 画像の作成が遅い | GPUを使わない方式で描画しているため（1枚5〜15秒）。故障ではありません |
| Claude Codeが別のフォルダを触ろうとする | [PROMPTS.md](PROMPTS.md) の「最初に貼るプロンプト」を貼り直す |
