# BE（バックエンド）CI の説明

オツゲのバックエンド（`supabase/` 配下）は、プルリクエスト（PR）を作るたびに GitHub Actions が自動でテストします。この文書では、その仕組みと結果の見方、失敗したときの対処を説明します。

FE（`frontend/` 配下）のCIは別のワークフローで、この文書の対象外です。

## 1. 目的と構成

AIエージェントが主にコードを書いているため、人の目だけでは「既存機能が壊れた」「他人のデータが見えるようになった」といった問題を見落とすおそれがあります。そこで、PRごとにまっさらな環境を用意してテストを自動実行し、問題を早く見つけます。

| 項目 | 内容 |
| --- | --- |
| ワークフロー | [.github/workflows/backend-ci.yml](../.github/workflows/backend-ci.yml) |
| 補助スクリプト | [supabase/scripts/backend-ci.sh](../supabase/scripts/backend-ci.sh)（CIとローカルで同じ手順を実行する） |
| 実行環境 | GitHub の Linux ランナー（`ubuntu-24.04`）。PRごとに新しい環境が作られ、終わると消える |
| 使うもの | ランナー内のローカル Supabase、模擬LLM、テストの中で作る架空データ |
| 使わないもの | クラウドの Supabase、実際の OpenAI API、GitHub の Secrets、本人のスキャン素材 |

### ジョブの流れ

```text
changes（BEに関係する変更か判定）
   ├─ deno      … 1. 型チェック → 2. 単体テスト
   └─ supabase  … 3. 起動 → 4. マイグレーション確認 → 5. pgTAP → 6. 結合テスト → 7. 後処理
backend-ci-result（上の結果をまとめて 成功 / 失敗 を決める）
```

`deno` と `supabase` は同時に動くので、どちらかが失敗してももう一方の結果は確認できます。

### いつ動くか

| きっかけ | 動き |
| --- | --- |
| `integration/mvp` または `main` 宛てのPRを作成・更新したとき | `changes` が差分を見て、BEに関係する変更があればテストを実行 |
| Actions 画面から手動実行（workflow_dispatch） | 差分に関係なく全テストを実行 |

BEに関係する変更として扱うファイルは次のとおりです（ワークフローの `BACKEND_PATHS` で管理）。

- `supabase/` 配下すべて（マイグレーション、Edge Functions、テスト、設定、補助スクリプト）
- `.github/workflows/backend-ci.yml`（このCI自身）
- リポジトリ直下の `deno.json` / `deno.jsonc` / `deno.lock` / `.dvmrc` / `.tool-versions`（今後追加された場合）

`frontend/` だけ、または `docs/` などの文書だけを変えたPRでは、重いテストは「スキップ」になります。それでも最後の `backend-ci-result` ジョブは必ず動いて結果を出すため、チェックが「Pending（待機中）」のまま残ることはありません。将来ブランチ保護で必須チェックにする場合は **`backend-ci-result`** を指定してください（設定自体はこの作業の対象外です）。FE側のCIとチェック名が重ならないよう、BE専用の名前にしています。

`backend-ci-result` は次の規則で成功・失敗を決めます。

| 条件 | 結果 |
| --- | --- |
| `changes`（変更判定）が成功していない | 失敗 |
| 判定が `true`（BEに関係する変更あり） | `deno` と `supabase` が両方成功したときだけ成功。スキップやキャンセルも失敗扱い |
| 判定が `false`（BEに関係する変更なし） | テストの省略を許可して成功 |
| 判定が空・未定義・それ以外の値 | 失敗（判定の不具合でテストが素通りするのを防ぐ） |

同じPRに続けてpushすると、古い実行は自動でキャンセルされ、最新のコミットだけがテストされます。

## 2. 自動実行されるテスト

| 番号 | 内容 | 対象（自動で見つける） | コマンド |
| --- | --- | --- | --- |
| 1 | Deno の型チェック | `supabase/functions/**/*.ts` すべて | `deno check` |
| 2 | Deno の単体テスト | `supabase/functions/**/*_test.ts`・`*.test.ts` | `deno test`（ネット接続の許可なし） |
| 3 | ローカル Supabase 起動 | `supabase/config.toml` | `supabase start`（不要なサービスは省略） |
| 4 | 空のDBへの全マイグレーション適用 | `supabase/migrations/*.sql` | ファイル一覧と適用済み一覧が一致するか確認 |
| 5 | pgTAP によるDBテスト（RLS・権限・状態遷移） | `supabase/tests/**/*.test.sql` | `supabase test db` |
| 6 | 結合テスト（Edge Functions をHTTPで呼ぶ） | `supabase/tests/**/*_smoke.py` | `supabase functions serve` で模擬LLMを起動し、各スクリプトを実行 |
| 7 | 後処理 | — | Edge Functions とローカル Supabase を停止し、DBデータを破棄 |

**テストを増やすときは、上の命名規則でファイルを置くだけでCIに自動で加わります。** ワークフローの修正は不要です。逆に、対象ファイルが1件も見つからない場合は「テストが消えた」とみなしてCIを失敗させます。

2026年12月12日時点の件数: 単体テスト197件、pgTAP 944件、結合テスト10本（`avatar_attempt_limit_smoke.py`・`avatar_gvrm_smoke.py`・`avatar_upload_limit_smoke.py`・`avatar_upload_race_smoke.py`・`avatar_validation_lease_smoke.py`・`delivery_smoke.py`・`initial_flow_smoke.py`・`push_smoke.py`・`schedule_smoke.py`・`static_pose_smoke.py`。この順で実行）。`avatar_gvrm_smoke.py` はGVRMの STORE・DEFLATE 両形式の登録・差し替えと、壊れた・未対応のZIPの拒否を確かめる。利用者が付けたZIP内のファイル名がログに出ないことも、ローカルEdge Runtimeのコンテナのログ（`docker logs`）で確かめる。環境変数 `OTUGE_GVRM_FIXTURE_DIR` を指定すると、そのフォルダーの `*.gvrm` も登録する（ローカル専用。CIでは指定しない）。`serve` は `otuge-dispatch` に模擬時計（本文の `now`）を許可する `OTUGE_DISPATCH_TEST_CLOCK=1` を渡す（ローカル試験専用。クラウドには設定しない）。`schedule_smoke.py` はこれを使って翌日の日次枠の予約・生成・公開と重複起動を確かめる。`serve` はWeb Pushを模擬送信（`OTUGE_PUSH_MODE=mock`、暗号化・署名まで行い通信しない）で起動し、その実行専用のVAPID鍵（`supabase/scripts/generate-vapid-keys.ts`）と内部トークン（テスト送信用・dispatch用、別々の値）を毎回作る（`stop` で消える）。このため `supabase` ジョブでもDenoを入れている。`push_smoke.py` は固定IDの架空ユーザー4人（全員を `OTUGE_PUSH_LIVE_USER_IDS`、1人だけを `OTUGE_PUSH_TEST_USER_IDS` に指定）で購読API・3端末の上限・登録のレート制限・テスト送信を確かめ、Edge Runtimeのログに購読URL・鍵・トークンが出ないことも確認する（[Web Push](web-push.md)）。`static_pose_smoke.py` は開発用seed（`supabase/seeds/dev/`）をローカルDBのコンテナへ `docker exec psql` で入れて確認し、最後にポーズの `is_active` を元に戻す。`avatar_validation_lease_smoke.py` は同じ予約への確定の同時送信で検証が1回だけになることと、Storageの停止時の動作を確かめる。Storageの停止はローカルのStorageコンテナを数秒だけ `docker pause` して再現する（ローカル専用）。FE用fixture（`specs/002-oracle-web-mvp/contracts/fixtures/`）とseedの一致もここで確認するが、fixtureだけを変えたPRではBE CIが動かない点に注意。

### 固定しているバージョン

バージョンはワークフロー冒頭の `env` で固定しています。更新するときはここと、この表を一緒に直してください。

| ツール | バージョン |
| --- | --- |
| Deno（型チェック・単体テスト用） | 2.9.9 |
| Supabase CLI | 3.5.0 |
| Python（結合テスト用） | 3.12 |
| ランナー | ubuntu-24.04 |

GitHub Actions の部品（`actions/checkout` など）は、書き換えられないようにコミットID（SHA）で固定しています。

### 安全のための設定

- 権限は `contents: read`（コードを読むだけ）。PRへの書き込みやデプロイの権限は持たせていません。
- Secrets を一切使いません。フォークからのPRでも同じように動きます。
- Edge Functions には `OTUGE_LLM_MODE=mock` と空の `OPENAI_API_KEY` を渡すため、実 OpenAI API は呼ばれません。Web Push も `OTUGE_PUSH_MODE=mock` で、Apple・Google等のPushサービスには接続しません。
- 補助スクリプトは、接続先がローカル（`127.0.0.1` / `localhost`）であることを確認してからテストします。
- ローカル Supabase の鍵はログに出る前にマスク（`***` 表示）します。
- タイムアウト: `changes` 5分、`deno` 10分、`supabase` 25分（起動10分・pgTAP 5分・結合テスト5分など工程ごとにも設定）。

## 3. GitHub 上での結果の確認方法

1. PRページ下部の「Checks」欄に `Backend CI / backend-ci-result` などが表示されます。緑のチェックは成功、赤のバツは失敗です。
2. 「Details」を押すと実行画面が開きます。左側にジョブ（`changes`・`deno`・`supabase`・`backend-ci-result`）が並びます。
3. 赤いジョブを開き、赤くなっている工程（例: `5. pgTAP DBテスト`）を展開するとログが読めます。
4. 実行画面の「Summary」には、`changes` がBEテストを実行すると判定したかどうかと、その理由が表示されます。
5. 手動実行は、リポジトリの「Actions」タブ → 左の「Backend CI」→「Run workflow」でブランチを選んで実行します。

## 4. ローカルでの再現方法

すべてリポジトリ直下（`frontend/` や `supabase/` があるフォルダ）で実行します。Docker が起動している必要があります。

```bash
# 1・2: 型チェックと単体テストだけ（Docker不要、数十秒）
bash supabase/scripts/backend-ci.sh static
```

成功すると最後に `ok | 21 passed | 0 failed` のように表示されます。

```bash
# 3〜7: Supabase を使うテストまで全部（数分）
bash supabase/scripts/backend-ci.sh all
```

最後に `==> BE CI の全工程が成功しました` と表示されれば成功です。途中で失敗すると `ERROR:` の行と調査用ログが表示されます。

工程ごとに実行することもできます: `typecheck` / `unit` / `start` / `migrations` / `db` / `serve` / `smoke` / `logs` / `stop`。例えば DBテストだけ直したいときは `start` の後に `db` を何度も実行できます。

注意点:

- `all` は最後にローカル Supabase を **停止** します。ローカルでは開発中のDBデータは残しますが、`OTUGE_CI_DISCARD=1` を付けるとデータも消します。大事なデータがあるときは付けないでください。
- 既定では `npx supabase` を使います。CIと同じ版で試すときは `SUPABASE_CLI="npx --yes supabase@3.5.0" bash supabase/scripts/backend-ci.sh all` のように指定します。
- Deno が入っていない場合は自動で `npx deno` を使います。
- ほかの worktree で同じ `project_id`（`otuge`）の Supabase が動いていると、起動に失敗したり、そちらのDB（別のマイグレーション）に対してテストしてしまったりします。`docker ps` で `supabase_db_otuge` が動いていないか確認し、動いていればその worktree で `npx supabase stop` を実行してから始めてください。
- 結合テストは自分で書いた架空のユーザー（`@example.test`）を作ります。本人のデータや実際の鍵は使いません。

## 5. 失敗したときの対処

| 失敗した工程 | よくある原因 | 対処 |
| --- | --- | --- |
| `changes` | ほぼ起きない（GitHub側の一時障害など） | 「Re-run jobs」で再実行 |
| 1. 型チェック | 型の誤り、存在しない関数の呼び出し、`npm:` 依存の更新による型変化 | ログの `TS` から始まる行のファイル・行番号を直す |
| 2. 単体テスト | ロジックの変更でテストの期待と合わなくなった | `FAILED` の行のテスト名を確認し、仕様と照らしてコードかテストを直す |
| 3. 起動 | Docker イメージの取得失敗、`config.toml` の誤り、マイグレーションのSQLエラー | ログの `ERROR` を確認。一時的な取得失敗なら再実行 |
| 4. マイグレーション確認 | マイグレーションファイル名の形式違い、適用漏れ | ファイル名を `番号_説明.sql` の形にそろえる |
| 5. pgTAP | RLS・権限・関数の変更でDBテストが失敗 | `not ok` / `Failed test` の行のテスト名を確認。`No plan found` はSQLが途中でエラーになった印 |
| 6. 結合テスト | API の応答コードや内容の変化 | `AssertionError: (メソッド, パス, 実際のコード, 期待コード)` を確認。続く「失敗時の調査ログ」に Edge Functions とDBのログが出る |
| タイムアウト | 無限待ち、起動が極端に遅い | 再実行しても続くなら、どの工程で止まったかを担当Issueに記録 |

直し方が分からないときは、失敗した工程名・ログの該当部分（秘密値がないことを確認してから）・PR番号を担当Issueに書いて相談してください。テストを消したり弱めたりして通すのは避けてください。

## 6. CIで保証できない範囲

CIが緑でも、次のことは確認できていません。必要に応じて手動で確認してください。

- **クラウド環境**: 本番・開発用のクラウド Supabase の設定、Google OAuth、Cron、Secrets の設定。
- **実 OpenAI API**: 本文の品質、実APIの応答形式の変化、料金・レート制限。CIは模擬LLMのみです。
- **Edge Functions の実行時の差**: 型チェックは Deno 2.9.9 で行いますが、実際の Edge Runtime（CLI 3.5.0 同梱の版）は別の Deno の版です。
- **依存パッケージの固定**: `npm:@supabase/supabase-js@2` はロックファイルがなく、2.x の最新版が使われます。
- **FE との結合・実機**: スマホでのPLY→GVRM変換、描画、PNG保存、画面表示。
- **負荷・性能**: 会場での同時登録（SC-006）。
- **通常（毎日）の配信**: 時刻の規則・重複防止・停止との組み合わせは模擬時計（pgTAP・結合テスト）で確認している。実時間で1日を通した動作と、実際の公開の遅れはクラウドで確認する（[日次オツゲとCron](dispatch-cron.md)）。
- **Cron**: CIは `otuge-dispatch` を直接呼ぶだけで、pg_cron・pg_net・Vault による定期実行は動かさない。クラウドでの有効化・確認・停止は [日次オツゲとCron](dispatch-cron.md) の手順で行う。
- **既存テストが書かれていない観点**（下の「既知の不足」を参照）。

### 既知の不足（2026年12月10日の確認結果）

既存テストに一時的な不具合を入れて、検出できるかを確認しました（検証用の変更はコミットしていません）。代表的な不具合はすべて検出できましたが、次のテストが不足しています。

| 優先度 | 不足している観点 |
| --- | --- |
| 高 | LLM障害時の通し確認: 模擬LLMが常に成功するため、HTTP経由で「障害→原案で公開」「生成失敗→`/initial/retry`で同じ初回枠を再実行→公開」の流れを確かめていない（単体・DBテストでは部分的に確認） |
| 高 | 同意なしの通し確認: プロフィールと分身があっても同意がない場合に、生成・外部送信が0件であることをHTTP経由で確かめていない |
| 中 | 認証の異常系: 期限切れ・改ざんされたJWTで `otuge-api` が401を返すこと、`otuge-dispatch` が匿名キーや認証なしで401を返すこと（トークンなしの401は起動確認で間接的に確認している） |
| 中 | Storage の異常系をHTTP経由で: 他人の分身の取得、公開前画像の署名URL発行、確定済みGVRMの上書き（DBテストではSQLレベルで確認済み） |
| 中 | 入力の異常系: 必須項目の空欄・長さ超過・型違い、50MiB超のアップロード予約、CORS の許可外オリジン |
| 低 | GVRM検証の否定テストの一部が「拒否されたこと」だけを確認し、拒否理由までは見ていない（多重チェックのどれが効いたか分からない） |
| 低 | `fortune_visibility.test.sql` は件数を宣言しない `no_plan()` 方式。途中のSQLエラーは検出できるが、テストの一部が消えても気づけない |
| 低 | 結合テストはJSTの日付を使うため、日本時間0時をまたいで実行すると失敗する可能性がある |

## 7. デプロイについて

このCIはテストだけを行い、**デプロイ（クラウドへの反映）は行いません**。BEのデプロイ（マイグレーションの適用、Edge Functions の公開、Secrets の設定）は、これまでどおり担当者が手動で行ってください。
