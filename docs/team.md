# チーム開発の進め方

## 担当案

以下は暫定案です。実際の担当と進捗はGitHub Issuesに記録します。

| 役割 | 担当案 |
| --- | --- |
| エンジニアA | BE、AI、インフラ、開発統括 |
| エンジニアB | Gaussian-VRM、3D処理、FE統合 |
| デザイナーA | UI設計、画面実装 |
| デザイナーB | ポーズ、コンテンツ、演出、生成品質評価 |

## 共同作業

1. 作業前にGitHub Issuesで担当者・変更範囲・完了条件を確認し、タスクごとにブランチを作る。
2. 同じファイルを複数人が触る場合は担当や作業順を先に調整する。作業途中でも共有が必要ならDraft PRを使う。
3. Pull Requestに目的、確認手順、結果、未検証事項を書く。GitHubや開発環境に不慣れなメンバーにも追えるよう、画面名やコマンド、操作後に見える状態を平易な日本語で示す。
4. ビジュアルはFigma、機能要件は[仕様書](../specs/002-oracle-web-mvp/spec.md)を参照する。操作モックはリポジトリ外で別途共有するレビュー用の補助資料。レビューで決まった挙動や受け入れ条件は仕様書へ反映する。

Spec Kitでパスを解決できない場合は、作業する環境で `SPECIFY_FEATURE_DIRECTORY=specs/002-oracle-web-mvp` を指定するか、Git除外の `.specify/feature.json` に `"feature_directory": "specs/002-oracle-web-mvp"` を設定する。本実装の技術スタックと構成はレビュー後の設計で決める。

## 技術検証

技術検証は `spikes/<検証名>/` に置き、実行環境、再現手順、使った素材と出典、確認結果、未検証事項を記録する。

既存の[Gaussian-VRM静止画検証](../spikes/gaussian-vrm-spike.html)は、外部のjsDelivrとGaussian-VRMの配信先からライブラリを取得し、サンプルGVRMやFBXを参照する。ローカルで選んだGVRMはブラウザのBlob URLで読み込む。共有するのは検証HTMLで、モデル、モーション、個人のスキャンデータは同梱していない。既定のGVRMとFBXを使う前に個別の利用許諾を確認し、発表では許可済みの素材を用意する。[Gaussian-VRMのコード・素材の利用条件](https://github.com/naruya/gaussian-vrm#license)

個人のスキャン素材はGit管理対象外の `local-scans/` などに置く。共有素材は利用・再配布できると確認してから追加する。
