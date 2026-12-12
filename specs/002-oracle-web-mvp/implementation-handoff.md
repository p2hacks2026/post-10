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
| 正式なポーズの登録（スクリプトは実装済み: [scripts/poses/](../../scripts/poses/README.md)。デザイナーの正式納品と共有環境への登録が未完了。仕様は[ポーズの描画データ契約](contracts/pose-render.md#正式なポーズの一括登録)） | #6 |
| チェキと本文のPNG保存 | #29・T024 |
| FE CI（`shun-god`） | T003 |
| 実機での通し確認 | #30・T016 |
| 追加目標: PWA・通知、Calendar、PC事前描画 | #9・#10・#11 |

### 日次生成・公開とCron（T017・T018、PR作成時点ではDraft）

- `0007_daily_fortune_schedule.sql` と `otuge-dispatch/schedule.ts` で、通常枠の予約・生成開始（公開予定の45〜30分前）・公開（予定時刻以降、JST 22:00未満）・締切後の破棄・置き換えた結果と参照のない素材の回収を実装した。Cronは `otuge-dispatch` を `userId` なしで1分ごとに呼ぶ（初回枠の復帰・回収も同じ呼び出し）。
- 検証: 模擬時計・模擬LLMのpgTAP（`schedule.test.sql`）・結合テスト（`schedule_smoke.py`）・単体テスト（`schedule_test.ts`）。クラウドでの実時間の確認と、Cron（pg_cron・pg_net・Vault）の有効化は未実施。
- 反映・有効化・停止の手順と「何時に何が起きるか」の例は [日次オツゲとCron](../../docs/dispatch-cron.md)。`0007` は `0006` の後に適用する（反映前に `npx supabase migration list --linked` でリモートの履歴を確認する）。

### GVRMのDEFLATE対応（#54、PR作成時点ではDraft）

- FEの PR #58 は登録・差し替えのGVRMを DEFLATE（JSZip、level 3、`streamFiles` のデータディスクリプター付き）で保存する。BEの確定API（`otuge-api` の `gvrm-validator.ts`）を STORE・DEFLATE の両方に対応させた。形式・上限・根拠は [API契約](contracts/api.md#gvrmの形式と確定時の検証)。DBの変更はない。
- **反映の順序**: BE（`otuge-api`）をクラウドに反映してから、PR #58 をマージ・配信する。逆にすると、PR #58 の登録・差し替えがすべて `422 invalid_gvrm` になる。BEだけ先に反映しても、従来の STORE 版の登録は変わらない。
- 検証: Deno単体テスト（合成ZIP）、ローカルEdge Runtime経由の結合テスト（`avatar_gvrm_smoke.py`）、PR #58 の実際の保存処理（`GVRM.save`）で合成PLYとCC0素体から作ったGVRMの登録（ローカルのみ、Gitには含めない）。
- ログ: 確定時に `[otuge-api] gvrm_validated:methods=… bytes=… uncompressed=… ms=…` を記録する（`ms` は経過時間でCPU時間ではない）。拒否時の `gvrm_validation_rejected:` は既知のコードと `model.vrm`・`model.ply`・`data.json`・`other` だけを出し、利用者が付けたファイル名・パス・ID・Storageの応答本文は出さない。
- 資源使用（ローカルのEdge Runtime v1.81、CPU上限を変えたワーカーで計測）: 50 MiB近い最悪ケース（展開後194 MiB）でワーカーのCPU時間は450〜500 ms、ヒープ増分は約1 MiB。PR #58 の20万点（47 MB）は200〜300 ms。展開はファイルを1つずつ行い、失敗時はStorageからの読み取りを途中で打ち切る。クラウドのCPU時間（上限2秒）は未計測。

### 前日と同じポーズの回避（PR作成時点ではDraft）

- `0011_pose_previous_day_exclusion.sql` で、日次の生成開始（`claim_daily_fortune_slot`）の抽選を、前日（日本時間）に公開されたその利用者のオツゲの素材を外した二段階抽選にした（`otuge_pick_pose_version(slot, 除外する素材)`）。候補が残らなければ除外しない。初回・再試行・公開済みのオツゲは変わらない。0008 の1引数の関数はそのまま。
- 前日のオツゲは `user_delivery_states.latest_fortune_slot_id` の枠が `published` かつ `publish_date = 当日 - 1` のときだけ数える（`otuge_previous_day_material`）。
- **反映**: 共有環境では `0009` の後に適用する（`0010` は Draft PR #82 が予約済みの番号。番号順の適用が必要なら #82 の扱いを先に決める）。Edge Functions の再反映は不要。
- 検証: pgTAP（`pose_previous_day_exclusion.test.sql`）。

### アップロード予約の上限（公開前の過剰利用防止、PR作成時点ではDraft）

- `0009_avatar_upload_limit.sql` で、未確定のアップロード予約を利用者ごとに2件までにした。予約は `reserve_avatar_upload`（利用者の行ロック内で、同じキーの再送の返却 → 30分を過ぎた未確定予約の解放と削除待ち登録 → 件数確認 → 予約）で行う。確定で拒否したファイルは `release_avatar_upload` で外す。規則は [API契約](contracts/api.md#アップロード予約の上限)。
- 上限を超えた開始は `429 { code: "avatar_upload_limit" }`。ログは件数だけの `[otuge-api] avatar_upload_limit_reached:pending=…`（ID・パスは出さない）。
- **反映の順序**: `0009` を適用してから `otuge-api` を反映する（逆にすると予約がすべて `503` になる）。`0009` を先に適用するだけなら、旧 `otuge-api` は新しい関数を使わないので動作は変わらない。`otuge-dispatch` の再反映は不要。
- 取り残し対策: 毎分の `collect_fortune_garbage` が、参照のない1時間以上前の `avatars` のファイルを削除待ちに入れる（`otuge_queue_orphan_avatar_objects`）。認証ユーザーを手動削除した後に残るファイルもこれで消える。
- 検証: pgTAP（`avatar_upload_limit.test.sql`、模擬時計で期限切れを確認）と結合テスト（`avatar_upload_limit_smoke.py`: 同時予約・STORE/DEFLATE、`avatar_upload_race_smoke.py`: 送信中の期限切れ・確定との競合）。Storageの挙動はローカルの storage-api v1.106.5 で確認した（クラウドのStorageの版は未確認）。

### 新規アップロード予約の回数制限（PR作成時点ではDraft）

- `0012_avatar_upload_attempts.sql` で、新しく成立したアップロード予約を利用者ごとに直近1時間20件までにした。記録表 `avatar_upload_attempts`（利用者と時刻だけ）に1件ずつ残し、`reserve_avatar_upload` の中で未確定2件の判定の後に数える。超えると `429 { code: "avatar_attempt_limit" }`。ログは件数だけの `[otuge-api] avatar_attempt_limit_reached:attempts=…`。規則は [API契約](contracts/api.md#アップロード予約の上限)。
- `0012` は `0009` だけを前提にする（`0010`・`0011` には依存しない）。`reserve_avatar_upload` は引数を2つ追加して置き換えた（既定値付きのため、`0009` 用の `otuge-api` からの呼び出しもそのまま動き、既定の20件・1時間が適用される）。`collect_fortune_garbage` も置き換え、24時間を過ぎた記録を消す。
- **反映の順序**: `0009` → `0012` → `otuge-api`（この順で続けて行う。`0010`・`0011` との順序は別途調整）。`otuge-dispatch` の再反映は不要。#71 の `otuge-api` が動いている間に `0012` を適用すると、回数上限を超えた開始は `429` ではなく `503` になる（旧コードは `attempt_limit` を知らないため）。現在のクラウドの `otuge-api`（46cd0e4）は予約関数を使わないので影響しない。
- 検証: pgTAP（`avatar_attempt_limit.test.sql`）と結合テスト（`avatar_attempt_limit_smoke.py`）。

### Web Push 通知の基盤（#9 Phase 1、PR作成時点ではDraft）

- `0010_push_subscriptions.sql`（購読テーブル・登録関数・登録のレート制限）、`otuge-api` の `GET /push/config`・`POST /push/subscriptions`・`POST /push/subscriptions/status`・`DELETE /push/subscriptions/{id}`、開発者用テスト送信の新関数 `otuge-push-test` を追加した。送信は `@block65/webcrypto-web-push@2.0.0`（RFC 8291・VAPID）。既存の日次処理は変更していない。
- 既定は無効（`OTUGE_PUSH_MODE` 未設定）。通常の通知は `OTUGE_PUSH_LIVE_USER_IDS`、テスト通知は `OTUGE_PUSH_TEST_USER_IDS`（UUIDのみ）で限定して有効にする。1人3端末、登録は60秒10回まで。テスト送信は専用トークン `OTUGE_INTERNAL_PUSH_TEST_TOKEN` で認証し、既定は送らない確認だけ。
- 検証: Deno単体テスト、pgTAP、ローカルEdge Runtimeでの結合テスト（`push_smoke.py`、模擬送信）。実際のPushサービスへの送信・実機受信・クラウド反映は未実施。
- 反映手順・VAPID鍵の作り方・実機検証・緊急停止・Phase 2の方針・FEへの引き継ぎは [Web Push](../../docs/web-push.md)。反映は `0010` → `otuge-api`・`otuge-push-test` → Secrets（VAPID 3項目・テスト用トークン → 対象者の2リスト → 最後に `OTUGE_PUSH_MODE`）の順。`otuge-dispatch` は内部認証を共通部品に移しただけで判定は同じ。

### 同じ予約の確定の同時送信

- `0013_avatar_validation_lease.sql` で、確定時のGVRM検証を予約ごとに1件だけにした。検証の前に `claim_avatar_validation` で「検証中」の権利（`avatar_validation_leases`、トークン付き・最長150秒）をDBで取り、ほかの確定は `409 { code: "avatar_validation_in_progress" }` を返す。登録・解除・権利の返却はトークンを確かめる関数（`finish_avatar_upload_leased`・`release_avatar_upload_leased`・`drop_avatar_validation_lease`）で行う。Storageを読む間はDBのトランザクションを持たない。
- 期限の根拠: Edge Functionsは150秒応答がないと `504` を返す（request idle timeout）。ローカルの計測では、展開後150 MiBのDEFLATEの検証が約0.65秒。検証のStorage読み取りは1回あたり15秒（範囲）・60秒（DEFLATE本体）で打ち切る。
- `reserve_avatar_upload`（0012）を置き換え、検証中の予約は30分を過ぎても外さないようにした（それ以外は0012と同じ）。
- **反映の順序**: `0009` → `0012` → `0013` → `otuge-api`。`0013` だけを先に適用しても、旧 `otuge-api` は新しい関数を使わないので動作は変わらない。新しい `otuge-api` を `0013` より先に反映すると、確定がすべて `503` になる。
- 既知の制約: 24時間の回収（`collect_fortune_garbage`）は権利を見ずに24時間を過ぎた未確定の予約を消す。24時間放置した予約をちょうど回収の時刻に確定した場合だけ、確定が `404` になる（登録されずにファイルだけ消えることはない）。
- 検証: pgTAP（`avatar_validation_lease.test.sql`）と結合テスト（`avatar_validation_lease_smoke.py`: 8件同時の確定で検証1回、Storage停止時の `503` と権利の返却、ワーカー停止後の期限経過での復旧、利用者の独立）。

### 実装と仕様の食い違い（要対応）

- 性別・生年月日の必須化（D-13）は2026-12-12に決定し、`feat/profile-llm-consent`（`0006_profile_llm_consent.sql`）で仕様・BE・FEをそろえた（マージ前はDraft PR）。
- オツゲ画面はクレジットのみのフッターを表示する仕様に変更済み（PR #32 の実装と一致）。
- 本文の日付の二重表示は PR #40 で解消済み。

## 開発環境の状況

**2026-12-10 時点、プロダクトオーナー提供の情報。** 恒久的な仕様ではない。

| 対象 | 状況 |
| --- | --- |
| 反映したコード | PR #37 のマージコミット `b31430a` |
| 開発用Supabase DB | マイグレーション `0001`〜`0005` を適用済み（2026-12-11、PR #44 反映時の記録。`0006` 以降は未適用）。反映前に `npx supabase migration list --linked` でリモートの履歴を確認する。**適用済みのファイルは変更しない** |
| Edge Functions | `otuge-api`・`otuge-dispatch` を反映済み |
| LLM | `OTUGE_LLM_MODE=mock`。実OpenAI接続は未実施 |
| 初回生成 | クラウドでの初回生成は未検証 |
| 公開URL（Cloudflare Workers） | Googleログインとプロフィール登録まで確認済み。分身登録以降は未確認 |
| FEの配信元 | `integration/mvp` を使う運用方針。Cloudflareの管理は `issy-088` |

Supabaseへの反映は `issy-088` が手動で行う。Gitにマージされても上表は自動では変わらない。

## プロフィールとLLM同意（0006）

**2026-12-12 決定・実装（`feat/profile-llm-consent`、マージ前はDraft PR）。** 性別・生年月日は登録時に必須で、本人向け本文の生成にも使う（D-13・D-04）。

### 外部LLM（OpenAI）へ送る項目

| | 変更前（同意の版 `2026-12-08.v1`） | 変更後（`2026-12-12.v2`） |
| --- | --- | --- |
| プロフィール由来 | 職業、あなたについて | 職業、あなたについて、性別（「回答しない」は送らない）、満年齢（予言対象日時点、DBで算出） |
| アプリが用意 | ポーズの説明、予言の原案、予言の対象日（`targetDate`）・時刻（`targetTime`） | 同じ |
| 送らない | 性別、生年月日、メール、認証情報、GVRM | 生年月日の年月日、メール、認証情報、GVRM |

- 同意の版・送信項目・提供元は `supabase/functions/_shared/config.ts` で固定した。環境変数 `OTUGE_CONSENT_NOTICE_VERSION`・`OTUGE_CONSENT_FIELDS_VERSION`・`OTUGE_LLM_PROVIDER_NAME` はもう読まない（古い値がSecretsに残っていても新しい項目に古い版を付けない）。
- 旧版に同意した利用者は、新しい版に同意するまで初回枠の確保・実行権の確保・送信直前の確認がすべて止まり、外部送信は0件になる。さらにDBは同意行の `allowed_fields` にある項目だけを生成入力に入れるので、旧版の項目リストで性別・年齢が出ることはない。
- 既存の利用者の導線: 初回のオツゲが公開済みなら、これまでどおりオツゲ画面を開ける（作り直さない）。登録情報変更画面に「登録内容の確認が必要です」を出し、`/setup`（登録内容の確認）で未入力の項目と再同意を受け付ける。初回が未公開なら、ログイン後に `/setup` へ戻る。
- DB変更は `0006_profile_llm_consent.sql`（関数の追加と、同じ引数の関数4つの置き換えだけ。テーブル変更なし）。置き換える関数: `reserve_initial_fortune_slot`・`claim_initial_fortune_slot`・`retry_failed_initial_fortune_slot`・`resume_due_initial_fortune_slots`。追加する関数: `otuge_profile_is_complete`・`otuge_age_on`。並行する日次生成・Cronのマイグレーションは `0007` 以降を使い、上の関数を置き換える場合は0006の定義を土台にする。

### 共有環境への反映手順（レビュー・マージ後に `issy-088` が手動で行う）

1. 事前確認: `npx supabase migration list --linked` でリモートの適用履歴を確認する（記録上は `0001`〜`0005` 適用済み）。抜けがあれば番号順に先に適用する。
2. `0006_profile_llm_consent.sql` を適用する（`supabase db push` か SQL Editor）。テーブルを変えないので既存データの事前確認は不要。
3. Edge Functions `otuge-api`・`otuge-dispatch` を再デプロイする（同意の版と送信項目はコード側にあるため、**0006と同時に必ず再デプロイする**）。順序は「0006を適用 → すぐ両Functionを再デプロイ」。間の数分は旧Functionが旧版の同意で動くが、0006のDBが同意行の項目リストに従うので、性別・年齢は送られない。
4. Secretsに `OTUGE_CONSENT_NOTICE_VERSION`・`OTUGE_CONSENT_FIELDS_VERSION`・`OTUGE_LLM_PROVIDER_NAME` があれば削除する（読まれなくなったので残っても動作は変わらないが、混乱を防ぐ）。`OTUGE_LLM_MODE` は `mock` のまま。
5. FEは `integration/mvp` から配信し直す（Cloudflare Workers）。
6. 確認: 開発用URLで登録済みのアカウントにログインし、`GET /llm-consent` が `version: "2026-12-12.v2"`・`accepted: false` を返すこと、登録情報変更画面に確認の案内が出ること。SQL Editorで `SELECT notice_version, count(*) FROM llm_consents GROUP BY 1;` を実行し、反映直後は `2026-12-12.v2` が0件であること（全員が再同意前＝外部送信の対象外）。

### 実OpenAIへの接続の段階的な開放

実OpenAIへ送るのは **`OTUGE_LLM_MODE=live` かつ `OTUGE_LLM_LIVE_USER_IDS` で明示した利用者だけ**（許可制）。設定漏れや書き間違いで対象が広がることはない。

| `OTUGE_LLM_MODE` | `OTUGE_LLM_LIVE_USER_IDS` | 結果 |
| --- | --- | --- |
| `mock`（既定。`live` 以外の値はすべて `mock`） | 何でも | 全員が模擬LLM。外部送信0件 |
| `live` | 未設定・空文字・空白のみ | 全員が模擬LLM。外部送信0件 |
| `live` | UUID（カンマ区切りで複数可、前後の空白・大文字小文字は無視） | 指定した利用者だけ実OpenAI。ほかは模擬LLM |
| `live` | `ALL`（大文字、単独） | 生成条件を満たす全員が実OpenAI |
| `live` | 不正な値（UUIDでない、`ALL` とUUIDの混在、`,` だけ、空の要素、小文字の `all` など） | 設定エラー。外部送信0件で原案を公開（`body_source = 'fallback_draft'`、`llm_error_code = 'configuration'`）し、ログに `[OTUGE_ALERT]`（`llm_live_users_invalid`）を出す |

- どの設定でも生成条件は変わらない。実行権の確保と送信直前の確認で、DBが配信状態・現在の版の同意（`2026-12-12.v2`）・4項目・分身・世代を確かめ、通った実行だけが送信の判定に進む。`ALL` でも旧版同意の利用者には送らない。公開済みの結果は作り直さない。
- 判定は `supabase/functions/otuge-dispatch/generate-for-user.ts` の `generateFortuneForUser` に集約した。初回も日次も、本文の生成はこの関数を通す（`generateFortune` を直接呼ぶと単体テストが失敗する）。
- 模擬LLMも `body_source = 'llm'` を記録する。実OpenAIの本文かどうかは、模擬本文（`fortune-provider.ts` の `MOCK_FORTUNES`）と違うことで見分ける。
- 日次Cronは未実装なので、現時点で自動で流れる経路はない（日次生成の実装後は、指定した利用者の日次分も実OpenAIへ送られる）。

#### A. 1アカウントでの確認（反映後の別作業）

1. テストアカウントを用意する: 架空のプロフィールで登録する新しいGoogleアカウント（公開済みの結果を使い回さないため、初回が未公開のもの）。SQL Editorでそのユーザーの `auth.users.id` を確認する（メールアドレスは報告・ログに書かない）。
2. Secretsを設定する（順序を守る）: `OPENAI_API_KEY`（値は共有しない）→ `OTUGE_LLM_LIVE_USER_IDS=<テストアカウントのUUID>` → 最後に `OTUGE_LLM_MODE=live`。反映後に `otuge-dispatch` の再デプロイか、設定の反映を確認する。
3. テストアカウントでスマホから登録を完了する（4項目 → 同意 → 分身）。初回生成が始まる。
4. 合格条件: SQL Editorで `SELECT status, body_source, llm_error_code, target_at FROM fortune_slots WHERE user_id = '<UUID>' AND slot_kind = 'initial';` が `published`・`llm`・`NULL` を返し、スマホのオツゲ画面に `M月D日 HH:MM、本文` が表示される。本文が模擬本文のどれとも違うこと、Edge Functionのログに `[OTUGE_ALERT]` がないことも確かめる。
5. 失敗時: `body_source = 'fallback_draft'` なら `llm_error_code` で原因を分ける（`configuration` はAPIキーかUUID一覧の設定、`upstream_auth` はAPIキーの権限）。APIキー・JWT・プロフィールの値はログや報告に貼らない。
6. 終了後: `OTUGE_LLM_MODE=mock` に戻すか、`live` のままテストアカウントだけに限定しておく（ほかの利用者は模擬LLMのまま）。

#### B. 全利用者への開放（チームで合意してから）

1. Aの確認が合格していることと、費用・レート制限の見込みをチームで確認する。
2. 対象人数を確かめる: `SELECT count(*) FROM llm_consents c JOIN user_delivery_states d USING (user_id) WHERE c.notice_version = '2026-12-12.v2' AND d.initial_completed_date IS NULL;`（初回生成の待ち人数。日次生成の実装後は同意済みの全員が毎日の対象になる）
3. `OTUGE_LLM_LIVE_USER_IDS=ALL` に変更する（`OTUGE_LLM_MODE=live` のまま）。
4. 直後の数件で `body_source = 'llm'` と `llm_error_code IS NULL` が続くこと、ログに `[OTUGE_ALERT]` がないことを確かめる。

#### C. 緊急時に模擬LLMへ戻す

- 最優先: Secretsの `OTUGE_LLM_MODE` を `mock` にする（または削除する。未設定は `mock`）。`OTUGE_LLM_LIVE_USER_IDS` の値に関係なく、次の実行から外部送信は0件になる。
- `OTUGE_LLM_LIVE_USER_IDS` を削除・空にするだけでも、全員が模擬LLMになる。
- APIキーの漏えいが疑われる場合は、OpenAI側でキーを無効にしてから `OPENAI_API_KEY` を差し替える。
- 送信中だった実行は、従来どおり失敗扱いになり、明示的な再試行で再開する（自動で再送しない）。

## 3D描画の方針

**2026-12-10 決定。** 恒久的な内容は[画面・描画契約](contracts/client-render.md#3d描画の方針)にも記載している。

### 採用

- `shun-god` のGVRM変換実装（PR #35、CC0素体）を使う。本人のPLYは端末内で変換し、送信しない。
- ポーズは `otuge-static-pose-v1` 形式の静止ポーズJSONで扱う。FBXは開発時にポーズを抽出する素材として使い、スマホへ生のFBXを配信しない。
- 静止ポーズJSONはSupabase DBに格納し、`GET /fortunes/latest` の応答に含める。カメラ設定と背景IDも渡す。
- 背景はFEに組み込んだ6種類の抽象背景から、オツゲIDをもとに背景画像と切り出し位置を決める（2026-12-12 PO決定。PR #72 の ab2e7e0）。同じオツゲは別端末でも同じ背景。選択結果はDBに保存しない。**FEの実装は PR #72（2026-12-12 時点で未マージ）**。マージ・配信までは、FEは従来どおり `backgroundId` の解決表（既定のグラデーション）で描画する。`backgroundId` はDB・APIの互換のため残す。アバターを透過で描画し、FEで背景と合成する。
- チェキ全体は幅88:高さ108、写真面は幅77:高さ79。上・左右の白枠は各5.5、下は23.5。FEはAPI指定のカメラと描画寸法を維持する。透過画像全体を縦横比を保って770×790pxの写真面中央に収め、余白には背景を表示する。合成済み画像をチェキ表示とPNG保存に使う。
- ポーズはデザイナーの希望で最低8種類。既存FBXのフレームを制作時に選ぶ。ポーズ数は固定しない。
- 1つの静止ポーズに複数の予言原案・時間帯・カメラ（シチュエーション）を用意できる。正式素材は仮納品の8ポーズを1ポーズ1シチュエーションで開始する（2026-12-12 PO決定）。素材の `poseId` とシチュエーションの `scenarioId` を区別する（2026-12-10 決定）。

### 検証の結果

- Walking 1種類について、PR #35 のCC0素体で作ったGVRMで、静止ポーズの再現と透過描画に成功した（開発者のローカル検証）。

- 静止ポーズJSON・カメラ設定・背景IDのDB格納とAPI（`0005_static_pose_render.sql`）を実装した（`feat/static-pose-render`）。1つの静止ポーズ（素材 `poseId`）を複数のシチュエーション（`scenarioId`、原案・背景・時間帯の組）で使う。MVPでは `pose_versions` の1行を1シチュエーションとして登録する（2026-12-10 決定）。形は[ポーズの描画データ契約](contracts/pose-render.md)。開発用の架空ポーズ `pose_dev_apose` はseed（`supabase/seeds/dev/`）で入れる。
- `0008_pose_selection.sql` で初回・日次の抽選を共通化した。素材IDから均等に選び、その素材の有効なシチュエーションから均等に選ぶ。正式素材の検証と登録SQLの生成手順は [登録手順](../../scripts/poses/README.md) を参照。

### 未完了

- FEの描画実装（#28）。型とfixtureは[ポーズの描画データ契約](contracts/pose-render.md)と `contracts/fixtures/` を使う
- FEの静止ポーズ適用を、VRM 0.x の分身向けの変換（[適用規則](contracts/pose-render.md#静止ポーズの適用座標系とvrmのバージョン)、2026-12-12 に契約へ追記）に合わせる（`shun-god`）。`renderStill.ts` は以前の契約どおり変換なしで適用しているため、本番のCC0素体（VRM 0.0）では全ポーズが崩れる（開発用Aポーズが両腕を上げたY字になる）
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
- PWA通知、Calendar、PC事前描画は追加目標。必須経路の依存にしない。Web Push は Phase 1（購読管理・テスト送信）を実装済み、日次公開との統合は未実装（[Web Push](../../docs/web-push.md)）。
