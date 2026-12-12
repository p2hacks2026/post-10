# 納品データの形と規則

デザイナーからBE担当へ渡すデータの定義です。新しい形式は作らず、既存の仕様 [ポーズの描画データ契約](../../specs/002-oracle-web-mvp/contracts/pose-render.md)（「正式なポーズの一括登録」の **ポーズ定義JSON**）に従います。`npm run validate` はDBの制約（`0001`・`0003`・`0005` マイグレーション）と同じ規則で検査します。

## 納品物（`npm run pack` が作るzip）

```
pose-delivery_YYYYMMDD/       ← 同じ日の2回目以降は pose-delivery_YYYYMMDD_2/ …。仮納品は pose-delivery-provisional_YYYYMMDD/
├── pose-manifest.json       ← ポーズ定義JSON（本体）
├── poses/
│   ├── <poseId>.json        ← 静止ポーズJSON（DBに入る形に正規化済み）
│   └── <poseId>.source.json ← 抽出元の記録（FBX名・クリップ・秒・フレーム・抽出確認の結果）。DBには入れない
├── backgrounds/<backgroundId>.png  ← 背景画像（FEで組み込む）
├── previews/
│   ├── <scenarioId>_r<版>__<分身>.png  ← 背景と合成したチェキ画像（正しい姿勢）。分身ごと
│   └── <scenarioId>_r<版>__sheet.png  ← 検証した分身と「現在の本番方式」を並べた一覧
├── check-results.json       ← 描画検証の数値（納品の種別・検証した分身の数・見切れ・余白・本番方式との一致度）
├── DELIVERY.md              ← 納品書（種別・件数・一覧・検査と描画検証の結果・検証した分身の数）
└── notes.md                 ← デザイナーのメモ（任意。背景の出典など）
```

**previews/ には分身（個人の素材）が写っています。** BE担当以外に渡さない・公開しないでください。

### 正式納品と仮納品

| 種別 | 作り方 | 描画検証 | BE担当の扱い |
| --- | --- | --- | --- |
| 正式納品 | `npm run pack -- <JSON>` | 内容の異なる分身2人分以上（足りなければエラー） | 登録の対象 |
| 仮納品 | `npm run pack -- <JSON> --provisional` | 1人分から可。納品書に「仮納品（検証不足）」と人数を明記 | 確認用。登録・配信は正式納品の後 |

どちらの場合も、利用条件が `confirmed` でないポーズは配信対象外（`is_active = false`）として扱います。

## ポーズとシチュエーションの関係

```
poses（素材＝骨格データ）           scenarios（シチュエーション＝原案・背景・時間帯・カメラ）
pose_plank_6077  ─────────────┬──  scn_plank_morning_gym   （朝 06:00〜09:55・ジム背景）
                              ├──  scn_plank_living_night  （夜 20:00〜23:55・部屋背景）
                              └──  scn_plank_anytime       （終日）
pose_wave_0193   ─────────────┬──  scn_wave_station
                              └──  ...
```

- **1つのポーズに複数のシチュエーション（原案）を付けられます。** 各シチュエーションの `poseId` で、どのポーズを使うかを指定します。
- DBでは「シチュエーション1件 ＝ `pose_versions` の1行」になります（列 `pose_id` に scenarioId が入る。仕様どおり）。
- 抽選はシチュエーション単位で均等です。シチュエーションの多いポーズほど出やすくなります。
- 目標は **ポーズ8種類以上**（デザイナーの希望として仕様に記載。上限はなし）。

## pose-manifest.json の項目

### `poses[]`（ポーズ＝素材）

| 項目 | 必須 | 規則 | 入るDB列 | 誰が書く |
| --- | --- | --- | --- | --- |
| `poseId` | ○ | 英小文字・数字・`_` の64字以内。`pose_` で始める。**同じ `poseId` は常に同じ骨格** | `display_settings.poseId` | デザイナー（`npm run extract` で決めた名前） |
| `staticPoseFile` | ○ | manifest からの相対パス | （中身が `display_settings.staticPose`） | ツール（`poses/<poseId>.json`） |
| `sourceLabel` | ○ | 抽出元の記録。`static-pose:<FBX名>@<秒>` | `asset_url` | ツール（`.source.json` の値を写す） |
| `frameSeconds` | ○ | 0以上。小数3桁 | `frame_seconds` | ツール（同上） |
| `licenseStatus` | ○ | `"confirmed"`（確認済み）か `"pending"`（未確認） | （`pending` なら全シチュエーションが配信対象外で登録） | デザイナー |
| `licenseNote` | ○ | 出典と利用条件、確認日・確認相手 | `license_note` | デザイナー |
| `creditText` | ○ | クレジット表記 | `credit_text` | デザイナー |

### `scenarios[]`（シチュエーション）

| 項目 | 必須 | 規則 | 入るDB列 |
| --- | --- | --- | --- |
| `scenarioId` | ○ | 英小文字・数字・`_` の64字以内。`scn_` で始める | `pose_id`（列名は pose_id のまま） |
| `revision` | ○ | 1以上の整数。新規は `1` | `revision` |
| `poseId` | ○ | `poses[]` にある poseId | （`display_settings.poseId`） |
| `cameraId` | ○ | カメラの呼び名（例 `cheki_left30`） | `camera_id` |
| `camera` | ○ | `npm run cameras -- --pick` で保存したJSONをそのまま貼る。672×928（21:29） | `display_settings.camera` |
| `backgroundId` | ○ | 英小文字・数字・`_` の64字以内。`bg_` で始める。背景画像のファイル名と同じ | `display_settings.backgroundId` |
| `description` | ○ | LLMに渡す「ポーズの説明」。体の形と状況を具体的に（下の書き方） | `description` |
| `draftBody` | ○ | オツゲ原案。**120字以内**。日付・時刻は書かない | `draft_body` |
| `windowStart`・`windowEnd` | ○ | 予言の時刻の範囲 `"HH:MM"`。**5分刻み**。両方 `null` で終日。`"22:00"`〜`"02:00"` のように日付をまたいでもよい | `window_start`・`window_end` |
| `active` | ○ | 配信対象にするなら `true` | `is_active`（`licenseStatus` が `confirmed` のときだけ有効） |

`display_settings` 全体は16KiB以下（1ポーズ約1〜3KBなので通常は問題なし）。契約にない項目を足しても登録には使われません（`validate` が注意を出します）。

## 文章の書き方

- **description（ポーズの説明）**: LLMが「チェキに写っている姿勢」を理解するための文です。利用者には表示されません。例: 「両手を床について体をまっすぐ伸ばし、腕立て伏せの姿勢で静止しているポーズ」。
- **draftBody（原案）**: LLMが利用者に合わせて書き直す元の文、かつLLMが使えないときにそのまま表示される文です。BEが先頭に「12月13日 07:35、」のように日時を付けるので、本文に日付・時刻を書かないでください。断定しすぎない予言調（「〜しそう」）。例: 「朝のストレッチ中に体を伸ばすと、頭の中のもやもやが晴れて、今日やるべきことの順番がすっと決まりそう。」
- **時間帯**: 予言の対象時刻（翌日の何時何分の出来事か）の範囲です。原案の内容と合う時間帯にします（朝の話なら朝）。公開時刻（8〜22時）とは関係ありません。

## 出典と利用条件

- FBXの出典（Mixamoなどの元素材、制作者、編集内容）をFBX制作者に確認し、`licenseNote` と `creditText` に書きます。
- 確認が取れたら `licenseStatus: "confirmed"`。取れていなければ `"pending"` のまま納品してかまいません（BE側で配信対象外として登録し、確認後に切り替えます）。
- 背景画像の出典（自作・素材サイト名と規約など）は `notes.md` に書きます。

## 修正するとき

| 直したいもの | 方法 |
| --- | --- |
| 原案・説明・時間帯・カメラ・背景（登録前） | manifest を直して再度 `pack` |
| 同上（BEが登録した後） | 同じ `scenarioId` で `revision` を1つ上げたシチュエーションを追加（古い版はBEが無効化）。登録済みの版は書き換えられない（DBが拒否） |
| 骨格（ポーズの時刻） | **新しい `poseId`** で抽出し直す（例: `pose_plank_6077_fix1`）。同じ `poseId` で骨格を変えない（FEのキャッシュのキーのため） |
| シチュエーションをやめる | `active: false` |

## BE担当側の取り込み（参考）

1. zip を展開し `npm run validate -- <展開先>/pose-manifest.json` で再検査
2. 一括登録スクリプト（[契約](../../specs/002-oracle-web-mvp/contracts/pose-render.md#正式なポーズの一括登録スクリプトは別pr)の `scripts/poses/build-pose-sql.mjs`、#6 で未実装）でSQLを作り、ローカルDBで確認してから共有環境に適用
3. 背景画像を `backgroundId` で FE（`frontend/src/avatar/renderStill.ts` の背景の解決表）へ組み込む
