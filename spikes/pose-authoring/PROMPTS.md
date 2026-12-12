# Claude Codeに貼る作業用プロンプト

**`spikes/pose-authoring/` でClaude Codeを起動** し（`cd spikes/pose-authoring` → `claude`）、下のプロンプトを貼ります。`〈 〉` の部分は自分の内容に書き換えてください。

画像（分身が写っている）は Claude Code に見せず、自分で開いて確認します（[WORKFLOW.md の「画像を自分の目で確認する」](WORKFLOW.md#画像を自分の目で確認する)）。Claude Code には、見た結果を言葉で伝えてください。

## 0. 最初に貼るプロンプト（毎回の作業の始めに）

```
このフォルダ（spikes/pose-authoring/）のツールで、オツゲのポーズ選定とオツゲ原案の制作をします。
最初に CLAUDE.md・README.md・WORKFLOW.md・DELIVERY.md を読んでください。

守ること:
- 作業はこのフォルダの中だけで行い、変更・作成してよいのは local-data/ の中だけ
- local-data/ の素材と出力はGitにコミット・プッシュしない
- 共有のSupabaseやAPI、外部のサービスに接続しない
- local-data/ の画像・分身（.gvrm）・zip は開かない（分身は個人の素材で、開くと外部に送信されるため）。
  画像はパスと開き方を教えてくれれば私が自分で見る。説明は candidates.md や JSON、コマンドの表示などテキストから行う
- ポーズの採用・原案の文章は私が決める。候補や案は出してよいが、勝手に確定しない
- 結果は平易な日本語で説明する

まず npm run doctor を実行して、準備ができているか教えてください。
```

## 1. 初回の環境構築

```
spikes/pose-authoring/SETUP.md の手順で環境を作ってください。
素材は 〈受け取った素材の場所。例: ダウンロードフォルダ〉 にあります。
FBX は local-data/fbx/、分身（.gvrm）は local-data/gvrm/ にコピーしてください（移動ではなくコピー）。
最後に npm run doctor の結果を教えてください。
```

## 2. 候補を抽出する

```
local-data/fbx/〈otuge-all-motions.fbx〉 からポーズ候補を抽出してください（npm run inspect）。
前回の結果があれば再利用してください（--force は付けない）。
終わったら一覧画像の場所と開き方を教えて、candidates.md から、グループの数・各グループの代表の秒数・動きの量を表にまとめてください。
画像は私が見ます。
自動の候補で漏れがないか確かめたいので、npm run survey で全体の一覧画像も作ってください（すでにあれば場所だけ教えてください）。
```

範囲を絞る・細かく見るとき:

```
〈55〉〜〈65〉秒のあたりを 0.25秒刻みで撮った一覧画像を作ってください（npm run survey）。
```

## 3. 採用するポーズを抽出する

```
次のポーズを採用します。それぞれ静止ポーズJSONを作り（npm run extract）、抽出の確認画像の場所と一致度を教えてください。
- 〈60.767〉秒 → poseId 〈pose_plank_6077〉（〈プランク〉）
- 〈19.300〉秒 → poseId 〈pose_xxx_1930〉（〈説明〉）
一致度が0.97未満のものがあれば教えてください（確認画像は私が見ます）。
採用したものは local-data/selection.md に表で記録してください（poseId・秒・FBX・私が伝えた理由）。
```

## 4. カメラを決める

```
〈pose_plank_6077〉 のカメラを撮り比べてください（npm run cameras）。比較画像の場所と開き方を教えてください。
見切れの有無と余白の数値（コマンドの表示）も表にしてください。
```

選んだ後:

```
〈pose_plank_6077〉 は 〈left90〉 を採用します（--pick）。
〈もう少し寄せて、頭の上の余白を減らしたい〉 ので、微調整したカメラも試し撮りしてください（画像は私が見ます）。
```

## 5. 原案・シチュエーションを書く

```
local-data/delivery-draft/ に納品用のポーズ定義JSONを用意してください（WORKFLOW.md の⑤）。
templates/pose-manifest.template.json をもとに、採用済みのポーズ（local-data/work/poses/）をすべて poses[] に入れ、
sourceLabel・frameSeconds は .source.json から写してください。静止ポーズJSONは delivery-draft/poses/ にコピーしてください。

出典: 〈FBX制作者の名前・元素材（例: Mixamo）・確認日〉。確認済みなら licenseStatus は confirmed、未確認なら pending。

シチュエーションは次のとおりです（原案は私の文章をそのまま使ってください。120字を超えたら教えてください）:
- 〈pose_plank_6077〉 / scenarioId 〈scn_plank_morning_gym〉 / 背景 bg_cheki_abstract（共通） / 時間帯 〈06:00〜09:55〉 / カメラ 〈採用済みのもの〉
  説明: 〈両手を床について体をまっすぐ伸ばし、腕立て伏せの姿勢で静止しているポーズ〉
  原案: 〈……〉
- 〈同じポーズの別シチュエーション〉 …

書けたら npm run validate で検査し、エラーと注意を説明してください。
```

原案の案出しを手伝ってほしいとき（確定は自分で）:

```
〈pose_plank_6077〉（〈説明〉）の原案の案を、〈朝・ジム〉 の状況で3つ出してください。
条件: DELIVERY.md の「文章の書き方」の draftBody の規則どおり（第三者視点の観察文、原則1文、常体・断定調、15〜40字程度、日付・時刻を書かない、「〜しそう」などの推量や教訓・助言で締めない、説明と矛盾しない日常の一瞬と妙な具体性）。
案を出すだけで、manifest には書かないでください。
```

## 6. 描画検証

```
local-data/delivery-draft/pose-manifest.json で描画検証をしてください（npm run check）。
シチュエーションごとの一覧画像の場所と開き方、見切れや写っていないものがあるか（コマンドの表示と local-data/work/checks/_last-check.json から）を教えてください。画像は私が見ます。
「現在の本番方式」の列は既知の課題なので、判断は「正しい姿勢」の列で行ってください。
```

## 7. 納品物を作る

```
local-data/delivery-draft/pose-manifest.json から納品物を作ってください（npm run pack、--name pose-delivery_〈20261213〉）。
できたzipの場所とサイズ、DELIVERY.md の要点（件数・注意・描画検証の結果）を教えてください。
zip はGitに入れず、私が手で渡します。
分身が1人分しかなくてエラーになった場合は、勝手に --provisional を付けず、私に確認してください。
```

## 困ったとき

```
〈エラーの全文〉
このエラーが出ました。原因と直し方を教えてください。spikes/pose-authoring/ の外のファイルは変更しないでください。
```
