# 実装タスク — OTUGE Web MVP

[機能仕様](spec.md) · [実装計画](plan.md) · [データモデル](data-model.md) · [API契約とfixture](contracts/api.md) · [描画契約](contracts/client-render.md) · [検証手順](quickstart.md)

12/10に初回登録からスマホで静止画と本文まで。12/11に通常公開・停止再開・編集・ログアウト・PNG保存を含む主要MVPを完了。12/12は統合確認・修正・発表準備、23:59 JSTコードフリーズ。[P] は同じフェーズで独立したファイルへ並行着手できる作業。カッコ内のIssueは既存検証やデザインの参照先で、実装の担当割当を兼ねない。

**チェックの基準（2026-12-10 確認、`integration/mvp` `c33ebe8`）** コードと自動テストが `integration/mvp` にあり、完了条件を確認できたものだけをチェックする。チェックはクラウドへの反映や実機確認を意味しない。開発環境への反映状況は[引き継ぎ資料](implementation-handoff.md#開発環境の状況)を参照する。

| 状態 | タスク |
| --- | --- |
| 一部実装・完了判定待ち | T002（ローカル設定は実装済み。クラウドはGoogleログインとDBまで確認、Storageは未確認）、T007（画面はマージ済み。実API分岐・ログアウトは #26）、T008（モックで実装済み。性別・生年月日の必須化はD-13で決定し、BE・同意の版更新と合わせて `feat/profile-llm-consent` で対応）、T010（PR #35 レビュー中）、T014（画面・演出は #36、本文表示は #40 でマージ済み。静止ポーズの適用と透過描画・背景合成は #28。静止ポーズJSONのAPIは `0005_static_pose_render.sql` で実装、[ポーズの描画データ契約](contracts/pose-render.md)）、T019（モックで実装済み。分身差し替えは #35、実API未確認）、T021・T024の保存ボタン（PR #39 レビュー中。BEの `PUT /delivery` は T020 で実装） |
| T012の補足 | アダプターは実装済み。開発環境は `OTUGE_LLM_MODE=mock` で、実OpenAI接続は未実施 |

## Phase 1 — セットアップ

- [x] T001 [P] `frontend/package.json`（npm・`package-lock.json`）、`frontend/vite.config.ts`、`frontend/wrangler.jsonc`、`frontend/.env.example`、`frontend/src/App.tsx` にReact SPA、主要画面の最小ルーティング骨格（`/`・`/login`・`/signup`・`/setup`・`/fortune`・`/settings`）、検査コマンド、架空データの起動とCloudflare配信の土台を用意する。
- [ ] T002 [P] `supabase/config.toml` と `supabase/functions/_shared/config.ts` にローカルSupabaseを用意し、作成済みプロジェクトでGoogle認証コールバック、DB、非公開Storageへの接続を確認する。実接続の条件は plan.md の着手条件を使う。
- [ ] T003 [P] `.github/workflows/frontend-ci.yml` にLint・型・テスト・ビルドを組み込む。プレビューは架空データを既定とする。FE CIの構築とレビューは `shun-god`。フロントの配信はCloudflare Workersで `integration/mvp` を配信元とする運用で、Cloudflareの管理は `issy-088`。

## Phase 2 — 並行開発の土台

- [x] T004 [P] `frontend/src/api/types.ts` と `frontend/src/api/fixtures.ts` で公開契約を型とfixtureにし、待機・保留・失敗・公開済み・認証切れを切り替えられるようにする。依存 T001（FE初期構築とあわせてFE側で整備し、`contracts/api.md` と型を一致させる）。
- [x] T005 [P] `supabase/migrations/0001_otuge_core.sql` でモデル、所有権、状態と一意制約、非公開の内部データ、Storageポリシーを作る。data-model.md の `認証利用者.ユーザーID`、`プロフィール.user_id`、`プロフィール.職業`、`プロフィール.あなたについて`、`プロフィール.性別`、`プロフィール.生年月日`、`プロフィール.有効な分身の版`、`LLM同意.user_id`、`LLM同意.通知文の版`、`LLM同意.許可された送信項目の版`、`分身の版.id`、`分身の版.private object key`、`分身の版.状態`、`分身の版.登録日時`、`ポーズの版.pose_id`、`ポーズの版.revision`、`ポーズの版.約50文字の完成原案`、`利用者の配信状態.user_id`、`利用者の配信状態.初回成功日`、`利用者の配信状態.最新結果ID`、`利用者の配信状態.通常枠の最終確保日`、`オツゲ枠.id`、`オツゲ枠.user_id`、`オツゲ枠.種別`、`オツゲ枠.公開日・対象日`、`オツゲ枠.状態`、`オツゲ枠.分身版`、`オツゲ枠.ポーズ版`、`オツゲ枠.生成開始予定`、`オツゲ枠.公開予定`、`オツゲ枠.本文と出典（llm / fallback_draft・内部失敗分類）`、`オツゲ枠.任意の事前描画PNGキー`、`生成入力.許可済みプロフィールのスナップショット` を適用する。依存 T002。
- [x] T006 [P] `supabase/functions/otuge-api/index.ts` にJWTの検証、認証主体による所有者決定、安定したエラー形式、キャッシュ禁止、ルーティングを設ける。依存 T002。

## Phase 3 — US-01 Hero・Google認証（P1）

**単独確認** 未登録・登録途中・登録済みで行き先が分かれ、認証済みの直接アクセスと期限切れの復帰が成立する。

- [ ] T007 [US1] `frontend/src/auth/router.tsx`、`frontend/src/pages/Hero.tsx`、`frontend/src/components/AppLayout.tsx` に共通Google認証、認証後の分岐、共通ヘッダーと対象画面だけのフッターを実装する。依存 T004。接続時に T006、T009。

## Phase 4 — US-02 プロフィール・同意（P1）

**単独確認** 必須2項目で保存でき、要約プロンプトをコピーできる。未同意・旧版同意で外部送信0件。

- [ ] T008 [P] [US2] `frontend/src/pages/ProfileSetup.tsx` に必須・任意の表示、要約プロンプト、同意文と登録済み状態を実装する。依存 T004。
- [x] T009 [US2] `supabase/functions/otuge-api/profile.ts` に本人の取得・保存と版付き同意を実装する。data-model.md の `プロフィール.職業`、`プロフィール.あなたについて`、`プロフィール.性別`、`プロフィール.生年月日`、`LLM同意.通知文の版`、`LLM同意.許可された送信項目の版`、`LLM同意.同意日時` を適用。依存 T005、T006。登録条件の実際の確保は T013 に接続する。

## Phase 5 — US-03 分身登録（P1、#3・#5）

**単独確認** 許諾済みのPLYを選んで変換・確認・登録でき、PLY送信は0件。失敗時に再選択できる。

- [ ] T010 [P] [US3] `frontend/src/avatar/registration.tsx` と `frontend/src/avatar/convertPly.ts` に変換・調整・進行表示・失敗復帰・技術クレジットを実装する。依存 T004、#3の変換手順。接続時に T011。
- [x] T011 [US3] `supabase/functions/otuge-api/avatar.ts` にアップロード予約と確定を実装する。data-model.md の `分身の版.user_id`、`分身の版.private object key`、`分身の版.サイズ`、`分身の版.状態` と `プロフィール.有効な分身の版` を適用する。確定後の上書き・削除と再送による有効版の巻き戻りを防ぐ。依存 T005、T006。

## Phase 6 — US-04 初回生成（P1、#4・#6）

**単独確認** 3条件が異なる順序で揃っても同じ初回枠が1件だけ生成される。所有者にだけ公開でき、読込・再ログインで再生成されない。

- [x] T012 [P] [US4] `supabase/functions/otuge-dispatch/fortune-provider.ts` にOpenAI `gpt-6-luna`（Responses API・`reasoning.effort=none`・構造化JSON）を第一候補としたLLMアダプター（模擬モード切替付き）、失敗分類、`オツゲ枠.本文と出典（llm / fallback_draft・内部失敗分類）` への記録とAPI設定不備時（`configuration` / `upstream_auth`）の非機密アラートログを実装する。実接続の有効化は #4 の実API確認、同意文、送信項目の確定後。#4の検証準備そのものは別依頼とする。依存 T002。
- [x] T013 [US4] `supabase/migrations/0002_fortune_transitions.sql` と `supabase/functions/otuge-dispatch/index.ts` に初回枠確保・入力固定・本文確定・公開を実装し、T009・T011から確保を呼ぶ。`supabase/functions/otuge-api/initial.ts` に失敗した初回だけの再試行APIを実装する。data-model.md の `生成入力.オツゲ枠ID`、`生成入力.実行トークン`、`生成入力.同意の版`、`生成入力.許可済みプロフィールのスナップショット`、`生成入力.分身版`、`生成入力.ポーズ版と原案`、`オツゲ枠.分身版`、`オツゲ枠.ポーズ版`、`オツゲ枠.世代番号`、`オツゲ枠.本文と出典`、`オツゲ枠.実行トークンと期限`、`オツゲ枠.公開日時`、`利用者の配信状態.初回成功日`、`利用者の配信状態.最新結果ID` を適用。依存 T005、T009、T011、T012。
- [x] T013a [US4] `supabase/migrations/0003_fortune_target_time.sql` と `supabase/functions/otuge-dispatch/fortune-provider.ts` に予言対象日時（`オツゲ枠.予言対象日時`・`ポーズの版.時間帯`）とチェキ観察文プロンプトを実装する。実行権の確保時に翌日JSTの時刻をポーズの時間帯から5分刻みで選んで固定する。同じJST日付の再試行では維持し、日付をまたいだ再試行では同じ枠・ポーズのまま翌日分を選び直す。生成中に日付をまたいだ実行は送信・公開せず `failed` に戻し、公開済みの内容は変更不可にする。LLMへ `targetDate`・`targetTime` を渡して日時なしの本文を受け取り、`GET /fortunes/latest` の `body` に `M月D日 HH:MM、` を一度だけ合成し `targetAt` を追加する。`supabase/tests/fortune_target_time.test.sql` で時間帯・5分刻み・JST境界・月末年末・日付またぎ・当日/翌日/3日後の再試行・23:59開始で0時以降に完了・古いトークンの拒否・原案フォールバック・既存データ・権限を模擬時計で確認する。依存 T013、#4 の `CHEKI_INSTRUCTIONS`。Issue #15。

## Phase 7 — US-06 本人の最新分と静止画（P1、#5・#6）

**単独確認** 架空の公開済み結果で画面と描画を確認できる。接続後は同じ結果の表示・描画再試行で予言を再生成しない。

- [ ] T014 [P] [US6] `frontend/src/pages/FortunePage.tsx` と `frontend/src/avatar/renderStill.ts` に静止チェキ・本文・状態表示、初回生成失敗の再試行と、同じ入力で行う画像だけの再試行を実装する。依存 T004、許諾済みまたは架空の素材。実接続は T013、T015。描画入力は `render.pose`（`staticPose`・`camera`・`backgroundId`）、fixtureは `contracts/fixtures/`。旧ポーズ（`staticPose: null`）は本文だけを表示する。
- [x] T014a [US6] `supabase/migrations/0005_static_pose_render.sql` で `pose_versions.display_settings` に素材の `poseId`・静止ポーズJSON・カメラ設定・背景IDを格納し（CHECK制約で形を固定）、`GET /fortunes/latest` の `render.pose` を `{ scenarioId, poseId, cameraId, backgroundId, camera, staticPose }` にする。1行＝1シチュエーション。開発用の架空ポーズは `supabase/seeds/dev/`。試験は `supabase/tests/static_pose_render.test.sql`・`static_pose_smoke.py`。[ポーズの描画データ契約](contracts/pose-render.md)
- [ ] T014b [US6] ポーズ定義JSONから検証済みSQLを作る一括登録スクリプト（仕様は[ポーズの描画データ契約](contracts/pose-render.md#正式なポーズの一括登録スクリプトは別pr)）と、ポーズ抽選の改善（シチュエーション数の偏り・時間帯）。別PR
- [x] T015 [US6] `supabase/functions/otuge-api/fortune.ts` で公開済み最新分の取得を実装する。利用者JWTから生成枠へ直接アクセスできず、公開前の画像取得・一覧・署名URL発行も不可であることを `supabase/tests/fortune_visibility.test.sql` で確認する。依存 T005、T006、T013。
- [ ] T016 [US6] `tests/e2e/first-fortune.spec.ts` と `specs/002-oracle-web-mvp/quickstart.md` に初回通しの確認結果を残す。12/10に実機の変換・本人静止画・LLM本文を確認する。依存 T007〜T015、開発用Supabase、#6 の初回素材と選定済みLLM。

## Phase 8 — US-05 通常公開（P2・MVP必須）

**単独確認** 模擬時計で予約から公開まで進め、JST日付の境界、期限切れ、複数実行、未公開分の非公開を確認できる。

- [x] T017 [US5] `supabase/migrations/<次の空き番号>_fortune_cron.sql`（`0004` は T020、`0005` は静止ポーズAPI（T014a）が使用。番号はマージ順で決める） と `supabase/functions/otuge-dispatch/schedule.ts` に通常枠、生成と公開の締切、Cronを実装する。同じ処理で置き換えた結果・期限切れの枠・参照のなくなった素材を回収する。日次枠は確保・公開時に現在の配信世代（`fortune_slots.generation`）を持たせる（D-02の表示判定に使うため）。data-model.md の `オツゲ枠.生成開始予定`、`オツゲ枠.公開予定`、`オツゲ枠.公開日・対象日` と `利用者の配信状態.通常枠の最終確保日` を適用。依存 T013。D-01（決定）: 通常公開は JST 08:00以上22:00未満、22:00以降に未公開の日次分は破棄、初回生成は対象外。実装は `0006_daily_fortune_schedule.sql` と `otuge-dispatch/schedule.ts`、運用は [日次オツゲとCron](../../docs/dispatch-cron.md)。
- [x] T018 [US5] `supabase/tests/schedule.test.sql` で生成直前のプロフィール・分身編集、取得後の編集、日付越え、締切前後と重複防止を確認する。依存 T017。HTTP経由の確認は `schedule_smoke.py`。

## Phase 9 — US-07 登録情報編集（P2・MVP必須）

**単独確認** 全プロフィール項目と分身を更新でき、失敗時は有効な旧版が残る。既に表示した結果は変わらない。

- [ ] T019 [P] [US7] `frontend/src/pages/EditProfile.tsx` にプロフィール編集、分身差し替え、要約プロンプト、保存失敗時の復帰を実装する。依存 T008〜T011。予約後の変更反映は T018 で検証。

## Phase 10 — US-08 停止・再開（P2・MVP必須）

**単独確認** 初回・通常処理中の停止で旧処理が公開されず、再開操作の当日に生成せず翌日以降に復帰する。

- [x] T020 [US8] `supabase/migrations/0004_delivery_control.sql` と `supabase/functions/otuge-api/delivery.ts` に配信世代の変更、初回枠保留、翌日の同じ初回枠での復帰を実装する。data-model.md の `利用者の配信状態.停止状態`、`利用者の配信状態.世代番号`、`利用者の配信状態.再開日`、`オツゲ枠.状態`、`オツゲ枠.世代番号`、`オツゲ枠.実行トークンと期限` を適用。依存 T013、T017。
- [ ] T021 [P] [US8] `frontend/src/delivery/DeliveryControls.tsx` に登録情報・メニュー・停止中画面の操作を実装する。依存 T004、T019、T014。T020とはfixtureで並行可能。
- [x] T022 [US8] `supabase/tests/delivery.test.sql`（HTTP経由は `delivery_smoke.py`） で初回の生成途中・本文確定後の停止、旧トークン拒否、再開日当日と翌日、同意不足からの復帰、停止前の公開分を再開後に再表示しないこと（JST境界・再開後の新しい公開・停止と再開の繰り返し・Storageの旧画像と旧分身の拒否）を検証する。依存 T020。

## Phase 11 — US-09 ログアウト（P2・MVP必須）

**単独確認** 同じ端末でログアウトして別アカウントに切り替えても、前の本文・画像を表示しない。

- [ ] T023 [US9] `frontend/src/auth/signOut.ts` と `tests/e2e/session.spec.ts` でログアウトと描画データ破棄を実装し、再認証・別アカウント復帰を検証する。依存 T007、T014。

## Phase 12 — US-12 PNG保存（P2・MVP必須）

**単独確認** 画像準備前は保存ボタンを無効化し、準備後はチェキと本文だけをPNGにして実機で開ける。

- [ ] T024 [P] [US12] `frontend/src/avatar/exportCard.ts` と `frontend/src/components/SaveCardButton.tsx` に画像＋本文のPNG保存と再試行を実装する。依存 T014。Android・iPhoneで保存したファイルを確認する。

## Phase 13 — US-13 Calendar（P2・追加、#10）

**単独確認** Googleログインと別に同意・解除でき、取得失敗や失効でも通常生成を継続する。

- [ ] T025 [US13] `supabase/functions/otuge-api/calendar.ts` と `frontend/src/delivery/CalendarSettings.tsx` に任意連携を実装する。依存 T017、#10での権限・継続認可・保存範囲の確定。必須機能の完了後。

## 最終フェーズ — 統合と追加目標

- [ ] T026 [P] `spikes/load-check/README.md` に #7 の模擬負荷と会場回線・実機の結果を記録する。実APIの測定は上限決定後。依存 T016。
- [ ] T027 `tests/e2e/mvp.spec.ts` で2アカウント、初回・通常公開、停止・再開、編集、PNG、ログアウトを通す。依存 T016、T018〜T024。12/11の主要機能確認と12/12の再確認に使う。
- [ ] T028 [P] `spikes/pwa-entry/README.md` に #9 のPWA・通知の実機検証を残す。依存 T027。優先度の高い追加目標。
- [ ] T029 [P] `spikes/glb-print/README.md` に仮GLBの写真差し替えと端末負荷を記録する。依存 #6 の仮素材。初回結合の担当・時間を圧迫しない枠で進める。
- [ ] T030 [P] `spikes/headless-render/README.md` に #11 の実GPU・30回連続計測と採否判断を記録する。依存 許諾済み素材とWindows機。スマホでの必須経路とは独立。

## 依存関係と担当ごとの開始点

担当は[チーム運用](../../docs/team.md#担当)とIssueを正とする。

- **FE（`shun-god` 統括）**: `frontend/` と FE CI（T001・T003・T004・T007・T010・T014の描画・T023・T024のPNG処理）。画面は `oliveoiler`（T007の画面・T008・T019）と `DAVM26`（T014の画面・T021・T024のボタン）。モックで独立して開発し、3D変換は `shun-god` の既存実装を使う。
- **BE（`issy-088`）**: `supabase/`。残りは T017・T018（日次生成）。T020・T022（停止・再開）は実装済み。クラウド反映は手動で、適用済みのマイグレーションは変更しない。
- **統合**: T016で実機の初回通し、T027で主要MVP全体を確認する。PWA、GLB、PC事前描画、Calendarを必須経路の依存にしない。
