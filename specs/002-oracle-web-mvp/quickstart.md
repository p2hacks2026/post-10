# 検証手順 — OTUGE Web MVP

開発ブランチのリポジトリ直下で実行する。FE単独の起動と各モック画面のURLは[フロントエンド開発手順](../../frontend/README.md)を参照。

## 準備と起動

- Node.js 22.12以降とnpmを使い、`package-lock.json`で依存を固定する。Supabase CLI（`npx supabase`）とDockerはローカルDB・RLS検証に使う。[Viteの実行環境](https://vite.dev/guide/)・[Supabaseローカル開発](https://supabase.com/docs/guides/local-development)
- フロントのローカル設定にURLと公開用キーだけを渡す。LLMや内部処理の秘密値は開発用のEdge Functions側で扱う。架空データのモードは開発・PRプレビュー専用。
- 端末はAndroid ChromeとiPhone Safari、ユーザーはテスト用のA・B、素材は許可済みのPLY/GVRM/FBXを用意する。本人素材と秘密値はGitや報告に含めない。

```bash
npm --prefix frontend ci
npm --prefix frontend run dev
npx supabase start
npx supabase db reset --local
npx supabase functions serve
```

架空データの画面確認は最初の2コマンドで開始できる。DBリセットはテスト専用のローカル環境で実行する。Google認証と実端末の確認では、許可済みのコールバックを設定した開発用SupabaseとHTTPSフロントを使う。

```bash
npm --prefix frontend run typecheck
npm --prefix frontend run build

# lint・単体テスト・E2Eのコマンドは後続タスクで追加
npm --prefix frontend run lint
npm --prefix frontend test
npm --prefix frontend run test:e2e
npx supabase test db
```

CIと同じ手順をまとめて実行する方法は[BE CI](../../docs/backend-ci.md#4-ローカルでの再現方法)を参照する。個別に実行する場合は以下。

BEの単体テストと初回通しの確認（リポジトリ直下。Deno未インストールでも `npx` で実行できる）:

```bash
# LLMアダプター（模擬・外部通信0件）。最後に「ok | N passed | 0 failed」
(cd supabase/functions && npx -y deno@2 test --allow-env otuge-dispatch/)
# DB（pgTAP）。最後に「Result: PASS」
npx supabase test db
# 初回通し（別端末で `npx supabase functions serve` を起動しておく。既定は模擬LLM）。最後に「OTUGE initial-flow smoke test passed」
python3 supabase/tests/initial_flow_smoke.py
```

原案フォールバックの表示を外部通信なしで見る場合は、`OTUGE_LLM_MODE=live`・`OTUGE_LLM_LIVE_USER_IDS=ALL`・空の `OPENAI_API_KEY` だけを書いた一時的なenvファイル（`OTUGE_LLM_LIVE_USER_IDS` が空だと模擬LLMになる）を `npx supabase functions serve --env-file <ファイル>` に渡す。送信前に `configuration` として原案に切り替わり、`GET /fortunes/latest` の本文は `M月D日 HH:MM、<原案>` になる（このときスモークテストは `body_source` が `llm` でないため最後の確認で止まる）。

## 合格条件

| 確認 | 操作と期待結果 | 仕様 |
| --- | --- | --- |
| 12/10の初回通し | 実機でAをGoogle認証、職業・自己紹介を入力して同意。PLYから変換してGVRMを登録すると、初回のLLM本文と本人の静止画が1件表示される。途中離脱から復帰し、リロード・再ログイン・同時登録操作で初回分が増えない | SC-001・004・007・008 |
| データ境界 | 通信ログでPLY送信0件。BからAのプロフィール・GVRM・結果をGET/更新し拒否を確認。本人AのJWTでもDBの生成枠・入力を直接取得できず、公開前はAPIにも本文・ポーズ・画像キーが現れず、Storageの画像取得・一覧・署名URL発行も不可。公開後はAだけが最新分を取得できる。ログアウト後はアカウント切替でもAの表示が残らない | SC-001・002・008 |
| 予言対象日時 | 公開分の `targetAt` がJST・5分刻みで `targetDate` の日付にあり、`body` が `M月D日 HH:MM、` で一度だけ始まる。再閲覧・PNG保存・描画再試行と当日中の生成再試行で日時が変わらない。日付をまたいだ生成再試行では再試行日の翌日が対象日になり、23:59開始・0時以降完了の結果は公開されない（`supabase/tests/fortune_target_time.test.sql` の模擬時計）。原案フォールバックでも同じ形式 | FR-013、SC-007 |
| 同意・障害 | 同意なしで外部送信・生成0件。架空入力の正常時は生成本文、模擬LLM障害では確定した同じ原案。スマホ描画失敗時は本文を残し、画像だけ復帰できる。描画・閲覧・保存中のLLM再実行は0件。実API接続確認では内部の本文出典が `llm` であり、API設定ミスによる全件原案フォールバック（`configuration` / `upstream_auth` アラート）が発生していないことを確認する | SC-007・008 |
| 公開・停止・競合 | 初回成功日の通常公開0件。通常分の生成は公開の30〜60分前に開始。公開前・時刻到達後・JST日付またぎを検証。処理中に停止した通常枠は公開されず、再開日当日は生成・通常公開0件。翌日復帰し、並行実行でも同一日の公開は最大1件 | SC-002・008 |
| 初回の停止から復帰 | 初回を生成中または本文確定直後に停止し、旧トークンで返った本文を確定・公開できないことを確認。再開日当日は生成・再試行0件。翌日に登録条件が揃っていれば同じ初回IDで開始し、一度だけ公開する。条件が不足する場合は保留し、条件の成立後に同じIDで復帰する | FR-004・007、SC-002・004 |
| 生成入力の固定 | 通常枠の予約後・取得前にプロフィールと分身をAからBへ変更し、今回分はBを使う。取得後にCへ変更しても当該枠の送信入力・分身・ポーズと原案はB時点のまま。確定済みGVRMに対する利用者の上書き・削除も拒否される | US-07、SC-007・008 |
| Cron遅延と公開締切 | 08:00予定で07:30ちょうどは開始でき、07:31には開始不可。08:00以降に本文が揃えば設定した公開締切前に同じ枠を公開。締切以降と翌日の繰越は0件 | D-01、SC-002・008 |
| 画面とPNG | メイン画面のカメラは装飾、フッターなし。画像準備中は保存ボタンが無効。保存後に端末で開き、チェキと日本語本文が1枚でカメラやUIを含まないことを確認 | SC-003 |
| 予言の体験 | 架空5人・各3件の入力を固定し、本人らしさ、意外性、解釈の余地、ポーズとの関係をチームで比較。合格の観点は先に合わせる | SC-005・007 |
| 会場負荷 | #7で30・50・100人が10秒以内／同時に登録完了する条件を模擬。成功・拒否・失敗・重複、中央値・p95、費用を記録。実機と会場回線、実APIは別計測 | SC-006 |

試験ごとにコミット、日時、OS・ブラウザ、環境（架空／開発用／実機）、許諾素材のサイズ、結果と未検証範囲を記録する。登録やAPIの結果を共有する場合は機密値・実プロフィールを除く。GLBとPC事前描画は別枠で結果を記録する。
