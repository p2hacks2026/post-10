# OTUGE 実装の引き継ぎ

[仕様](spec.md) · [計画](plan.md) · [実装タスク](tasks.md) · [API契約](contracts/api.md) · [画面・描画契約](contracts/client-render.md) · [AI依頼文](agent-prompts.md) · [検証手順](quickstart.md) · [チーム運用](../../docs/team.md)

この資料は変化する状況をまとめる。各節の確認日より後の変化はIssue・PRで確認する。恒久的な仕様は[仕様](spec.md)と契約を正とする。

## 開発の起点とディレクトリ境界

- 起点とPRの宛先は `integration/mvp`。`main` は提出用で、[PR #1](https://github.com/p2hacks2026/post-10/pull/1)（`002-oracle-web-mvp` → `main`、Draft）と `integration/mvp` → `main` の最終統合は未完了。
- FE: `frontend/`（FE CIを作る場合は `.github/workflows/frontend-ci.yml`）。BE: `supabase/`、`.github/workflows/backend-ci.yml`。共有するのは[API契約](contracts/api.md)と[画面・描画契約](contracts/client-render.md)。
- 担当は[チーム運用](../../docs/team.md#担当)を参照する。

## 実装状況

**2026-12-10 確認、`integration/mvp` `821a918`。** 「実装済み」はコードとテストが `integration/mvp` にあること。クラウドでの動作は[開発環境の状況](#開発環境の状況)で別に扱う。

### マージ済み

| PR | 内容 | 検証の範囲 |
| --- | --- | --- |
| #16 | BE基盤: ローカルSupabase設定、`0001_otuge_core.sql`（DB・RLS・非公開Storage）、`otuge-api` 認証境界と `GET /me` | ローカルのpgTAP |
| #17 | BE初回導線: `PUT /profile`、`GET/PUT /llm-consent`、GVRMアップロード予約・確定、初回枠の確保・生成・公開（`0002`）、`POST /initial/retry`、`GET /fortunes/latest`、LLMアダプター（模擬／OpenAI切替、原案フォールバック、`[OTUGE_ALERT]`） | ローカルのpgTAP・Deno単体・スモーク（模擬LLM・架空データ） |
| #18 | FE基盤: React/Vite、ルーティング、API型とfixture、mock/live切替、Cloudflare Workers設定 | モックでの画面確認・ビルド |
| #31 | Hero・ログイン・新規登録・初回登録・分身登録画面（Figma準拠）、メニュー | モック・幅402px |
| #32 | 共通ヘッダー・メニュー・フッターの仕上げ。ログアウトの受け口（実処理は未接続） | モック・幅402px |
| #33 | プロフィール入力部品の共通化、同意文の版更新への対応 | モック・幅402px |
| #34 | 登録情報変更画面（プロフィール編集、配信停止・再開の選択、分身ファイル選択の受け口） | モック・幅402px |
| #36 | オツゲ画面: 静止チェキ・本文・生成中・失敗・公開待ち・描画失敗、GLBによる新着演出 | モック・幅402px |
| #37 | 予言対象日時（方式E、`0003_fortune_target_time.sql`）とチェキ観察文プロンプト | ローカルのpgTAP・Deno単体・スモーク |
| #38 | BE CI（GitHub Actions、必須チェック `backend-ci-result`） | GitHub Actionsで成功 |

### 開いているPR（2026-12-10 確認）

| PR | 担当 | 内容 |
| --- | --- | --- |
| #35 | `shun-god` | PLYの端末内変換を分身登録・差し替えにつなぐ（#27）。CC0素体を同梱 |
| #39 | `DAVM26` | 保存ボタンと配信停止・再開の操作（#24）。PNG生成本体は #29 |
| #13 | `issy-088` | #4 のLLM比較の検証コード（Draft、宛先 `002-oracle-web-mvp`） |
| #1 | `issy-088` | 仕様レビュー（Draft、宛先 `main`） |

### 未実装

| 項目 | 関連 |
| --- | --- |
| FEの実API接続の完成（Google認証の分岐・ログアウト） | #26・T007・T023 |
| 分身の静止画描画（透過描画と背景合成） | #28・T014 |
| チェキと本文のPNG保存 | #29・T024 |
| BEの配信停止・再開（`PUT /delivery`、`0005`）。FE（#34・#39）は呼び出し側のみ | T020・T022 |
| 通常の日次生成・公開とCronによる復旧（`0004`） | T017・T018 |
| FE CI | T003 |
| 実機での通し確認 | #30・T016 |
| 追加目標: PWA・通知、Calendar、PC事前描画 | #9・#10・#11 |

### 実装と仕様の食い違い（要対応）

- FEの `FortunePage.tsx` は `targetDate` の日付を本文の前に付けている。`body` はBEで `M月D日 HH:MM、` を合成済みのため、live接続では日付が二重になる。FE型には `targetAt` もまだない。修正はFE担当（#23・#26）。
- FEの初回登録は性別・生年月日を必須にしている（仕様では任意、D-13で未決）。
- オツゲ画面にクレジットのみのフッターがある（PR #32、Figma準拠）。仕様 FR-006 は「フッターなし」。[デザイン受け渡し](../../docs/design.md#オツゲ画面の判断事項1210時点)で未決として扱う。

## 開発環境の状況

**2026-12-10 時点、プロダクトオーナー提供の情報。** 恒久的な仕様ではない。

| 対象 | 状況 |
| --- | --- |
| 反映したコード | PR #37 のマージコミット `b31430a` |
| 開発用Supabase DB | マイグレーション `0001`〜`0003` を適用済み。**適用済みのファイルは変更しない** |
| Edge Functions | `otuge-api`・`otuge-dispatch` を反映済み |
| LLM | `OTUGE_LLM_MODE=mock`。実OpenAI接続は未実施 |
| 初回生成 | クラウドでの初回生成は未検証 |
| 公開URL（Cloudflare Workers） | Googleログインとプロフィール登録まで確認済み。分身登録以降は未確認 |

Supabaseへの反映は `issy-088` が手動で行う。Gitにマージされても上表は自動では変わらない。

## 3D描画の方針（2026-12-10）

### 確定

- `shun-god` のGVRM変換実装（CC0素体を使用）を採用する。本人のPLYは端末内で変換し、PLYは送信しない。
- アバターを透過画像として描画し、ポーズごとに事前に指定した背景とブラウザ内で合成する。
- チェキの写真面の比率は 21:29。描画解像度 672×928px は暫定。
- 合成済みの画像をチェキの表示とPNG保存の両方に使う。
- ポーズはデザイナーの希望で最低8種類。既存FBXの中から、使うフレームを制作時に選ぶ。

### 検証中（採用済みとして扱わない）

- FBXから事前に抽出した静止ポーズデータを使うか
- 骨格情報の形式
- カメラ設定の受け渡し方
- ポーズデータの保存場所
- 派生データ（抽出したポーズデータ）の利用条件
- FE・BEの最終的な描画契約

### 旧方式との関係

現在のBE（`pose_versions` と `GET /fortunes/latest` の `render.pose`）は、FBXの参照（`assetUrl`）・フレーム時刻（`frameSeconds`）・`cameraId` を返す「FBX直接配信」の形で実装済み。上記の検証結果で静止ポーズデータを採用する場合は、契約を更新してから新しい番号のマイグレーションで追加する。決まるまでは現行の契約を使う。

## その他の決定と未決

- 予言対象日時は方式Eを採用（生成開始のJST日付の翌日、ポーズの時間帯から5分刻み）。`body` にはBEが日時を付与済みで、FEは日時を付け足さない。日付をまたぐ初回再試行は PR #37 の仕様に従う（[API契約](contracts/api.md)）。
- 日次生成、配信停止・再開、Cronによる復旧は未実装。
- D-01（通常公開の締切）、D-02（停止中の最新分の閲覧）は別途決定する。D-11〜D-13 も未決。
- PWA通知、Calendar、PC事前描画は追加目標。必須経路の依存にしない。
