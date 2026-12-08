# OTUGE 担当別のAI依頼文

実装担当に該当するブロックをそのまま渡す。各担当は `git fetch origin` 後に `origin/integration/mvp` のコミットを確認し、別worktreeを使う。ブランチが既にあれば、既存担当の作業先を確認してから再利用する。[共通起点と依存](implementation-handoff.md)

## Antigravity — 共通実装基盤

```text
OTUGEの共通実装基盤を作成してください。AGENTS.md と specs/002-oracle-web-mvp/ の
spec.md、plan.md、tasks.md の T001〜T004、contracts/api.md、quickstart.md を読んでください。
origin/integration/mvp を起点に別worktreeで feat/mvp-foundation を使ってください。
依存関係管理は npm（package-lock.json）に統一してください（pnpmは使いません）。
変更範囲は frontend/ の package.json・package-lock.json・vite.config.ts・wrangler.jsonc・.env.example・
src/main.tsx・src/App.tsx（/ /login /signup /setup /fortune /settings の最小ルーティング骨格）・
src/api/types.ts・src/api/fixtures.ts（waiting / published / stopped / failed / unauthenticated の切替）、
supabase/config.toml・supabase/.env.example・supabase/functions/_shared/config.ts、
.github/workflows/frontend-ci.yml です。
サンプル環境設定はキー名と架空値だけを書き、認証情報は管理者から別経路で受け取ります。
本番用の設定変更・デプロイ、DBテーブル、登録・生成の本実装、spikes/fortune-quality/ には着手しないでください。
FEにはAppシェル・ルーティング骨格・API型・fixture・npm実行コマンド、BEにはSupabase設定と環境変数の契約を渡してください。
完了条件は npm --prefix frontend install && npm --prefix frontend run dev で架空データ起動でき、
lint・typecheck・test・build の4チェックとローカルSupabase設定の起動手順を再現できることです。
変更ファイルを確認後、integration/mvp 宛てに最初のDraft PRを出し、T001〜T004と実行結果、
未確認事項を記載してください。他の実装担当はこのPRのマージを待たずに進みます。
```

## FE担当 — 登録・オツゲ表示・設定・保存

```text
AGENTS.md と specs/002-oracle-web-mvp/ の spec.md の US-01、02、06〜09、12、
plan.md、tasks.md、contracts/api.md、contracts/client-render.md、quickstart.md を参照してください。
origin/integration/mvp を起点に別worktreeで feat/mvp-frontend を使ってください。
T007・008・014・019・021・023・024を担当します。変更範囲は frontend/src/ の
auth、pages、components、delivery と必要な画面用CSSです。基盤の types.ts / fixtures.ts を利用します。
frontend/src/avatar/ と依存・起動設定、supabase/、spikes/fortune-quality/ は編集範囲外です。
API契約の同じJSONでfixtureを作り、未登録、待ち、初回失敗、停止・再開日待ち、公開済み、
認証切れを先に確認してください。分身登録・静止画は3D担当の結果を受け取り、
初回の生成再試行と画像だけの再試行を分けます。確認済みの公開結果で保存PNGを作成してください。
完了条件は、fixtureと実接続で同じ画面状態を使え、表示・編集・ログアウト・保存が通ることです。
スマホ幅、保存ボタンの有効化、別アカウントへの切替、チェキと本文だけのPNGを確認してください。
基盤取り込み後にローカル起動・Lint・型・テスト・ビルドを確認し、integration/mvp 宛てに
Draft PRを提出してください。対象T番号、fixture／実接続の結果、BE・3Dへの接続残件を記載します。
```

## BE・AI担当 — 認証境界・登録・生成・公開

```text
AGENTS.md と specs/002-oracle-web-mvp/ の spec.md の FR-002〜005・007・008・013、
plan.md、tasks.md、data-model.md、contracts/api.md、quickstart.md を参照してください。
origin/integration/mvp を起点に別worktreeで feat/mvp-backend を使ってください。
T005・006・009・011・012・013・015・017・018・020・022が対象です。
変更範囲は supabase/migrations/、supabase/functions/otuge-api/、otuge-dispatch/、
supabase/tests/ です。基盤担当のconfig、フロント、spikes/fortune-quality/ は編集範囲外です。
FEには契約と同じ公開JSONを返します。3Dには非公開GVRMのアップロードと確定結果を返します。
模擬LLMで先行し、第一候補の OpenAI gpt-6-luna（Responses API・reasoning.effort=none・構造化JSON）で
実API品質・送信項目・同意文・利用枠を確認してから実サービスを有効化します。
障害時の原案フォールバックは、内部のオツゲ枠に body_source と llm_error_code を記録し、
configuration / upstream_auth 時に非機密の [OTUGE_ALERT] ログを出して全件原案化を検知できるようにしてください。
開始時に入力を固定し、初回と通常枠を一意にします。未公開分の本人アクセス拒否、
初回停止から同じ枠で翌日復帰、通常分の締切と重複防止を実装・確認してください。
ローカルSupabaseで、別アカウント、公開前の本人JWT、停止後の旧実行結果、模擬時計を試験します。
完了条件は、これらの試験が通り、同意済みの本人の公開結果をFEが契約どおり取得できることです。
integration/mvp 宛てにDraft PRを提出し、対象T番号、DB・契約試験、実接続の残件を記載してください。
```

## 3D担当 — スマホ変換・分身登録・静止画

```text
Issue #3 と AGENTS.md、specs/002-oracle-web-mvp/ の spec.md の US-03・06、
plan.md、tasks.md の T010、contracts/api.md、contracts/client-render.md、quickstart.md を参照してください。
origin/integration/mvp を起点に別worktreeで feat/3-mobile-conversion を使ってください。
既に自分の作業ブランチがある場合は変更を残し、共通起点との差分を確認してから取り込んでください。
変更範囲は frontend/src/avatar/ と spikes/mobile-conversion/ です。依存変更は基盤担当に渡します。
仮素材で変換・確認・失敗復帰と固定ポーズの静止画を先行し、FEへ登録画面と描画結果を渡します。
BEにはGVRMのみを本人用Storageへ送信し、確定結果を受け取ります。PLYは端末内だけで扱います。
完了条件はスマホで変換から確定まで進むこと、描画失敗時に画像だけを再試行できること、
確定済みの姿勢・本文が変わらないことです。Android・iPhoneの機種、素材サイズと時間、
再試行、通信ログでPLY非送信を確認し、未確認機種を記録してください。
integration/mvp 宛てにDraft PRを提出し、Refs #3、T010、再現手順、FEへの入出力を記載してください。
```

## デザイン担当 — 画面状態と初回用素材

```text
Issue #5 と #6、AGENTS.md、docs/design.md、specs/002-oracle-web-mvp/ の
spec.md、plan.md、contracts/client-render.md を参照してください。
#5の画面差分と#6の素材を既存の担当同士で分け、FE・3D・BEへ今日中に渡す形をまとめてください。
Figmaとリポジトリ外の操作モックで、登録・変換失敗・初回待機・表示・停止・保存の状態を確認します。
本人静止画に使う許諾済み素材1組のポーズID、FBXとフレーム時刻、説明、予言原案、
画角、利用条件を3D・BEへ渡し、画面状態と対象フレームをFEへ渡してください。
GLB演出の最終仕上げは初回の必須経路の依存にしません。完了条件は受け取った担当が
画面と初回素材を使えることです。Figmaと共有モックを照合し、差分・未確認・素材の利用条件を記録します。
FigmaだけならGitブランチとPRは不要です。チーム共有Markdownを追記する場合に限り、
origin/integration/mvp から別worktreeの docs/mvp-design-assets を使い、docs/design.md に限定し、
integration/mvp 宛てのDraft PRに Refs #5、#6 と対象版、確認手順を記載してください。
```

## 結合担当 — 12/10と12/11の通し確認

```text
AGENTS.md、specs/002-oracle-web-mvp/ の spec.md、plan.md、tasks.md の T016・T027、
quickstart.md と contracts/api.md を参照してください。
origin/integration/mvp の最新を基点に別worktreeの test/mvp-integration を使ってください。
変更範囲は tests/e2e/ と検証記録だけです。機能コードの修正は該当担当へ戻してください。
12/10はGoogle認証・本人登録・同意・分身変換・LLM本文・固定ポーズの静止画を実機で確認します。
12/11は通常公開、停止と翌日再開、プロフィール編集、アカウント切替、PNG保存まで確認します。
2アカウント、模擬時計、実機を使い、未公開分が見えず、再読込で重複しないことを確かめてください。
完了条件は、両日の対象シナリオを通し、失敗と未検証事項に担当・再現手順を添えて共有できることです。
許諾済み素材・開発用設定・有効な同意を担当から受け取り、手順と結果、詰まりを共有してください。
差分があれば integration/mvp 宛てにDraft PRを提出し、T016・T027と関連Issue、
fixture／実機の区別、未検証事項を記載してください。
```
