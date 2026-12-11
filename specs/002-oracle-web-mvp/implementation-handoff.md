# OTUGE 実装の引き継ぎ

[仕様](spec.md) · [計画](plan.md) · [実装タスク](tasks.md) · [API契約](contracts/api.md) · [画面・描画契約](contracts/client-render.md) · [AI依頼文](agent-prompts.md) · [検証手順](quickstart.md) · [チーム運用](../../docs/team.md)

この資料は変化する状況をまとめる。各節の確認日より後の変化はIssue・PRで確認する。恒久的な仕様は[仕様](spec.md)と契約を正とする。

## 開発の起点とディレクトリ境界

- 起点とPRの宛先は `integration/mvp`。`main` は提出用で、[PR #1](https://github.com/p2hacks2026/post-10/pull/1)（`002-oracle-web-mvp` → `main`、Draft）と `integration/mvp` → `main` の最終統合は未完了。
- FE: `frontend/`（FE CIを作る場合は `.github/workflows/frontend-ci.yml`）。BE: `supabase/`、`.github/workflows/backend-ci.yml`。共有するのは[API契約](contracts/api.md)と[画面・描画契約](contracts/client-render.md)。
- 担当は[チーム運用](../../docs/team.md#担当)を参照する。

## 実装状況

**2026-12-10 確認、`integration/mvp` `c33ebe8`。** 「実装済み」はコードとテストが `integration/mvp` にあること。クラウドでの動作は[開発環境の状況](#開発環境の状況)で別に扱う。

### マージ済み

| PR | 内容 | 検証の範囲 |
| --- | --- | --- |
| #16 | BE基盤: ローカルSupabase設定、`0001_otuge_core.sql`（DB・RLS・非公開Storage）、`otuge-api` 認証境界と `GET /me` | ローカルのpgTAP |
| #17 | BE初回導線: `PUT /profile`、`GET/PUT /llm-consent`、GVRMアップロード予約・確定、初回枠の確保・生成・公開（`0002`）、`POST /initial/retry`、`GET /fortunes/latest`、LLMアダプター（模擬／OpenAI切替、原案フォールバック、`[OTUGE_ALERT]`） | ローカルのpgTAP・Deno単体・スモーク（模擬LLM・架空データ） |
| #18 | FE基盤: React/Vite、ルーティング、API型とfixture、mock/live切替、Cloudflare Workers設定 | モックでの画面確認・ビルド |
| #31 | Hero・ログイン・新規登録・初回登録・分身登録画面（Figma準拠）、メニュー | モック・幅402px |
| #32 | 共通ヘッダー・メニュー・フッターの仕上げ。ログアウトの受け口（実処理は未接続） | モック・幅402px |
| #33 | プロフィール入力部品の共通化、同意文の版更新への対応 | モック・幅402px |
| #34 | 登録情報変更画面（プロフィール編集、配信停止・再開の選択、分身ファイル選択の受け口） | モック・幅402px |
| #36 | オツゲ画面: 静止チェキ・本文・生成中・失敗・公開待ち・描画失敗、GLBによる新着演出 | モック・幅402px |
| #37 | 予言対象日時（方式E、`0003_fortune_target_time.sql`）とチェキ観察文プロンプト | ローカルのpgTAP・Deno単体・スモーク |
| #38 | BE CI（GitHub Actions、必須チェック `backend-ci-result`） | GitHub Actionsで成功 |
| #40 | オツゲ本文をAPIの `body` のまま表示（日付の二重表示を解消） | モック |

### 開いているPR（2026-12-10 確認）

| PR | 担当 | 内容 |
| --- | --- | --- |
| #35 | `shun-god` | PLYの端末内変換を分身登録・差し替えにつなぐ（#27）。CC0素体を同梱 |
| #39 | `DAVM26` | 保存ボタンと配信停止・再開の操作（#24）。PNG生成本体は #29 |
| #13 | `issy-088` | #4 のLLM比較の検証コード（Draft、宛先 `002-oracle-web-mvp`） |
| #1 | `issy-088` | 仕様レビュー（Draft、宛先 `main`） |

### 未実装

| 項目 | 関連 |
| --- | --- |
| FEの実API接続の完成（Google認証の分岐・ログアウト） | #26・T007・T023 |
| 分身の静止画描画（静止ポーズの適用・透過描画・背景合成） | #28・T014 |
| 正式なポーズの一括登録スクリプト（ポーズ定義JSON → 検証済みSQL。仕様は[ポーズの描画データ契約](contracts/pose-render.md#正式なポーズの一括登録スクリプトは別pr)） | #6 |
| チェキと本文のPNG保存 | #29・T024 |
| FE CI（`shun-god`） | T003 |
| 実機での通し確認 | #30・T016 |
| 追加目標: PWA・通知、Calendar、PC事前描画 | #9・#10・#11 |

### 日次生成・公開とCron（T017・T018、PR作成時点ではDraft）

- `0006_daily_fortune_schedule.sql` と `otuge-dispatch/schedule.ts` で、通常枠の予約・生成開始（公開予定の45〜30分前）・公開（予定時刻以降、JST 22:00未満）・締切後の破棄・置き換えた結果と参照のない素材の回収を実装した。Cronは `otuge-dispatch` を `userId` なしで1分ごとに呼ぶ（初回枠の復帰・回収も同じ呼び出し）。
- 検証: 模擬時計・模擬LLMのpgTAP（`schedule.test.sql`）・結合テスト（`schedule_smoke.py`）・単体テスト（`schedule_test.ts`）。クラウドでの実時間の確認と、Cron（pg_cron・pg_net・Vault）の有効化は未実施。
- 反映・有効化・停止の手順と「何時に何が起きるか」の例は [日次オツゲとCron](../../docs/dispatch-cron.md)。`0006` は `0004`・`0005` の後に適用する。

### 実装と仕様の食い違い（要対応）

- FEの初回登録は性別・生年月日を必須にしている（仕様では任意、D-13で未決）。
- オツゲ画面にクレジットのみのフッターがある（PR #32、Figma準拠）。仕様 FR-006 は「フッターなし」。[デザイン受け渡し](../../docs/design.md#オツゲ画面の判断事項1210時点)で未決として扱う。
- 本文の日付の二重表示は PR #40 で解消済み。

## 開発環境の状況

**2026-12-10 時点、プロダクトオーナー提供の情報。** 恒久的な仕様ではない。

| 対象 | 状況 |
| --- | --- |
| 反映したコード | PR #37 のマージコミット `b31430a` |
| 開発用Supabase DB | マイグレーション `0001`〜`0003` を適用済み（`0004`・`0005` は未適用）。**適用済みのファイルは変更しない** |
| Edge Functions | `otuge-api`・`otuge-dispatch` を反映済み |
| LLM | `OTUGE_LLM_MODE=mock`。実OpenAI接続は未実施 |
| 初回生成 | クラウドでの初回生成は未検証 |
| 公開URL（Cloudflare Workers） | Googleログインとプロフィール登録まで確認済み。分身登録以降は未確認 |
| FEの配信元 | `integration/mvp` を使う運用方針。Cloudflareの管理は `issy-088` |

Supabaseへの反映は `issy-088` が手動で行う。Gitにマージされても上表は自動では変わらない。

## 3D描画の方針

**2026-12-10 決定。** 恒久的な内容は[画面・描画契約](contracts/client-render.md#3d描画の方針)にも記載している。

### 採用

- `shun-god` のGVRM変換実装（PR #35、CC0素体）を使う。本人のPLYは端末内で変換し、送信しない。
- ポーズは `otuge-static-pose-v1` 形式の静止ポーズJSONで扱う。FBXは開発時にポーズを抽出する素材として使い、スマホへ生のFBXを配信しない。
- 静止ポーズJSONはSupabase DBに格納し、`GET /fortunes/latest` の応答に含める。カメラ設定と背景IDも渡す。
- 背景はポーズごとに事前指定する。アバターを透過で描画し、FEで背景と合成する。
- 写真面の比率は 21:29。672×928px は暫定の描画解像度。合成済み画像をチェキ表示とPNG保存に使う。
- ポーズはデザイナーの希望で最低8種類。既存FBXのフレームを制作時に選ぶ。ポーズ数は固定しない。
- 1つの静止ポーズに複数の予言原案・背景・時間帯（シチュエーション）を用意する。素材の `poseId` とシチュエーションの `scenarioId` を区別する（2026-12-10 決定）。

### 検証の結果

- Walking 1種類について、PR #35 のCC0素体で作ったGVRMで、静止ポーズの再現と透過描画に成功した（開発者のローカル検証）。

- 静止ポーズJSON・カメラ設定・背景IDのDB格納とAPI（`0005_static_pose_render.sql`）を実装した（`feat/static-pose-render`）。1つの静止ポーズ（素材 `poseId`）を複数のシチュエーション（`scenarioId`、原案・背景・時間帯の組）で使う。MVPでは `pose_versions` の1行を1シチュエーションとして登録する（2026-12-10 決定）。形は[ポーズの描画データ契約](contracts/pose-render.md)。開発用の架空ポーズ `pose_dev_apose` はseed（`supabase/seeds/dev/`）で入れる。

### 未完了

- FEの描画実装（#28）。型とfixtureは[ポーズの描画データ契約](contracts/pose-render.md)と `contracts/fixtures/` を使う
- 正式なポーズの選定と登録（ポーズ数は固定しない。「手作りお告げ.pdf」にないポーズも追加する）
- 異なる人物のGVRM・スマホ実機での確認
- 派生ポーズデータ（FBXから抽出したJSON）の利用条件の確認

### APIの現状

| | `0005` 適用後 | 共有環境（`0005` 未適用の間） |
| --- | --- | --- |
| DB | `pose_versions.display_settings` に背景ID・カメラ設定・静止ポーズJSON（CHECK制約で形を固定） | 描画データなし |
| `GET /fortunes/latest` の `render.pose` | `{ scenarioId, poseId, cameraId, backgroundId, camera, staticPose }`（旧ポーズは3項目が `null`） | 旧形式 `{ poseId, assetUrl, frameSeconds, cameraId }` |
| FE | 静止ポーズを適用して透過描画し、背景と合成（#28、未実装） | |

### 共有環境への反映手順（`issy-088` が手動で行う）

1. `0004` が未適用なら先に適用する（マイグレーションは番号順に適用する）。
2. 事前確認: `SELECT pose_id, revision FROM pose_versions WHERE display_settings <> '{}'::jsonb;` が0行であること（1行でもあると制約の追加で失敗する）。
3. `0005_static_pose_render.sql` を適用する（`supabase db push` か SQL Editor）。
4. Edge Functions（`otuge-api`）の再デプロイは不要（SQL関数だけを変更）。ただし `0004` と同時に反映する場合は `0004` の手順に従って再デプロイする。
5. 確認: 適用後の `GET /fortunes/latest` で、既存の結果の `render.pose` が `{ scenarioId: "pose_001", poseId: "pose_001", cameraId: "default", backgroundId: null, camera: null, staticPose: null }` になる。
6. 開発用ポーズを使う場合だけ、`supabase/seeds/dev/static_pose_dev.sql` → `dev_disable_legacy_poses.sql` の順にSQL Editorで実行する（本番用DBでは実行しない）。

## その他の決定と未決

- 予言対象日時は方式Eを採用（生成開始のJST日付の翌日、ポーズの時間帯から5分刻み）。`body` にはBEが日時を付与済みで、FEは日時を付け足さない（PR #40 で対応済み）。日付をまたぐ初回再試行は PR #37 の仕様に従う（[API契約](contracts/api.md)）。
- D-01（決定）: 通常公開は JST 08:00以上22:00未満。22:00以降の未公開の日次分は破棄する。初回生成はこの時間制限の対象外。
- D-02（決定）: 配信停止中・翌日再開待ちの間は最新のオツゲを表示しない。停止前に公開されたオツゲは、再開後も再表示しない（再開日以降は新しい結果が公開されるまで公開待ち）。公開済みデータは内部に保持する。BEは配信世代で判定する（停止のたびに `user_delivery_states.generation` が進み、公開枠の `fortune_slots.generation` が一致する結果だけを最新として返す）。
- 配信停止・再開（`PUT /delivery`、`0004_delivery_control.sql`）は実装済み（`feat/15-delivery-control`、マージ前はDraft PR）。日次生成とCronによる復旧は未実装。
- D-03〜D-13 のうち未決のものは[仕様](spec.md#未決事項と推奨案)を参照する。
- PWA通知、Calendar、PC事前描画は追加目標。必須経路の依存にしない。
