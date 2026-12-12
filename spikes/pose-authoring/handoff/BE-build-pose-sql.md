# BE引き継ぎ: 納品物からDB登録まで（scripts/poses/build-pose-sql.mjs に向けて）

仕様の正本は [ポーズの描画データ契約](../../../specs/002-oracle-web-mvp/contracts/pose-render.md) の「正式なポーズの一括登録」。この資料は、デザイナーの納品物（`npm run pack` のzip）と仕様の対応をまとめたもの。

> **スクリプトは実装済み**（#6）: [`scripts/poses/build-pose-sql.mjs`](../../../scripts/poses/build-pose-sql.mjs)。登録の手順は [scripts/poses/README.md](../../../scripts/poses/README.md)。下の「残っている処理」は実装前の整理として残している。

## 入力（納品zip）

| ファイル | 使い方 |
| --- | --- |
| `pose-manifest.json` | 仕様の「ポーズ定義JSON」そのもの（`manifestVersion: 1`、`poses[]`、`scenarios[]`）。`staticPoseFile` は `poses/<poseId>.json` に書き換え済み |
| `poses/<poseId>.json` | 静止ポーズ。4キーだけ、四元数は正規化済み、小数6桁、VRM 1.0のボーン名だけ（`normalizeStaticPose` 済み） |
| `poses/<poseId>.source.json` | 抽出元の記録（FBX名・クリップ・秒・フレーム・抽出確認の結果）。**DBには入れない**（`sourceLabel`・`frameSeconds` はすでに manifest にある） |
| `backgrounds/*.png` | 2026-12-12 から不要（背景はFEの抽象背景）。入っていても使わない |
| `previews/`・`check-results.json`・`DELIVERY.md`・`notes.md` | 確認用。DBには入れない。previews は分身の画像なので共有しない |
| `check-results.json` の `deliveryMode`・`avatarsVerified` | `formal`（内容の異なる分身2人分以上で検証）か `provisional`（仮納品、検証不足）。登録スクリプトは `provisional` を拒否するか、明示オプションがあるときだけ受け付けるのがよい |

## 項目とDB列の対応（シチュエーション1件 = `pose_versions` 1行）

| DB列 | 値の出どころ | 仕様・制約 |
| --- | --- | --- |
| `pose_id` | `scenarios[].scenarioId` | 列名は pose_id のまま中身は scenarioId（0005） |
| `revision` | `scenarios[].revision` | `UNIQUE (pose_id, revision)`、1以上（0001） |
| `asset_url` | `poses[].sourceLabel` | 空でない（0001） |
| `frame_seconds` | `poses[].frameSeconds` | `numeric(8,3)`、0以上（0001） |
| `description` | `scenarios[].description` | 空でない |
| `draft_body` | `scenarios[].draftBody` | `char_length(btrim(...))` 1〜120 |
| `camera_id` | `scenarios[].cameraId` | 空でない |
| `display_settings` | `{ renderFormat: "otuge-pose-render-v1", poseId, backgroundId, camera, staticPose }` | `otuge_pose_render_settings_is_valid`（0005）、16KiB以下 |
| `license_note`・`credit_text` | `poses[].licenseNote`・`creditText` | 空でない |
| `window_start`・`window_end` | `scenarios[].windowStart`・`windowEnd`（`"HH:MM"` か null） | 両方nullか両方5分刻み（0003） |
| `is_active` | `scenarios[].active && poses[].licenseStatus === "confirmed"` | 仕様の「利用条件」の規則 |

## すでにある部品（pose-authoring、再利用できる）

`spikes/pose-authoring/src/manifest.mjs`（外部依存なし・Node.js）:

- `validateManifest(manifest, readPose)` → `{ errors, warnings, rows }`。`rows` は上の表の列名そのままの行（`display_settings` は正規化済みの完成形）。仕様の「検証」の行のうち、**DBの既存行との突き合わせ以外はすべて実装済み**。
- `normalizeStaticPose`・`checkDisplaySettings`・`checkStaticPose`・`checkCamera`。
- 単体テスト `src/manifest.test.mjs`（`node --test`、架空のポーズだけ）。
- 2026-12-12 に、`rows[].display_settings` がDBの `otuge_pose_render_settings_is_valid` で true になることをローカルDB（一時スキーマ、書き込みなし）で確認した。

仕様より厳しい点（ツール側の規則。DBは受け付ける）: `licenseStatus` は `confirmed`/`pending` だけ、`scenarioId` も `^[a-z0-9_]{1,64}$`、カメラの縦横比は 21:29。

スクリプトは `scripts/poses/` に置く仕様なので、`manifest.mjs` をコピーするか、そちらへ移して pose-authoring から参照するかを実装時に決める（今回は spikes の外を変更していない）。

## build-pose-sql.mjs に残っている処理

1. 入力: zipを展開したフォルダの `pose-manifest.json`（引数）と出力先SQLのパス（どちらもgit管理外）。
2. `validateManifest` を実行し、エラーがあれば止める（warnings は表示）。
3. **骨格の一貫性（DBの既存行との突き合わせ）**: 同じ `display_settings.poseId` の既存行が別の `staticPose` を持っていればエラー。既存行の取り出しは、①スクリプトが出すSQLの冒頭で `DO $$ ... RAISE EXCEPTION` で検査する方式（DBに接続しない）か、②事前に `SELECT DISTINCT display_settings->>'poseId', display_settings->'staticPose' FROM pose_versions WHERE display_settings <> '{}'` の結果をJSONで渡す方式のどちらか。①なら共有DBへの接続が要らない。
4. SQLの生成（1トランザクション）:
   - 各行 `INSERT INTO public.pose_versions (pose_id, revision, asset_url, frame_seconds, description, draft_body, camera_id, display_settings, license_note, credit_text, is_active, window_start, window_end) VALUES (...) ON CONFLICT (pose_id, revision) DO NOTHING;`（文字列は `$json$...$json$` などで安全に囲む）
   - `active: true` の行ごとに、同じ `pose_id` の古い版を無効にする: `UPDATE public.pose_versions SET is_active = false WHERE pose_id = '<scenarioId>' AND revision < <revision> AND EXISTS (SELECT 1 FROM public.pose_versions WHERE pose_id = '<scenarioId>' AND revision = <revision>);`（`is_active` は不変制約の対象外）
   - 末尾に確認用 `SELECT pose_id, revision, is_active, display_settings->>'poseId', display_settings->>'backgroundId', octet_length(display_settings::text) FROM public.pose_versions WHERE display_settings <> '{}'::jsonb ORDER BY 1, 2;`
5. 単体テスト（`node:test`）: 正常例（`examples/delivery-sample/`）、不正例、`pending` の素材の行が `is_active = false` になること、同じ入力で同じSQLが出ること。

## 登録の流れ（仕様の「流れ」に対応）

1. 納品zipを受け取り、展開して `npm run validate -- <展開先>/pose-manifest.json`（pose-authoring）
2. `build-pose-sql.mjs` でSQLを作り、内容を確認
3. ローカルDBに適用し、`GET /fortunes/latest` の `render.pose` か画面で確認（FEの符号反転の修正が入るまでは、画面の姿勢は崩れる → [FE引き継ぎ](FE-renderStill-VRM0.md)）
4. 共有環境に `issy-088` が SQL Editor で適用
5. 旧ポーズを抽選から外す（`dev_disable_legacy_poses.sql` と同じ操作）
6. （背景画像の組み込みは不要。背景はFEの抽象背景。[契約](../../../specs/002-oracle-web-mvp/contracts/pose-render.md#背景)）
