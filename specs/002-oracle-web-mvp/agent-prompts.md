# OTUGE 担当別のAI依頼文（FE・BE独立開発版）

全員 `git fetch origin` 後に **`origin/integration/mvp`** を起点とする。[引き継ぎ方針](implementation-handoff.md) · [API契約](contracts/api.md)

## 1. エンジニアB（FE技術統括）向け — FE開発主導プロンプト

```text
あなたはOTUGEのフロントエンド技術統括（エンジニアB）を支援するAIです。
まず git fetch origin を実行し、origin/integration/mvp 上の AGENTS.md、docs/design.md、
specs/002-oracle-web-mvp/ の spec.md、contracts/api.md、contracts/client-render.md、
implementation-handoff.md を読んでください。
あわせて、私のローカルに既にある3D変換処理（PLY→GVRM変換・ライセンス解決済み）の成果物を確認し、
重複した検証や作り直しを避けてそのまま統合できる構成にしてください。

【FEの担当範囲と独立条件】
- 担当範囲: frontend/ 全体 と .github/workflows/frontend-ci.yml（supabase/ と spikes/fortune-quality/ には触れない）。
- FE内部のディレクトリ設計・状態管理・ルーティング・UI実装方針はFE統括の裁量で決めて構いません。
- 必須条件（BE未完成でもFEだけで完結できること）:
  1. Supabaseの環境構築が不要
  2. APIキーが不要
  3. Google認証なしで全画面を確認できる
  4. モックデータ（contracts/api.md の型とJSONに一致）で主要6状態
     （未ログイン・登録途中・待機 waiting・失敗 failed・公開済み published・停止中 stopped）を再現できる
  5. 後から VITE_API_MODE=live と VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY を設定するだけで実APIへ切り替えられる
- 3D処理は「① Gaussian-VRM＋FBXによる本人静止画PNG生成」と「② Blender製GLBによるカメラ・印刷演出（別枠・静止画フォールバックあり）」を明確に分離してください。

【今すぐ進める3ステップ】
1. origin/integration/mvp からブランチ（例: feat/fe-foundation）を切り、モック独立動作する frontend/ 初期構成（npm管理）と
   APIクライアント境界（mock/live切替）、既存3D変換モジュールの受け口を構築して integration/mvp 宛てにPRを出す。
2. デザイナー2人がFigma基準で並行実装しやすい画面タスク（平面的画面: Hero/ログイン/新規登録/初回設定/編集、
   およびオツゲ表示画面＋チェキ・本文PNG保存）をFE用Issueとして整理し、デザイナー向けClaude Codeプロンプトを作成する。
3. 12/10のスマホ初回結合（登録→同意→分身登録→初回表示→PNG保存）に向けて、contracts/api.md の型と一致していることを確認する。
```

## 2. Antigravity（BE Step 1）向け — Supabase基盤・DB/RLS・認証APIルーター

```text
OTUGEのバックエンド Step 1（T002・T005・T006）を実装してください。
AGENTS.md と specs/002-oracle-web-mvp/ の spec.md（FR-001〜008）、plan.md、data-model.md、
contracts/api.md、tasks.md（T002・T005・T006）、quickstart.md を読んでください。

【作業起点・ブランチ】
- リポジトリ: /home/issy/appB3/p2hack2027/post-10-team
- 作業場所: /home/issy/appB3/p2hack2027/worktrees/backend（ブランチ feat/15-be-foundation、Issue #15）
  ※ 未作成の場合のみ git worktree add -b feat/15-be-foundation ../worktrees/backend origin/integration/mvp で作成してください。
- Supabase CLIはグローバル未導入のため npx supabase を使用してください（Docker 29.3.1利用可能）。

【変更範囲（supabase/ のみに限定）】
1. supabase/config.toml、supabase/.env.example（キー名と架空値のみ）、supabase/functions/_shared/config.ts
2. supabase/migrations/0001_otuge_core.sql
   - data-model.md の全エンティティ・一意制約・状態制約を作成
   - RLS: 利用者JWTからオツゲ枠・生成入力への直接アクセスを全面拒否、他人のプロフィール/同意/分身へのアクセスを拒否
   - 非公開Storage（avatarsバケット等）の所有者限定ポリシー（未公開画像の一覧・取得・署名URL発行不可）
3. supabase/functions/otuge-api/index.ts
   - CORS（OPTIONSプリフライト、authorization / x-client-info / apikey / content-type 許可）
   - Supabase Auth JWT検証・認証主体からの所有者決定・Cache-Control: private, no-store・統一エラー形式（code / fieldErrors）
   - GET /me の実装（初回未登録時は 200 で全項目 null の profile と initialStatus: "missing_requirements" を返す）
4. supabase/tests/core_rls.test.sql（別アカウント拒否・公開前データ直接取得拒否の検証）

【対象外（絶対に触らないこと）】
- frontend/ 全体（FE統括の担当範囲）
- spikes/fortune-quality/、worktrees/fortune-quality/
- 本番Supabaseへのデプロイ、実APIキーのコミット

【完了条件・提出】
- npx supabase start / npx supabase db reset --local / npx supabase test db でマイグレーションとRLSテストが通ること。
- 変更ファイルが supabase/ のみであることを確認し、integration/mvp 宛てに Draft PR を作成してください。
```

## 3. Antigravity（BE Step 2〜3）向け — 登録・同意・分身Storage・`gpt-6-luna`初回生成・最新取得

```text
BE Step 1 の基盤上で、T009・T011・T012・T013・T015 を実装してください。
contracts/api.md、data-model.md、research.md（D-04・D-10）に準拠し、supabase/ のみを変更してください。
- PUT /profile、GET/PUT /llm-consent、POST /avatars/uploads & finish（確定後の上書き/削除拒否）
- fortune-provider.ts: OpenAI gpt-6-luna（Responses API・reasoning.effort="none"・Structured Outputs strict: true・store: false）を第一候補とし、mock/live切替可能。
  障害時のみ原案を無加工で返し、内部のオツゲ枠に body_source（llm / fallback_draft）と llm_error_code を記録し、
  configuration / upstream_auth 時は非機密の [OTUGE_ALERT] ログを出力して全件原案化を検知できるようにすること。
- 0002_fortune_transitions.sql、otuge-dispatch、POST /initial/retry、GET /fortunes/latest（公開済み最新1件のみ）。
```

## 4. デザイナー向け参照 — 初回素材1組・Figma画面差分（#5・#6）

```text
Issue #5（Figma画面差分）と Issue #6（初回結合用ポーズ素材1組＋仮GLB）を進めてください。
コード側の完了を待たずに進められます。Figma作業のみならGit操作は不要です。
最優先は Issue #6 の「最初のポーズ素材1セット」（ポーズID・FBX・フレーム/FPS・ポーズ説明・約50文字の完成予言原案・プレビュー画像・利用条件）の共有です。
画面実装の進め方と担当範囲はFE統括（エンジニアB）と合わせてください。
```
