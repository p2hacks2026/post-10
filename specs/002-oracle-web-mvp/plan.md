# 実装計画 — OTUGE Web MVP

**日付** 2026-12-08（2026-12-10 更新） · **実装の起点** `integration/mvp`（設計はPR #12・#14でレビュー済み）

[機能仕様](spec.md) · [実装準備メモ](prep.md) · [技術調査](research.md) · [データモデル](data-model.md) · [API契約](contracts/api.md) · [描画と画面の契約](contracts/client-render.md) · [検証手順](quickstart.md) · [実装の引き継ぎ](implementation-handoff.md)

## Summary

本人がスマホで登録し、本人の分身と、LLMによる予言対象日時付きの約50文字の観察文（例: `12月11日 13:25、普段通話することは少ない人と、ぎこちなく通話する。`）を受け取れるようにする。Google認証、プロフィール、同意、GVRM登録が揃った時点で初回枠を確保する。本文を公開できたら同じポーズでスマホ描画し、チェキを表示する。翌日以降は日本時間の予定に沿って自動生成・公開する。停止・再開、ログアウト、PNG保存までがMVP。

利用者JWTでは公開前の枠や画像に直接アクセスできない。初回が停止された場合は同じ枠を保留し、再開操作の翌日以降に登録条件を再確認して復帰する。生成の入力は予約時には固定せず、実行権を取得する取引でプロフィール・分身・ポーズを固定する。詳細は[データモデル](data-model.md)と[検証手順](quickstart.md)を参照する。

## Technical Context

| 対象 | 実装方針 |
| --- | --- |
| フロント | TypeScript、React、Vite、Supabase JS、Three.js、Gaussian-VRM。Cloudflare Workers Static AssetsでSPAを配信。npm（`package-lock.json`）で依存を管理。分身はCC0素体を使うGVRM変換で端末内に作り、APIで受け取る静止ポーズJSONを適用して透過描画し、FE組み込みの抽象背景（オツゲIDで背景と切り出し位置が決まる）とブラウザ内で合成する（[描画契約](contracts/client-render.md#3d描画の方針)） |
| バックエンド | Supabase AuthのGoogle OAuth、PostgreSQL、非公開Storage、Edge Functions、Cron。型付きのLLMアダプターをサーバー側で使用（第一候補はOpenAI `gpt-6-luna`、Responses API・`reasoning.effort=none`・構造化JSON出力） |
| データ | プロフィールと配信状態、同意、分身の版、ポーズ素材、生成・公開状態。Storageには本人GVRMと、PC事前描画を採用した場合のPNG。ブラウザでPLYを変換 |
| テスト | Vitestで時刻・状態・LLM契約を検証。Playwrightで架空データの導線、Supabaseローカルで複数利用者・RLS・競合、実機で変換・描画・保存を確認 |
| 対象端末 | スマホ中心。Android ChromeとiPhone Safariを検証。変換できない場合は対応PCブラウザで登録し、スマホで続行する |
| 性能 | SC-006の30・50・100人で模擬計測。99%以上とp95 15秒以内は比較用。実素材・会場回線・少数の実API計測は別記録 |
| 運用 | 開発用Supabaseは作成済み。BE CI（GitHub Actions）は `integration/mvp` 宛てPRの必須チェック。FE CIは未作成（T003、`shun-god`）。フロントはCloudflare Workersで `integration/mvp` から配信する運用（管理は `issy-088`）。DB・Functions・Secretsと採用時の描画ワーカーは手動で反映し、マージと反映を区別する。環境の現状は[引き継ぎ資料](implementation-handoff.md#開発環境の状況) |

## Constitution Check

着手前に開発者からPR #12 `b47b48d` とFigmaをもとにClaudeで実装した操作モックの4人レビュー、初回導線とGLB検証方針への賛同を確認し、ローカル作業記録に残した。共有用の対象版・確認日・残件は [Issue #2](https://github.com/p2hacks2026/post-10/issues/2) で扱う。

| 原則 | 設計と受け入れ確認 |
| --- | --- |
| I・II MVP優先、スマホ中心 | 初回結合をスマホで通す。通常分もスマホで完結する構成から始める。追加機能は仕様の優先度を使う。SC-001・004・008 |
| III 体験 | 本人向けの予言、意外性、解釈の余地、チェキ下の本文。仮素材でも同じポーズを文章・表示・保存で使う。SC-003・005・007 |
| IV 保護 | 同意と所有者・公開境界はサーバーで検証。素材の利用条件を記録し、認証情報と本人データは秘密として扱う。SC-001・002・008 |
| V・VI 会場、早期検証 | 発表者も通常導線。架空データ・模擬時計の試験と実API・実機試験を分ける。SC-004・006 |
| VII 共有 | 仕様と契約を同じリポジトリで管理し、受け渡しと検証結果は既存Issueに対応付ける。 |

設計後の確認では、MVPに関わる各成功条件を[検証手順](quickstart.md)に対応付けた。D-01〜D-10の暫定設計と採否条件は[技術調査](research.md)に明示し、実機・実APIの完了判定は測定後に行う。

## Project Structure

下記は実装時の配置案。

```text
frontend/                        React SPA、認証と画面、ブラウザ変換・描画、PNG合成
supabase/
  migrations/                    DB、RLS、Storage、定期処理
  functions/
    otuge-api/                   利用者API
    otuge-dispatch/              内部実行、LLMアダプター
  tests/                         DBと権限、日次処理の検証
tests/e2e/                       Playwrightの通し確認
spikes/                          担当Issueごとの技術検証
workers/render/                   #11で採用を決めた場合のWindowsワーカー
.github/workflows/               CI、プレビュー、本番フロント反映
specs/002-oracle-web-mvp/         設計資料と契約
```

## 実装の順序と受け渡し

| 時期 | 到達点 | 依存・受け渡し |
| --- | --- | --- |
| 12/10 | 発表者が実機でGoogle認証 → プロフィール・同意 → 分身登録 → 初回予言 → 本人の静止画と本文まで通す | BE側は開発用Supabase、所有者・同意と初回API。3D側は #3 の変換・描画。デザイン側は #5 の必要画面と #6 のポーズ・説明・原案1組。LLM側は #4 の提供元・送信条件の確認。仮データで接続前の確認を並行 |
| 12/11 | 通常公開、停止・再開、PNG保存、プロフィール・分身変更、再ログイン、失敗復帰を通し、主要MVPを完了 | 一意な日次枠と公開境界、2アカウント・模擬時計、発表用端末と許諾素材。GLBは別枠、通常分のPC描画は #11 の採否後 |
| 12/12 | 統合・回線確認、修正、発表練習。23:59 JSTコードフリーズ | #7 の集中負荷、#8 の発表準備。PWA/Web Pushは必須導線の進み具合を見て追加 |

担当は[チーム運用](../../docs/team.md#担当)に従う。既存Issueの担当と素材管理を尊重する。仕様・契約・受け入れレビューはCodex、実装・検証コードはAntigravityへの依頼を基本とする。

## 着手条件とPR統合

| いつ必要か | 確認内容 |
| --- | --- |
| FE・BE並行作業を始める時 | 同じ設計コミットの[API契約](contracts/api.md#並行開発用の契約)を使い、FEとBEのファイル担当を分ける。FEは架空データ、BEはローカル環境で独立して開始可能。#4の比較準備は別途Antigravityへ依頼する |
| 実プロフィールと実機の接続前 | 開発用Supabase・Googleの許可済みコールバック、初回用の許諾済み素材1組、外部LLMの1モデル・利用枠・送信先と項目・同意文・原案に切り替える条件を確定する。LLMと素材の決定待ちでもfixtureで先行可能 |
| 通常公開の実装前 | D-01（JST 08:00以上22:00未満、22:00以降の未公開日次分は破棄、初回は対象外）に従い、Cron停止・遅延時の見送りと、同じ枠の公開再試行を試験に含める |
| 後から判断可能 | 演出、対応機種の確定と正式な会場性能基準、Windows事前描画、PWA、Calendar。初期検証は停止画面・スマホ描画で進める |

実装PRは `integration/mvp` を起点・宛先とする。`main` は提出用で、PR #1 と `integration/mvp` → `main` の最終統合は未完了。運用は[チーム運用](../../docs/team.md#ブランチとpr)を参照する。

実装の依存と優先順位は[tasks.md](tasks.md)を参照する。

## 並行開発の開始

FE、BE、分身・描画、デザインは `integration/mvp` から担当別ブランチに分けて作業する。実装状況と残作業は[実装の引き継ぎ](implementation-handoff.md)、AIへの依頼は[担当別のAI依頼文](agent-prompts.md)を使う。
