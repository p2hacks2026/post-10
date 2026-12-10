# オツゲの開発ルール

AIエージェントが最初に読む案内。細かな進捗はここに書かず、下表の資料を参照する。

## 情報源

| 知りたいこと | 参照先 |
| --- | --- |
| 開発原則 | [.specify/memory/constitution.md](.specify/memory/constitution.md) |
| プロダクト方針 | [docs/product.md](docs/product.md) |
| 機能仕様の正本・未決事項 | [specs/002-oracle-web-mvp/spec.md](specs/002-oracle-web-mvp/spec.md) |
| 担当・ブランチ・PRの手順 | [docs/team.md](docs/team.md) |
| 実装状況・開発環境の状況・残作業 | [implementation-handoff.md](specs/002-oracle-web-mvp/implementation-handoff.md) |
| 技術設計・タスク | [plan.md](specs/002-oracle-web-mvp/plan.md)・[tasks.md](specs/002-oracle-web-mvp/tasks.md) |
| FE・BEの契約 | [API](specs/002-oracle-web-mvp/contracts/api.md)・[画面と描画](specs/002-oracle-web-mvp/contracts/client-render.md) |
| BE CI | [docs/backend-ci.md](docs/backend-ci.md) |
| FEの起動・モック | [frontend/README.md](frontend/README.md) |
| ビジュアルデザイン | [docs/design.md](docs/design.md) |
| 担当と進捗 | GitHub Issues・PR |

## ブランチとPR

- 実装の起点とPRの宛先は `integration/mvp`。`main` は提出用で、直接作業もPRの宛先にもしない。
- `integration/mvp` へのマージには PR と BE CI の必須チェック `backend-ci-result` の成功が要る。BE CIはGitHub Actionsで自動実行される。
- マージ・Draft解除・他人のPRやIssueの操作は依頼された場合だけ行う。

## 作業ルール

- 担当Issue・関連する仕様・必要な契約だけを読む。全リポジトリ・全Issue・Figma全体の巡回は依頼された場合だけ行う。
- 並行作業中の他担当の変更を保護する。担当外のファイルは変更せず、必要なら担当者に共有する。未コミットの変更や他のworktreeに触れない。
- 合意した仕様変更は `spec.md` に反映し、保留中の事項は未決と記す。プロダクト要件を独断で変えない。
- 技術検証と本実装を区別する。結果は担当Issueへ。共有する検証コードは `spikes/<検証名>/` に置く。
- 秘密情報・個人データ・本人の素材（PLY・GVRM・写真）・利用許諾を確認していない素材をコミットしない。

## クラウド反映

- Gitへのマージとクラウドへの反映は別の作業。マージしただけでは開発用環境は変わらない。
- FEはCloudflare Workersで配信し、配信元は `integration/mvp` とする運用（管理は `issy-088`）。Supabase（マイグレーション・Edge Functions・Secrets）への反映は手動。
- 共有環境に適用済みのマイグレーションは変更しない。修正は新しい番号のマイグレーションで行う。適用状況は[引き継ぎ資料](specs/002-oracle-web-mvp/implementation-handoff.md#開発環境の状況)で確認する。

## 報告

- 作業結果は平易な日本語で説明する。
- 「実装済み（コードがある）」「検証済み（テスト・実機で確認した範囲）」「デプロイ済み（クラウドに反映した）」を区別し、未確認事項を明記する。
