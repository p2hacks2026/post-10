# ポーズの登録（納品物 → SQL → DB）

デザイナーの納品物（pose-authoring の `npm run pack` が作るzip）を、`public.pose_versions` に登録する手順です。BE担当（`issy-088`）向け。仕様の正本は [ポーズの描画データ契約](../../specs/002-oracle-web-mvp/contracts/pose-render.md#正式なポーズの一括登録)。

- `build-pose-sql.mjs` は **SQLを作るだけ** で、DBには接続しません。適用は人が行います（ローカルDB → 共有環境）。
- 必要なもの: Node.js 22 以上（追加のインストールは不要）。ローカルDBでの確認には、起動済みのローカル Supabase（`supabase_db_otuge`）。
- 納品物・生成SQLは **Gitに入れません**。リポジトリの外（例: `~/otuge-deliveries/`）で扱います。`scripts/poses/out/` も使えます（Gitの対象外）。リポジトリの中でGitの対象になる場所を `--out` に指定すると、ツールが拒否します。

## 全体の流れ

| # | やること | 確認できる結果 |
| --- | --- | --- |
| 1 | zipを展開する | `pose-manifest.json`・`poses/`・`check-results.json` がある |
| 2 | 納品物を検査してSQLを作る | 件数・配信対象外の理由が表示され、`.sql` ができる |
| 3 | ローカルDBに適用して確認する | 末尾の確認用SELECTに今回のシナリオが表示される |
| 4 | 背景の確認（背景画像の受け渡しは不要） | FEの抽象背景（PR #72）が配信されている |
| 5 | 共有環境に適用する（SQL Editor） | 同じ確認用SELECTの結果が手順3と一致する |
| 6 | 旧ポーズを抽選から外す（初回だけ） | 有効な行がすべて描画情報つきになる |

## 1. zipを展開する

リポジトリの外の作業フォルダで:

```bash
mkdir -p ~/otuge-deliveries && cd ~/otuge-deliveries
unzip ~/Downloads/pose-delivery_20261213.zip        # → pose-delivery_20261213/ ができる
ls pose-delivery_20261213                           # pose-manifest.json poses/ check-results.json DELIVERY.md ...
```

- `DELIVERY.md`（納品書）の「種別」が **正式納品** であることを確認します。仮納品は登録の対象外です（確認用に入れる場合は後述）。
- `previews/` には分身（個人の素材）の画像が入っています。共有・公開しないでください。AIツールにも見せないでください。

## ポーズとシナリオの記入例

[架空の完全なJSON例](../../spikes/pose-authoring/examples/delivery-sample/pose-manifest.json) では、`poses[]` の素材を `scenarios[]` の2件から参照しています。次は各定義の最小構成を示す、配信対象外の例です。

```json
{
  "manifestVersion": 1,
  "poses": [{
    "poseId": "pose_fixture_standing",
    "staticPoseFile": "poses/standing.json",
    "sourceLabel": "synthetic-fixture:standing",
    "frameSeconds": 0,
    "licenseStatus": "pending",
    "licenseNote": "架空の記入例。配信対象外。",
    "creditText": "OTUGE test fixture"
  }],
  "scenarios": [{
    "scenarioId": "scn_fixture_standing_evening",
    "poseId": "pose_fixture_standing",
    "revision": 1,
    "description": "正面を向いて立つ。",
    "draftBody": "立っている。",
    "backgroundId": "bg_dev_gradient",
    "cameraId": "cheki_fullbody_angle",
    "camera": {
      "width": 672, "height": 928, "fov": 34, "near": 0.01, "far": 100,
      "position": [1.38, 0.88, 3.45], "lookAt": [0, 0.8, 0], "scaleWithAvatar": false
    },
    "windowStart": "17:00",
    "windowEnd": "19:55",
    "active": false
  }]
}
```

- 素材を追加する場合は `poses[]` に新しい `poseId` と骨格ファイルを追加します。骨格ファイルには `format`・`coordinateSystem`・`hipsPosition`・`bones` を記入し、`staticPoseFile` の相対パスに置きます。[静止ポーズJSONの例](../../spikes/pose-authoring/examples/delivery-sample/poses/pose_dev_apose.json)
- シナリオを追加する場合は新しい `scenarioId` と `revision: 1` を割り当てます。既存の `poseId` を参照できます。時間帯はJSTで両端を含む5分刻みです。両方 `null` なら終日、開始が終了より後なら日付をまたぐ時間帯です。
- 原案は1〜120字の平文1行です。日時は表示時に付くため、原案には書きません。短い原案も使えます。
- Gitにはツール、契約、手順、架空fixtureを入れます。正式マニフェストと生成SQLはアクセスを限定した共有先に置き、適用履歴と入力の指紋を残す方針を提案します。本人GVRM・PLY・FBX・本人画像や未確認素材もGit管理外です。

## 2. 納品物を検査してSQLを作る

リポジトリ直下で、先に `--validate-only` で件数・有効化予定のIDを確認します。次に `--out` でSQLを生成します。

```bash
manifest=~/otuge-deliveries/pose-delivery_20261213/pose-manifest.json
node scripts/poses/build-pose-sql.mjs --manifest "$manifest" --validate-only
node scripts/poses/build-pose-sql.mjs --manifest "$manifest" \
  --out ~/otuge-deliveries/pose-delivery_20261213.register.sql
```

表示の例:

```
納品の種別: 正式納品
ポーズ（素材）: 8件
シナリオ: 12件（版 12件）
配信対象の予定: 11件
配信対象外: 1件
  - 出典未確認（licenseStatus が confirmed ではない）: 1件
出典未確認の素材: 1件（pose_plank_6077）
背景: FEの抽象背景（オツゲIDで背景と切り出し位置が決まる）。backgroundId は互換のため記録: bg_cheki_abstract（共通ID）
SQLを保存しました: /home/…/pose-delivery_20261213.register.sql
```

### 検査の内容

検査の規則（形式・原案の字数・時間帯・カメラ・骨格データなど、DBの制約と同じもの）は pose-authoring の `validateManifest`（`spikes/pose-authoring/src/manifest.mjs`）を共有しています。登録時は共通検査に加えて、入力サイズ、正規化前の骨格、原案の日時・禁止形式・未置換プレースホルダーを検査します。このツールが追加で確かめること:

| 項目 | 結果 |
| --- | --- |
| 納品フォルダの外のファイル（`../`・絶対パス・外を指すリンク） | エラー |
| 静止ポーズJSONが無い・JSONとして壊れている | エラー |
| 検証記録 `check-results.json` が無い／種別が無い | エラー（`--allow-provisional` なら全件を配信対象外で受け付ける） |
| `--allow-provisional` を付けた正式納品（`deliveryMode: formal`） | 確認用として全件を配信対象外にする（出典確認済み・背景あり・分身2人分でも）。表示の種別は「正式納品の形式（--allow-provisional のため確認用。すべて配信対象外）」 |
| 仮納品（`deliveryMode: provisional`） | エラー（`--allow-provisional` なら全件を配信対象外で受け付ける） |
| 正式納品の検証記録が manifest と合わない: 検証記録にないシナリオ、同じシナリオ・版の結果の重複、素材（`poseId`）・背景（`backgroundId`）の不一致、異なるGVRM名の結果が2件未満、`avatars` の形式の崩れ（`gvrm` が無い、`clipped`・`empty` が true/false でない・値が無い） | エラー。デザイナーに `npm run pack` のやり直しを依頼する（納品後に manifest を書き換えた場合などに起こる）。GVRM本体は不要で、内容の重複の検査は制作ツール側で行う |
| 描画検証で見切れ・写っていない分身がある | そのシナリオを配信対象外にする |
| 背景画像が納品物に無い | 配信対象の条件にしない（背景はFEの抽象背景）。`backgrounds/` が入っていれば「使われません」と警告する |
| `licenseStatus` が `confirmed` ではない | その素材のシナリオをすべて配信対象外にする |
| 同じシナリオの複数の版が入力にある | 最新の有効版だけを配信対象にする |

エラーが1件でもあれば、SQLは作りません（終了コード1）。警告は一覧で表示されます。

オプション:

| オプション | 意味 |
| --- | --- |
| `--validate-only` | ファイルを書かず、件数・有効化予定ID・警告を表示する |
| `--allow-provisional` | **確認用の登録**。仮納品・検証記録なしの納品物も受け付ける。納品物の種別（正式納品の形式を含む）・出典・背景・検証人数に関係なく、新しく登録する行はすべて `is_active = false`。登録済みの行の `is_active` は変えないので、配信中の版には影響しない |
| `--known-backgrounds a,b` | 以前の背景方式の指定。互換のため受け付けるが、結果は変わらない（警告だけ） |
| `--force` | 出力先のファイルがすでにあっても上書きする |

配信対象にできるのは、`npm run pack` で作った正式納品（検証記録 `check-results.json` があり、内容の異なる分身2人分で描画検証したもの）だけです。登録担当者の判断で検証記録を省く方法はありません（以前の `--manifest-only` は廃止しました。指定するとエラーになります）。

同じ納品物からは、いつ・どこで実行しても同じSQLができます（生成日時や絶対パスを含めない）。SQLの冒頭には入力の指紋（sha256）と、行ごとの配信対象・対象外の理由が書かれています。

### SQLがすること（1つのトランザクション）

1. 同じ素材ID（`display_settings.poseId`）の登録済みの行と骨格データが違えば、エラーで中止する
2. 同じシナリオID・版の登録済みの行と内容（不変項目、時間帯、利用条件、クレジット）が違えば、エラーで中止する。同じ内容なら何もしない（**何度実行しても同じ結果**）
3. 各行が登録後に配信対象になるかを決める。同じシナリオの、より新しい配信中の版がすでにある場合は配信対象外で入れる（**古い版のSQLを後から実行しても、配信中の最新版を壊さない**）
4. 配信対象になる最新版があるシナリオだけ、古い版を `is_active = false` にする（**出典未確認・仮納品・検証記録なしの新しい版を入れただけでは、配信中の旧版はそのまま**）
5. 新しい行を登録する（4. を先に行うのは、DBの「1シナリオ1有効版」の一意制約（`0008`）を満たすため）
6. 1つのシナリオに配信対象の版が2つ以上残っていれば、エラーで中止する

既存の行は削除しません。既存の行で変えるのは `is_active` だけです（不変トリガーの対象外の列）。途中でエラーになった場合は、それまでの変更もすべて取り消されます。

## 3. ローカルDBに適用して確認する

リポジトリ直下で（ローカル Supabase が起動していること）:

```bash
docker exec -i supabase_db_otuge psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
  < ~/otuge-deliveries/pose-delivery_20261213.register.sql
```

- 成功すると最後に `COMMIT` と、確認用SELECTの2つの表が表示されます。
  - 確認1: 今回のシナリオの全版。`is_active` が `t` の行が配信対象で、シナリオごとに多くて1件です。
  - 確認2: 抽選対象の行数（`active_with_render` が描画情報つき、`active_legacy` が旧ポーズ）。
- `ERROR:` が出た場合は何も変わっていません。メッセージに理由が書かれています（例: `scn_x rev1 は登録済みで、内容が違います（draft_body（原案））。内容を変えるときは revision を上げてください`）。
- 同じSQLをもう一度実行しても、結果は変わりません。
- 画面での確認: FE（`npm run dev`、実API接続）でオツゲを表示するか、`GET /fortunes/latest` の `render.pose` を確認します。FEの静止ポーズ適用にVRM 0.0向けの修正が入るまでは、姿勢が崩れて見えます（[FE引き継ぎ](../../spikes/pose-authoring/handoff/FE-renderStill-VRM0.md)）。

ローカルDBを元に戻したいときは、後述の「誤登録時の復旧」と同じ操作をします（開発用のローカルDBなら `npx supabase db reset` で初期化もできますが、ローカルの開発データがすべて消えます）。

## 4. 背景の確認（背景画像の受け渡しは不要）

2026-12-12 のPO決定で、チェキの背景はFEに組み込んだ6種類の抽象背景を使い、オツゲIDから背景画像と切り出し位置を決める方式になりました（同じオツゲは別端末でも同じ背景。選んだ結果はDBに保存しない。PR #72。[ポーズの描画データ契約「背景」](../../specs/002-oracle-web-mvp/contracts/pose-render.md#背景)）。

- デザイナーから背景画像を受け取ってFEへ渡す作業はありません。`backgroundId` はDB・APIの互換のために記録されるだけで、FEは背景の選択に使いません。新しい納品は共通ID `bg_cheki_abstract` を推奨します（ほかのIDでもエラーにはなりません）。
- 登録ツールは、個別の背景画像が無いことを理由に配信対象外にしません。納品物に `backgrounds/` が入っていても使いません（警告が出ます）。
- 以前の `--known-backgrounds` は指定しても結果が変わりません（警告だけ）。
- 抽象背景の素材の出典・利用条件は、FE側の背景素材の管理（`frontend/src/assets/avatar-backgrounds/`）で確認します。ポーズの登録の条件ではありません。
- PR #72 がFEに配信される前に登録した場合、背景はFEの以前の既定（グラデーション）で表示されます（エラーにはなりません）。

## 5. 共有環境に適用する（手動）

共有の Supabase には、`issy-088` が SQL Editor で適用します（このツールもCIも共有環境には接続しません）。

1. 事前に確認する
   - 共有環境にマイグレーション `0008_pose_selection.sql` までが適用済みであること（[引き継ぎ資料](../../specs/002-oracle-web-mvp/implementation-handoff.md#開発環境の状況)）
   - 手順3のローカルDBで成功していること
   - 抽象背景の方式（PR #72）のFEが配信されていること（手順4。未配信でもグラデーションで表示され、エラーにはならない）
2. 適用前の状態を控える（SQL Editor で実行し、結果をCSVで保存）:
   ```sql
   SELECT pose_id, revision, is_active, display_settings->>'poseId' AS material_pose_id
   FROM public.pose_versions ORDER BY pose_id, revision;
   ```
3. 生成した `.sql` の全文を SQL Editor に貼り、Run を押します。
   - 1つのトランザクションなので、エラーの場合は何も変わりません。エラー文を読んで、納品物を直してから作り直します。
4. 結果の「確認1」「確認2」が、ローカルDB（手順3）の結果と一致することを確認します。
   - 共有環境に以前の版や旧ポーズがある場合、行数は違うことがあります。今回のシナリオの `is_active` を確認してください。
5. アプリでオツゲを表示し、新しいポーズが抽選されることを確認します（翌日の生成分から反映。公開済みのオツゲは元のポーズ版のまま）。

## 6. 旧ポーズを抽選から外す（初回だけ）

描画情報のない旧ポーズ（`pose_001` など）が有効なままだと、抽選されたときに静止画が描けません。描画情報つきのポーズが有効になった後で、[`supabase/seeds/dev/dev_disable_legacy_poses.sql`](../../supabase/seeds/dev/dev_disable_legacy_poses.sql) と同じ操作をします（描画できるポーズが1件も無い場合は、何もせずに中止する作りです）。

開発用Aポーズも、正式素材が有効で、共有環境で新規生成・最新オツゲの表示を確認した後に抽選から外します。対象は `display_settings->>'poseId' = 'pose_dev_apose'` の有効行です。更新する列は `is_active` です。

## 新しい版への差し替え

内容（原案・説明・時間帯・カメラ・背景・骨格）を変えるときは、**同じ scenarioId で revision を上げた行** を追加します。登録済みの版は書き換えられません（DBの不変トリガー）。

1. デザイナーが manifest の `scenarios` に `revision: 2` の行を追記して、正式納品を作り直す（`revision: 1` の行は残してよい）
2. 手順2〜5と同じ
   - 版2が配信対象で入ると、版1は自動で配信対象外になります
   - 版2が出典未確認・仮納品の場合は、版1が配信されたままです
3. 骨格（ポーズの姿勢）を変える場合は、新しい `poseId` にします（同じ `poseId` で骨格が違うとエラー）

配信を止める場合は、下の「誤登録時の復旧」の方法で配信中の版を `is_active = false` にします。無効な新版の登録だけでは、旧版の配信は継続します。

## 誤登録時の復旧

行は削除しません。オツゲの枠（`fortune_slots`）と生成の入力記録（`fortune_generation_inputs`）が `pose_versions` の行を参照しているためです。配信対象から外す（`is_active = false`）ことで復旧します。`is_active` は不変トリガーの対象外なので、いつでも変えられます。

```sql
BEGIN;
-- 1) 誤って登録した版を配信対象から外す（scenarioId と revision を指定）
UPDATE public.pose_versions SET is_active = false
WHERE pose_id = 'scn_xxx' AND revision = 2;

-- 2) 必要なら、直前に配信していた版を戻す
UPDATE public.pose_versions SET is_active = true
WHERE pose_id = 'scn_xxx' AND revision = 1;

-- 3) 確認（シナリオごとに有効な版が多くて1件）
SELECT pose_id, revision, is_active FROM public.pose_versions WHERE pose_id = 'scn_xxx' ORDER BY revision;
COMMIT;
```

- 素材（`poseId`）ごとまとめて外す場合: `UPDATE public.pose_versions SET is_active = false WHERE display_settings->>'poseId' = 'pose_xxx';`
- 誤った内容の版は残したまま、正しい内容を新しい版として登録し直します（同じ版番号では登録し直せない）。
- 復旧後に同じ登録SQLを再実行しても、外した版は配信対象に戻りません（登録済みの行の `is_active` を戻すことはしない作り）。
- 本当に削除が必要な場合（ローカルDBでの試験など）は、参照がないことを確認してから行います:
  ```sql
  SELECT count(*) FROM public.fortune_slots WHERE pose_version_id IN (SELECT id FROM public.pose_versions WHERE pose_id = 'scn_xxx');
  SELECT count(*) FROM public.fortune_generation_inputs WHERE pose_version_id IN (SELECT id FROM public.pose_versions WHERE pose_id = 'scn_xxx');
  ```

## 利用条件の確認と有効化

素材の制作者と登録担当者が、骨格の抽出元・アプリ内での公開と加工・再配布の可否・必要なクレジットを確認し、根拠と確認者をチームの限定共有先に記録します。確認者が `licenseStatus: "confirmed"` とし、`licenseNote` と `creditText` を記入します。確認前は `pending` を使います。

未確認の版が既に登録済みの場合は、対象シナリオの `revision` を上げ、今回の入力には新しい版だけを含めて検証・登録します。旧版はDBに保持します。同じID・版で利用条件やクレジットを変更すると登録は中止します。

## 仮納品を確認用に入れる

```bash
node scripts/poses/build-pose-sql.mjs --manifest <仮納品>/pose-manifest.json --out <出力先>.sql --allow-provisional
```

すべて `is_active = false` で登録され、配信中の版には影響しません。ローカルDBでの確認用です。

- **POが仮納品として受け取った納品物には、必ず `--allow-provisional` を付けます。** 納品物の中身が正式納品の形式（`check-results.json` の `deliveryMode: formal`、分身2人分）でも、出典確認済みでも、全件が配信対象外になります。表示とSQLの冒頭に「正式納品の形式（--allow-provisional のため確認用。すべて配信対象外）」と出ます。
- 仮納品は共有環境には登録しません（ローカルDBでの確認だけ）。
- 確認用に登録した版を、あとで同じ revision のまま `--allow-provisional` なしで登録しても配信対象にはなりません（登録済みの行の `is_active` は登録SQLでは変えない）。また、内容が違えばエラーで中止します。正式納品が届いたら、**ローカルDBに確認用の版がある場合は revision を上げて** 登録します。

## テスト

リポジトリ直下で:

```bash
node --test scripts/poses/                     # 単体テスト（DBに接続しない）
OTUGE_POSE_SQL_DB_CONTAINER=supabase_db_otuge node --test scripts/poses/pose-sql.db.test.mjs   # DBテスト（約45秒）
```

- 試験データは架空のポーズだけです（`spikes/pose-authoring/examples/delivery-sample` と `fixtures/`）。
- DBテストは、ローカル Supabase のコンテナの中に一時的なデータベース `otuge_pose_sql_test_<番号>` を作り、全マイグレーションを適用して試験し、最後に削除します。普段の開発データ（`postgres` データベース）には触れません。
- BE CI はこの登録ツールの単体・DBテストと、生成SQLの適用後に最新オツゲを取得するHTTPテストを実行します。

## ファイル

| ファイル | 内容 |
| --- | --- |
| `build-pose-sql.mjs` | コマンド（引数・出力先の確認・結果の表示） |
| `pose-sql.mjs` | 納品物の検査（`planDelivery`）とSQLの生成（`generateSql`） |
| `pose-sql.test.mjs`・`pose-sql.db.test.mjs` | 単体テスト・DBテスト |
| `fixtures/` | 試験用の検証記録・納品フォルダの作成・DBテスト用の auth/storage の代わり |
