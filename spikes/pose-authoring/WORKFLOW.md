# 候補選定から納品までの手順

コマンドはすべて `spikes/pose-authoring/` で実行します。Claude Codeに頼む場合は [PROMPTS.md](PROMPTS.md) を使ってください。出力はすべて `local-data/work/` にたまります（Gitには入りません）。

## 画像を自分の目で確認する

ツールが作る画像には分身が写っているため、Claude Code には見せず、自分で開いて確認します（[README](README.md#分身の画像と外部のaiサービス)）。コマンドの最後に表示されるパス（例: `local-data/work/otuge_all_motions/candidates/candidates_01.png`）を開きます。

| 環境 | 開き方 |
| --- | --- |
| Windows（PowerShell） | `start local-data\work\otuge_all_motions\candidates\candidates_01.png`、またはエクスプローラーで `local-data` フォルダを開いてダブルクリック |
| WSL | `explorer.exe "$(wslpath -w local-data/work/otuge_all_motions/candidates/candidates_01.png)"`（Windowsのフォトで開く）。フォルダごと開くなら `explorer.exe "$(wslpath -w local-data/work)"` |
| Mac | `open local-data/work/otuge_all_motions/candidates/candidates_01.png` |
| VS Code を使っている場合 | 左のファイル一覧で PNG をクリック（VS Code の中で表示され、外部には送られません） |

見た結果（「c019 を採用」「left90 は頭が切れている」など）を、言葉で Claude Code に伝えて作業を続けます。

## ① 候補を抽出する

```bash
npm run inspect -- --fbx otuge-all-motions.fbx
```

- FBXの中で **止まっている瞬間・動きの中の溜め** を自動で探し、最大48件の候補にします（`--max 80` で増やせる）。
- 似ている候補は同じグループ（`G01`…）にまとめ、最も静かな1件を代表にします（`--similar 8` で細かく、`--similar 20` で大まかに分ける）。
- 範囲を絞る: `--from 50 --to 70`（秒）
- 出力（`local-data/work/<FBX名>/candidates/`）:
  - `candidates_01.png`… 一覧画像。太枠がグループの代表。ラベルは「候補ID 秒」「グループ 動きの量」
  - `candidates.md` 一覧表（秒・フレーム・グループ・似ている代表との差）
- 時間: 候補1件あたり約10秒（48件で8分前後）。

**一度作った候補は再利用できます。毎回 inspect を実行する必要はありません。**

- 同じFBX・同じ設定でもう一度 `npm run inspect` を実行すると、作り直さずに前回の結果の場所を表示して終わります（1秒未満）。
- 一覧画像（`candidates_01.png`…）と一覧表（`candidates.md`）は、そのまま何日でも使えます。採用（③以降）に inspect の再実行は不要です。
- 作り直されるのは、FBXか作業用の分身（`local-data/gvrm/` の先頭）が変わったときだけです。ファイル名・サイズ・更新日時を前回と比べるので、同じ名前のファイルに差し替えた場合も作り直されます。わざと作り直すなら `--force`。
- `--from`・`--to`・`--max`・`--similar` を付けた結果は、別のフォルダ（例: `candidates_from50_to70/`）に保存され、全体の結果を消しません。

**自動の候補は取りこぼしがあります。** 全体を一定間隔で見るには:

```bash
npm run survey -- --fbx otuge-all-motions.fbx --step 2          # 2秒ごと（全体）
npm run survey -- --fbx otuge-all-motions.fbx --from 55 --to 65 --step 0.25   # 細かく
```

## ② 見比べて採用する時刻を決める

- 一覧画像を見て、使いたいポーズの **秒** を決めます。同じグループからは基本1つ（似たポーズの重複を避ける）。
- 手で動かして確かめたいとき:

```bash
npm run viewer
```

表示されたURL（`http://127.0.0.1:8787/viewer.html`）をChrome/Edgeで開き、スライダーと「±1f」で時刻を合わせ、「抽出コマンドをコピー」を押します。終わったら `Ctrl+C`。

採用したポーズは `local-data/selection.md` に「poseId・秒・選んだ理由」をメモしておくと、後で納品書に写せます。

## ③ 静止ポーズJSONを作る

```bash
npm run extract -- --fbx otuge-all-motions.fbx --t 60.767 --pose-id pose_plank_6077
```

- **poseId の付け方**: `pose_<ポーズを表す英単語>_<秒×100の4桁>`（例: 60.767秒のプランク → `pose_plank_6077`）。英小文字・数字・`_` だけ。
- 時刻は自動でフレーム（30fpsなら1/30秒）に合わせます。
- 出力: `local-data/work/poses/<poseId>.json`（静止ポーズ）、`<poseId>.source.json`（抽出元の記録）、`checks/<poseId>_extract_check.png`（元のモーションとの比較。**一致度 0.97 以上で合格**）
- 同じ poseId を作り直すときは `--force`。

## ④ カメラを決める

```bash
npm run cameras -- --pose-id pose_plank_6077
```

- 9方向（`front`・`left30`・`right30`・`left60`・`right60`・`left90`・`right90`・`front_high`・`front_low`）で、全身が入るよう自動で合わせて撮ります。`left` は分身の左手側から撮る意味です。
- `local-data/work/cameras/<poseId>/_compare.png` を見て選び、採用します:

```bash
npm run cameras -- --pose-id pose_plank_6077 --pick left90
```

→ `local-data/work/cameras/pose_plank_6077.json` に保存されます。

- 微調整したいとき: `local-data/work/cameras/<poseId>/left90.json` をコピーして `position`（カメラの位置）・`lookAt`（注視点）・`fov`（画角、小さいほど望遠）を直し、`--try <そのファイル>` で試し撮り。`npm run viewer` の「静止ポーズ」表示でドラッグして「今のカメラをJSONにする」も使えます。
- 画角を変えて全体をやり直す: `--fov 28`、余白を変える: `--margin 0.15`（初期値0.08）。

## ⑤ 原案・時間帯を書く（ポーズ定義JSON）

1. `local-data/delivery-draft/` を作り、`templates/pose-manifest.template.json` を `local-data/delivery-draft/pose-manifest.json` としてコピーします。
2. `local-data/work/poses/<poseId>.json` を `local-data/delivery-draft/poses/` にコピーします。
3. `pose-manifest.json` を書きます（記入済みの例: `examples/delivery-sample/pose-manifest.json`、項目の意味: [DELIVERY.md](DELIVERY.md)）。
   - `poses[]`: ポーズ1つにつき1件。`sourceLabel`・`frameSeconds` は `<poseId>.source.json` から写す。
   - `scenarios[]`: 原案1つにつき1件。**1つのポーズに何件でも**。`camera` には `local-data/work/cameras/<poseId>.json` の中身を貼る。
4. `backgroundId` はすべて共通ID `bg_cheki_abstract` にします。**背景画像は作らなくてよい**です（チェキの背景は、アプリが6種類の抽象背景からオツゲごとに決めます。2026-12-12 決定）。
5. 伝えたいメモがあれば `local-data/delivery-draft/notes.md` に書きます（納品zipに入ります）。
6. 検査します:

```bash
npm run validate -- local-data/delivery-draft/pose-manifest.json
```

「合格」と出るまで直します。エラーの文に直し方が書いてあります。

## ⑥ 分身で描画検証する

```bash
npm run check -- --manifest local-data/delivery-draft/pose-manifest.json
```

- すべてのシチュエーション × すべての分身（`local-data/gvrm/` の全員）でチェキ画像を作ります。確認だけなら1人分でもできます。
- 同じ内容のGVRMを別名で置いた場合は、1人分として数えます。
- `local-data/work/checks/<scenarioId>_r<版>/_sheet.png` を見て確認します。
  - **見切れ**（手足や頭が写真の端で切れる）・**写っていない** は赤枠。カメラを選び直します。
  - 体型が違う2人でも全身が収まり、背景と合っていること（正式納品の前に、必ず2人分で確認します）。
  - 「現在の本番方式」の列は参考です。通常は正しい姿勢と一致します（[README の既知の課題](README.md#既知の課題デザイナーの作業には影響しない)）。
- 1ポーズだけ先に試す: `npm run check -- --pose-id pose_plank_6077 --background bg_gym_morning`

## ⑦ 納品物を作ってBE担当へ渡す

```bash
npm run pack -- local-data/delivery-draft/pose-manifest.json --name pose-delivery_20261213
```

- 検査 → 描画検証 → `local-data/delivery/pose-delivery_20261213/` と `.zip` を作ります。
- **正式納品には、内容の異なる分身2人分での描画検証が必要です。** 1人分しかないとエラーになり、何も作りません。
- 2人目がまだいない段階で途中経過を渡すときは、**仮納品**にします。納品書に「仮納品（検証不足）」と、検証した人数が書かれます。
  ```bash
  npm run pack -- local-data/delivery-draft/pose-manifest.json --provisional
  ```
- 同じ名前の納品物がすでにある場合（同じ日の再納品など）は、`_2`・`_3` を付けた名前で作ります。**前回の納品物は消しません。** 途中で失敗した場合も、前回の納品物はそのまま残ります。
- `--name` に使えるのは英数字・`_`・`-` だけです（英数字で始まり、64字以内）。
- `DELIVERY.md`（納品書）を開いて、件数・注意・描画検証の結果を確認します。
- zip を **Git以外の方法**（チームで決めたファイル共有）でBE担当へ渡します。Gitにコミットしない・Issueに添付しない（分身の画像が入っているため）。
- 追加・修正の納品は、manifest に追記して同じ手順で zip を作ります。古い納品物が不要になったら、自分で `local-data/delivery/` から削除します（ツールは削除しません）。

## 作業が終わったら

- 分身（`local-data/gvrm/`）は作業終了後に削除します。
- `local-data/` の残りは、次の納品まで残してかまいません。
