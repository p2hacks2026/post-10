# ポーズの登録（納品物 → SQL → DB）

デザイナーの納品物（pose-authoring の `npm run pack` が作るzip）を、`public.pose_versions` に登録する手順です。BE担当（`issy-088`）向け。仕様の正本は [ポーズの描画データ契約](../../specs/002-oracle-web-mvp/contracts/pose-render.md#正式なポーズの一括登録スクリプトは別pr)。

- `build-pose-sql.mjs` は **SQLを作るだけ** で、DBには接続しません。適用は人が行います（ローカルDB → 共有環境）。
- 必要なもの: Node.js 22 以上（追加のインストールは不要）。ローカルDBでの確認には、起動済みのローカル Supabase（`supabase_db_otuge`）。
- 納品物・生成SQL・背景画像は **Gitに入れません**。リポジトリの外（例: `~/otuge-deliveries/`）で扱います。`scripts/poses/out/` も使えます（Gitの対象外）。リポジトリの中でGitの対象になる場所を `--out` に指定すると、ツールが拒否します。

## 全体の流れ

| # | やること | 確認できる結果 |
| --- | --- | --- |
| 1 | zipを展開する | `pose-manifest.json`・`poses/`・`check-results.json` がある |
| 2 | 納品物を検査してSQLを作る | 件数・配信対象外の理由が表示され、`.sql` ができる |
| 3 | ローカルDBに適用して確認する | 末尾の確認用SELECTに今回のシナリオが表示される |
| 4 | 背景画像をFE担当へ渡す | FEの背景の解決表に `backgroundId` が入る |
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

## 2. 納品物を検査してSQLを作る

リポジトリ直下で:

```bash
node scripts/poses/build-pose-sql.mjs \
  --manifest ~/otuge-deliveries/pose-delivery_20261213/pose-manifest.json \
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
背景: bg_gym_morning（納品物に画像あり bg_gym_morning.png）、…
背景素材の不足: なし
FEへの組み込みが必要な背景: bg_gym_morning, …
SQLを保存しました: /home/…/pose-delivery_20261213.register.sql
```

### 検査の内容

検査の規則（形式・原案の字数・時間帯・カメラ・骨格データなど、DBの制約と同じもの）は pose-authoring の `validateManifest`（`spikes/pose-authoring/src/manifest.mjs`）を共有しています。デザイナーの `npm run validate` と同じ結果になります。このツールが追加で確かめること:

| 項目 | 結果 |
| --- | --- |
| 納品フォルダの外のファイル（`../`・絶対パス・外を指すリンク） | エラー |
| 静止ポーズJSONが無い・JSONとして壊れている | エラー |
| 検証記録 `check-results.json` が無い／種別が無い | エラー（`--allow-provisional` なら全件を配信対象外で受け付ける） |
| 仮納品（`deliveryMode: provisional`） | エラー（`--allow-provisional` なら全件を配信対象外で受け付ける） |
| 正式納品の検証記録が manifest と合わない: 検証記録にないシナリオ、同じシナリオ・版の結果の重複、素材（`poseId`）・背景（`backgroundId`）の不一致、異なるGVRM名の結果が2件未満、`avatars` の形式の崩れ（`gvrm` が無い、`clipped`・`empty` が true/false でない・値が無い） | エラー。デザイナーに `npm run pack` のやり直しを依頼する（納品後に manifest を書き換えた場合などに起こる）。GVRM本体は不要で、内容の重複の検査は制作ツール側で行う |
| 描画検証で見切れ・写っていない分身がある | そのシナリオを配信対象外にする |
| 背景画像が納品物に無い（既定の `bg_dev_gradient` を除く） | そのシナリオを配信対象外にする（FEに組み込み済みなら `--known-backgrounds bg_a,bg_b`） |
| `licenseStatus` が `confirmed` ではない | その素材のシナリオをすべて配信対象外にする |
| 同じシナリオの複数の版が入力にある | 最新の有効版だけを配信対象にする |

エラーが1件でもあれば、SQLは作りません（終了コード1）。警告は一覧で表示されます。

オプション:

| オプション | 意味 |
| --- | --- |
| `--allow-provisional` | 仮納品・検証記録なしの納品物も受け付ける。すべて `is_active = false` で登録し、配信中の旧版には影響しない |
| `--known-backgrounds a,b` | FEに組み込み済みの背景ID。納品物に画像が無くても不足として扱わない |
| `--force` | 出力先のファイルがすでにあっても上書きする |

同じ納品物からは、いつ・どこで実行しても同じSQLができます（生成日時や絶対パスを含めない）。SQLの冒頭には入力の指紋（sha256）と、行ごとの配信対象・対象外の理由が書かれています。

### SQLがすること（1つのトランザクション）

1. 同じ素材ID（`display_settings.poseId`）の登録済みの行と骨格データが違えば、エラーで中止する
2. 同じシナリオID・版の登録済みの行と内容（不変項目と時間帯）が違えば、エラーで中止する。同じ内容なら何もしない（**何度実行しても同じ結果**）。出典・クレジットだけが違う場合は、登録済みの値を残して通知する
3. 新しい行を登録する。同じシナリオの、より新しい配信中の版がすでにある場合は配信対象外で入れる（**古い版のSQLを後から実行しても、配信中の最新版を壊さない**）
4. 配信対象で登録された最新版があるシナリオだけ、古い版を `is_active = false` にする（**出典未確認・仮納品の新しい版を入れただけでは、配信中の旧版はそのまま**）
5. 1つのシナリオに配信対象の版が2つ以上残っていれば、エラーで中止する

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

## 4. 背景画像をFE担当へ渡す

- 手順2の表示の「FEへの組み込みが必要な背景」と、納品フォルダの `backgrounds/<backgroundId>.png` を、チームで決めたファイル共有でFE担当（`shun-god`）へ渡します。Issueに添付する場合は、背景画像だけにします（`previews/` は渡さない）。
- FE側では `frontend/src/avatar/renderStill.ts` の背景の解決表（`backgrounds`）に `backgroundId` で組み込みます。いまの解決表は色のグラデーションだけなので、画像の背景には FE の対応が必要です。
- 知らない `backgroundId` は、FEでは既定のグラデーションで表示されます（エラーにはならない）。**共有環境への適用（手順5）は、背景がFEに組み込まれてからにします。** 組み込み前に適用すると、背景だけ既定のまま配信されます。
- 背景がFEに組み込み済みで、納品物に画像が入っていない場合は、`--known-backgrounds` でその背景IDを指定します。

## 5. 共有環境に適用する（手動）

共有の Supabase には、`issy-088` が SQL Editor で適用します（このツールもCIも共有環境には接続しません）。

1. 事前に確認する
   - 共有環境にマイグレーション `0005_static_pose_render.sql` 以降が適用済みであること（[引き継ぎ資料](../../specs/002-oracle-web-mvp/implementation-handoff.md#開発環境の状況)）
   - 手順3のローカルDBで成功していること
   - 背景がFEに組み込まれ、FEが配信されていること（手順4）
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

## 新しい版への差し替え

内容（原案・説明・時間帯・カメラ・背景・骨格）を変えるときは、**同じ scenarioId で revision を上げた行** を追加します。登録済みの版は書き換えられません（DBの不変トリガー）。

1. デザイナーが manifest の `scenarios` に `revision: 2` の行を追記して、正式納品を作り直す（`revision: 1` の行は残してよい）
2. 手順2〜5と同じ
   - 版2が配信対象で入ると、版1は自動で配信対象外になります
   - 版2が出典未確認・仮納品の場合は、版1が配信されたままです
3. 骨格（ポーズの姿勢）を変える場合は、新しい `poseId` にします（同じ `poseId` で骨格が違うとエラー）

シナリオを配信からやめる場合は、`active: false` の新しい版を追加するか、下の「誤登録時の復旧」の方法で `is_active = false` にします。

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

## 出典確認後の有効化

`licenseStatus: "pending"` の素材を使うシナリオは、配信対象外で登録されています。利用条件の確認が済んだら、次のどちらかで有効にします。

**A. 新しい版として登録する（推奨。記録が残る）**

1. デザイナー（またはBE担当）が manifest の `poses[]` の `licenseStatus` を `"confirmed"` にし、`licenseNote`・`creditText` を確認結果で更新する
2. その素材を使うシナリオに、内容は同じで `revision` を上げた行を追記する
3. 正式納品を作り直し、手順2〜5で登録する（新しい版が配信対象で入り、古い版は配信対象外のまま）

古い版の行が manifest に残っていても問題ありません（出典・クレジットの違いは、登録済みの値を残して通知されるだけ）。

**B. 登録済みの版をそのまま有効にする（急ぐとき）**

```sql
BEGIN;
-- 出典・クレジットを確認結果に更新する（license_note・credit_text は不変項目ではない）
UPDATE public.pose_versions
SET license_note = '（確認した利用条件）', credit_text = '（クレジット表記）'
WHERE display_settings->>'poseId' = 'pose_xxx';

-- 各シナリオの最新版だけを有効にし、それ以外の版を外す
WITH latest AS (
  SELECT DISTINCT ON (pose_id) pose_id, revision
  FROM public.pose_versions
  WHERE display_settings->>'poseId' = 'pose_xxx'
  ORDER BY pose_id, revision DESC
)
UPDATE public.pose_versions p
SET is_active = (p.revision = l.revision)
FROM latest l
WHERE p.pose_id = l.pose_id;

SELECT pose_id, revision, is_active, license_note FROM public.pose_versions
WHERE pose_id IN (SELECT pose_id FROM public.pose_versions WHERE display_settings->>'poseId' = 'pose_xxx')
ORDER BY pose_id, revision;
COMMIT;
```

B は、背景・見切れの問題がないことを納品書（`DELIVERY.md`）で確認してから行ってください。

## 仮納品を確認用に入れる

```bash
node scripts/poses/build-pose-sql.mjs --manifest <仮納品>/pose-manifest.json --out <出力先>.sql --allow-provisional
```

すべて `is_active = false` で登録され、配信中の版には影響しません。ローカルDBでの確認用です。正式納品が届いたら、**revision を上げて** 登録します（同じ版番号のまま内容が違うと、エラーで中止します）。

## テスト

リポジトリ直下で:

```bash
node --test scripts/poses/                     # 単体テスト（DBに接続しない）
OTUGE_POSE_SQL_DB_CONTAINER=supabase_db_otuge node --test scripts/poses/pose-sql.db.test.mjs   # DBテスト（約45秒）
```

- 試験データは架空のポーズだけです（`spikes/pose-authoring/examples/delivery-sample` と `fixtures/`）。
- DBテストは、ローカル Supabase のコンテナの中に一時的なデータベース `otuge_pose_sql_test_<番号>` を作り、全マイグレーションを適用して試験し、最後に削除します。普段の開発データ（`postgres` データベース）には触れません。
- BE CI（GitHub Actions）はこのフォルダのテストを実行しません。変更したら手元で両方を実行してください。

## ファイル

| ファイル | 内容 |
| --- | --- |
| `build-pose-sql.mjs` | コマンド（引数・出力先の確認・結果の表示） |
| `pose-sql.mjs` | 納品物の検査（`planDelivery`）とSQLの生成（`generateSql`） |
| `pose-sql.test.mjs`・`pose-sql.db.test.mjs` | 単体テスト・DBテスト |
| `fixtures/` | 試験用の検証記録・納品フォルダの作成・DBテスト用の auth/storage の代わり |
