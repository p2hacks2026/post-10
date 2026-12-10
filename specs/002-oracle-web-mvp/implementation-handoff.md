# OTUGE 実装の引き継ぎ

[仕様](spec.md) · [計画](plan.md) · [実装タスク](tasks.md) · [API契約](contracts/api.md) · [画面・描画契約](contracts/client-render.md) · [AI依頼文](agent-prompts.md) · [検証手順](quickstart.md) · [チーム運用](../../docs/team.md)

この資料は変化する状況をまとめる。各節の確認日より後の変化はIssue・PRで確認する。恒久的な仕様は[仕様](spec.md)と契約を正とする。

## 開発の起点とディレクトリ境界

- 起点とPRの宛先は `integration/mvp`。`main` は提出用で、[PR #1](https://github.com/p2hacks2026/post-10/pull/1)（`002-oracle-web-mvp` → `main`、Draft）と `integration/mvp` → `main` の最終統合は未完了。
- FE: `frontend/`（FE CIを作る場合は `.github/workflows/frontend-ci.yml`）。BE: `supabase/`、`.github/workflows/backend-ci.yml`。共有するのは[API契約](contracts/api.md)と[画面・描画契約](contracts/client-render.md)。
- 担当は[チーム運用](../../docs/team.md#担当)を参照する。

## 実装状況

**2026-12-10 確認、`integration/mvp` `c33ebe8`。** 「実装済み」はコードとテストが `integration/mvp` にあること。クラウドでの動作は[開発環境の状況](#開発環境の状況)で別に扱う。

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
| #40 | オツゲ本文をAPIの `body` のまま表示（日付の二重表示を解消） | モック |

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
| 分身の静止画描画（静止ポーズの適用・透過描画・背景合成） | #28・T014 |
| 静止ポーズJSON（`otuge-static-pose-v1`）のDB格納と `GET /fortunes/latest` への追加 | [3D描画の方針](#3d描画の方針) |
| チェキと本文のPNG保存 | #29・T024 |
| 通常の日次生成・公開とCronによる復旧（番号は着手時の次の空き番号。次の `0005` は静止ポーズAPIを優先する予定、D-01に従う）。日次枠も確保・公開時に現在の配信世代を持たせる（D-02の表示判定に使う）。Cronは `otuge-dispatch` を `userId` なしで呼び、停止明けの初回枠の再開（`0004` の `resume_due_initial_fortune_slots`）も同じ呼び出しで行う | T017・T018 |
| FE CI（`shun-god`） | T003 |
| 実機での通し確認 | #30・T016 |
| 追加目標: PWA・通知、Calendar、PC事前描画 | #9・#10・#11 |

### 実装と仕様の食い違い（要対応）

- FEの初回登録は性別・生年月日を必須にしている（仕様では任意、D-13で未決）。
- オツゲ画面にクレジットのみのフッターがある（PR #32、Figma準拠）。仕様 FR-006 は「フッターなし」。[デザイン受け渡し](../../docs/design.md#オツゲ画面の判断事項1210時点)で未決として扱う。
- 本文の日付の二重表示は PR #40 で解消済み。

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
| FEの配信元 | `integration/mvp` を使う運用方針。Cloudflareの管理は `issy-088` |

Supabaseへの反映は `issy-088` が手動で行う。Gitにマージされても上表は自動では変わらない。

## 3D描画の方針

**2026-12-10 決定。** 恒久的な内容は[画面・描画契約](contracts/client-render.md#3d描画の方針)にも記載している。

### 採用

- `shun-god` のGVRM変換実装（PR #35、CC0素体）を使う。本人のPLYは端末内で変換し、送信しない。
- ポーズは `otuge-static-pose-v1` 形式の静止ポーズJSONで扱う。FBXは開発時にポーズを抽出する素材として使い、スマホへ生のFBXを配信しない。
- 静止ポーズJSONはSupabase DBに格納し、`GET /fortunes/latest` の応答に含める。カメラ設定と背景IDも渡す。
- 背景はポーズごとに事前指定する。アバターを透過で描画し、FEで背景と合成する。
- 写真面の比率は 21:29。672×928px は暫定の描画解像度。合成済み画像をチェキ表示とPNG保存に使う。
- ポーズはデザイナーの希望で最低8種類。既存FBXのフレームを制作時に選ぶ。

### 検証の結果

- Walking 1種類について、PR #35 のCC0素体で作ったGVRMで、静止ポーズの再現と透過描画に成功した（開発者のローカル検証）。

### 未完了

- APIの具体的なJSON構造の確定と実装（BE・FE）
- 全9ポーズ候補の検証と最終選定
- 異なる人物のGVRM・スマホ実機での確認
- 派生ポーズデータ（FBXから抽出したJSON）の利用条件の確認

### 現在のAPIと採用予定の区別

| | 現在の実装（`integration/mvp`） | 採用予定（未実装） |
| --- | --- | --- |
| DB | `pose_versions` にFBXの参照・フレーム時刻・`camera_id` | 静止ポーズJSON・カメラ設定・背景IDを格納（新しい番号のマイグレーションで追加） |
| `GET /fortunes/latest` の `render.pose` | `{ poseId, assetUrl, frameSeconds, cameraId }` | 静止ポーズJSON・カメラ設定・背景IDを含む形。具体的な構造は未確定 |
| FE | FBXを読み込む描画は未実装 | 静止ポーズを適用して透過描画し、背景と合成（#28） |

JSON構造を決めたら、先に[API契約](contracts/api.md)を更新してからBE・FEを実装する。

## その他の決定と未決

- 予言対象日時は方式Eを採用（生成開始のJST日付の翌日、ポーズの時間帯から5分刻み）。`body` にはBEが日時を付与済みで、FEは日時を付け足さない（PR #40 で対応済み）。日付をまたぐ初回再試行は PR #37 の仕様に従う（[API契約](contracts/api.md)）。
- D-01（決定）: 通常公開は JST 08:00以上22:00未満。22:00以降の未公開の日次分は破棄する。初回生成はこの時間制限の対象外。
- D-02（決定）: 配信停止中・翌日再開待ちの間は最新のオツゲを表示しない。停止前に公開されたオツゲは、再開後も再表示しない（再開日以降は新しい結果が公開されるまで公開待ち）。公開済みデータは内部に保持する。BEは配信世代で判定する（停止のたびに `user_delivery_states.generation` が進み、公開枠の `fortune_slots.generation` が一致する結果だけを最新として返す）。
- 配信停止・再開（`PUT /delivery`、`0004_delivery_control.sql`）は実装済み（`feat/15-delivery-control`、マージ前はDraft PR）。日次生成とCronによる復旧は未実装。
- D-03〜D-13 のうち未決のものは[仕様](spec.md#未決事項と推奨案)を参照する。
- PWA通知、Calendar、PC事前描画は追加目標。必須経路の依存にしない。
