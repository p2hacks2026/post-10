# OTUGE チーム開発

初めに自分のIssueで、担当・依存先・完了条件を確認する。進捗は担当者がIssueとPRで更新する。AIによる定期巡回は不要。実装状況と残作業は[実装の引き継ぎ](../specs/002-oracle-web-mvp/implementation-handoff.md)を参照する。

## 担当

| 担当 | 範囲 |
| --- | --- |
| `issy-088` | BE（`supabase/`）、LLM、インフラ、Cloudflareを含むデプロイ管理、ポーズデータの準備、全体の統括 |
| `shun-god` | FE統括、FE実装レビュー、FE CI、分身の変換・描画、FEの統合 |
| `oliveoiler`（デザイナー） | 入口（Hero・ログイン・新規登録）、プロフィール、登録情報変更、共通UI。ビジュアル・コンテンツ・発表資料・動画・README |
| `DAVM26`（デザイナー） | オツゲ画面、チェキ演出、関連UI。ビジュアル・コンテンツ・発表資料・動画・README |

チームは上記の4人。

各Issueの担当者はIssueの記載を正とする。担当外の変更が必要なときは担当者と調整する。

## 日程（2026年・日本時間）

| 日 | 到達点 |
|---|---|
| 12/10 木 | 実機で初回登録からオツゲ表示まで通す。分身変換、初回LLM生成、スマホ描画を重点確認。必須が遅れたら追加目標を保留 |
| 12/11 金 | 主要実装完了。登録から初回表示・画像保存まで通し、残件を絞る |
| 12/12 土・集合 | 統合確認、修正、実機再確認、発表練習、提出物の確認。**23:59 JST コードフリーズ** |

遅れは当日中にIssueに残す。

## ブランチとPR

| ブランチ | 用途 |
| --- | --- |
| `integration/mvp` | 実装の起点とPRの宛先。PR経由でのみ更新し、BE CIの `backend-ci-result` 成功が必須 |
| `main` | 提出用。最終統合（`integration/mvp` → `main`）は未完了 |
| `002-oracle-web-mvp` | 仕様レビュー用。[PR #1](https://github.com/p2hacks2026/post-10/pull/1)（→ `main`、Draft）は未統合。仕様・設計の最新版は `integration/mvp` にもある |

作業単位で `feat/番号-内容`、`fix/番号-内容`、`docs/番号-内容` を使う。共有ブランチへの直接push・強制pushはしない。

リポジトリ直下で実行する（42と作業名を置き換える）。

```bash
git status -sb
git fetch origin
git switch -c feat/42-example origin/integration/mvp
```

変更が残っている場合や同名ブランチがある場合は、既存作業を確認してから進む。並行作業が多い場合は `git worktree add` で別フォルダを使う。

```bash
git diff
git add -- <担当ファイル>
git diff --cached
git commit -m "変更内容"
git push -u origin HEAD
```

GitHubでPRを作り、baseが `integration/mvp` であることを確認する。本文に `Refs #42`、確認手順と結果、未確認事項を書く。テンプレートが表示されない場合は[Issue用](../.github/ISSUE_TEMPLATE/task.md)・[PR用](../.github/pull_request_template.md)をコピーする。

### CIとレビュー

- BE CIは `integration/mvp`・`main` 宛てのPRでGitHub Actionsが自動実行する。FEだけの変更では重いジョブを省略し、`backend-ci-result` だけが完了する。詳しくは[BE CI](backend-ci.md)。
- FE CI（`.github/workflows/frontend-ci.yml`）は未作成で、構築とレビューは `shun-god` が担当する。それまではPRに `npm run typecheck`・`npm run build` の結果を書く。
- FEのPRは `shun-god`、BEのPRは `issy-088` が確認する。

### マージとクラウド反映

Gitへのマージとクラウドへの反映は別の作業。マージ後もクラウドは自動では変わらない。

- FE: Cloudflare Workersで配信し、配信元は `integration/mvp` とする運用。Cloudflareの管理は `issy-088`。
- BE: Supabaseへのマイグレーション適用・Edge Functionsのデプロイ・Secrets設定は `issy-088` が手動で行う。共有環境に適用済みのマイグレーションは変更せず、新しい番号で追加する。

## Issueの書き方

- 優先度はタイトル先頭の [P1] 必須、[P2] 目標、[P3] 余力。技術検証は [検証] を追加する。
- 分類は design / development / presentation。見積もりは人時で本文へ。半日〜1日で独立して確認できる単位に分ける。
- デザインは[受け渡し条件](design.md)に従う。Figmaのみならブランチ不要。
- 技術検証は、時間内に判断材料と次の手を記録すれば実現困難という結論でも完了。未確認の項目を明示する。
- 共同制作は同じIssueに複数人を登録し、受け渡し窓口を本文に書く。

## Claude Code / Codex / Antigravityへの依頼例

> AGENTS.mdと以下の担当Issueを読み、関係する仕様・契約・ファイルだけを確認してください。`origin/integration/mvp` を起点に別ブランチ（必要なら別worktree）で作業し、担当外の変更と他のworktreeを保持してください。完了条件ごとに、実装済み・検証済み・未確認を分けて日本語で報告し、PR本文を提案してください。マージ、クラウドへの反映、外部投稿はこの依頼に含みません。
> ここにIssue本文を貼る。

担当別の追加指示は[AI依頼文](../specs/002-oracle-web-mvp/agent-prompts.md)を参照する。Spec Kitでパスを解決できない場合は `SPECIFY_FEATURE_DIRECTORY=specs/002-oracle-web-mvp` を指定する。

## 技術検証と素材

結果はIssueに残す。共有コードがあれば `spikes/<検証名>/` に置き、実行環境、再現手順、使った素材と出典、確認結果、未検証事項を記録する。

既存の[Gaussian-VRM静止画検証](../spikes/gaussian-vrm-spike.html)は外部の配信先からライブラリとサンプル素材を取得する。サンプルのGVRM・FBXは個別の利用許諾を確認してから使う。[Gaussian-VRMの利用条件](https://github.com/naruya/gaussian-vrm#license)

個人のスキャン素材はGit管理対象外の `local-scans/` などに置く。共有素材は利用・再配布できると確認してから追加し、出典とクレジットを記録する。
