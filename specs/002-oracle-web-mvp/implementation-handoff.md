# OTUGE 実装への引き継ぎ（FE・BE独立開発版）

[仕様](spec.md) · [計画](plan.md) · [実装タスク](tasks.md) · [APIとモック切替契約](contracts/api.md#並行開発用の契約) · [描画契約](contracts/client-render.md) · [担当別のAI依頼文](agent-prompts.md) · [検証手順](quickstart.md)

## 1. 全員共通の開発起点とディレクトリ境界

- **唯一の起点ブランチ**: `origin/integration/mvp`（PR #1・#12・#14 の全仕様・設計・契約を含む最新コミット）。実装PRの宛先も `integration/mvp` に統一する。仕様・設計PRのマージを待たずに今すぐ並行開始できる。
- **FEとBEの完全分離（競合ゼロの設計）**:
  - **FE担当範囲**: `frontend/**`、`.github/workflows/frontend-ci.yml`（およびFE側の検証 `spikes/glb-print/` 等）。
  - **BE担当範囲**: `supabase/**`（`config.toml`、`migrations/`、`functions/`、`tests/`）。
  - **共有するのは契約のみ**: [contracts/api.md](contracts/api.md) と [contracts/client-render.md](contracts/client-render.md)。

## 2. 体制と委任範囲（※メンバー合意確認前の提案を含む）

> **注意**: 以下のFE統括委任は 2026-12-09 時点の本人の希望・提案であり、エンジニアB・デザイナーとの合意確認後に正式確定とする。既存のIssue担当（#3: `shun-god`、#5・#6: `oliveoiler`・`DAVM26`）は尊重する。

| 領域 | 担当（提案） | 責任範囲 |
| --- | --- | --- |
| **FE統括・3D** | エンジニアB（`shun-god`） | `frontend/` の初期構築・内部設計・実装方針、既存実装済みの3D変換処理（ライセンス解決済み）と静止画描画の統合、デザイナーへの画面実装指示、FEのIssue作成・進捗管理、FE関連PRのレビュー・マージ判断 |
| **画面・デザイン・素材** | デザイナー2人（`oliveoiler`・`DAVM26`） | Figma基準の画面実装、素材・GLB・演出、初回用ポーズ・予言原案1組の先行共有（#5・#6）、発表準備（#8） |
| **BE・DB・認証・LLM・インフラ** | 本人（`issy-088`）＋Antigravity | `supabase/` 全体の実装、Google認証・RLS・非公開Storage、OpenAI `gpt-6-luna` 生成と異常検知、FE・BE結合（12/10） |

- エンジニアBは既に3D変換処理のライセンス課題解決および変換処理を実装済みとの報告がある（GitHub未push）。**FE側での重複検証・重複実装は行わず**、エンジニアBが既存の変換実装をそのまま組み込める形で `frontend/` を構築する。

## 3. FE独立開発の必須条件

FEはBEの完成やSupabaseの環境構築を待たず、以下を満たす構成で進める（内部構成はFE統括に委任）。

1. Supabaseの環境構築が不要
2. APIキーが不要
3. Google認証なしで全画面を確認できる
4. BEが未完成でも開発できる
5. モックデータで主要状態（未ログイン・登録途中・待機・失敗・公開済み・停止中）を再現できる
6. 後から `VITE_API_MODE=live` と `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` の設定だけで実APIへ切り替えられる

## 4. BEの実装順序（FE引き渡し後）

1. **BE Step 1（着手最優先）**: ローカルSupabase設定（`config.toml`・`_shared/config.ts`）、コアDB・RLS・非公開Storageポリシー（`0001_otuge_core.sql`）、CORS対応 `otuge-api` 共通基盤と `GET /me`（T002・T005・T006）
2. **BE Step 2**: プロフィール保存・版付きLLM同意API（`PUT /profile`・`GET/PUT /llm-consent`）と非公開GVRMアップロード予約・確定API（`POST /avatars/uploads` & `finish`）（T009・T011）＋作成済み開発用Supabaseの実接続確認
3. **BE Step 3**: OpenAI `gpt-6-luna` 実API 5件疎通確認、LLMアダプター（`body_source`・`llm_error_code`・非機密 `[OTUGE_ALERT]` による全件原案フォールバック検知付き）、初回枠一意生成・再試行API、公開済み最新オツゲ取得API（T012・T013・T015）
4. **12/10 FE・BE結合（T016）**: 実機スマホでGoogleログイン→プロフィール→同意→分身登録→初回自動生成→本人画像＋LLM予言表示→PNG保存を通す
5. **BE Step 4（12/10結合後〜12/11）**: 通常日次生成Cron・締切（`0004_fortune_cron.sql`）と配信停止・翌日再開（`0005_delivery.sql`・`PUT /delivery`）（T017・T018・T020・T022）、主要MVP結合確認（T027）

## 5. レビューとPR統合順

1. **仕様・設計レーン**: **PR #12**（`002-oracle-web-mvp ← docs/2-implementation-prep`）→ **PR #14**（baseを `002-oracle-web-mvp` へ変更してマージ）→ **PR #1**（4人合意をIssue #2へ記録後にDraft解除して `main` へマージ）。
2. **実装レーン（独立）**: すべてのFE・BE実装PRは `integration/mvp` を起点・宛先とする。PR #1が `main` に入った後、`integration/mvp → main` で実装差分を統合する。
3. **検証レーン（独立）**: Issue #4 の **PR #13**（`feat/4-fortune-quality`）は検証記録用として独立管理する。
