# オツゲの開発ルール

## 情報源

| 知りたいこと | 参照先 |
| --- | --- |
| 開発原則 | [.specify/memory/constitution.md](.specify/memory/constitution.md) |
| プロダクト方針 | [docs/product.md](docs/product.md) |
| 機能仕様の正本 | [specs/002-oracle-web-mvp/spec.md](specs/002-oracle-web-mvp/spec.md) |
| 共同開発方針 | [docs/team.md](docs/team.md) |
| 技術設計 | [specs/002-oracle-web-mvp/plan.md](specs/002-oracle-web-mvp/plan.md) |
| 実装タスクと依存関係 | [specs/002-oracle-web-mvp/tasks.md](specs/002-oracle-web-mvp/tasks.md) |
| 担当と進捗 | GitHub Issues |
| ビジュアルデザイン | [Figmaと受け渡し](docs/design.md) |

## 作業ルール

- 作業に必要な資料だけを選んで読む。担当Issueと関連箇所から始め、全Issue・Projects・Figma全体の巡回は依頼された場合だけ行う。進捗更新は担当者が行う。
- 合意した仕様変更を `spec.md` に反映し、保留中の事項には未決と記す。
- 担当範囲を確認し、他のメンバーの作業を上書きしない。担当外の変更は関係者と調整する。
- 技術検証と本実装を区別する。結果は担当Issueへ。共有する検証コードがあれば `spikes/<検証名>/` に置く。
- 秘密情報、個人データ、本人のスキャン素材をコミットしない。
- 確認した結果と未検証事項を報告する。
