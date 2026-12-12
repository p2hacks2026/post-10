# ポーズの描画データ契約（静止ポーズJSON）

`GET /fortunes/latest` の `render.pose` と、DBの `pose_versions.display_settings` の形を定める。実装は `supabase/migrations/0005_static_pose_render.sql`。[API契約](api.md)・[画面と描画](client-render.md#3d描画の方針)から参照する。

## 用語：ポーズ（素材）とシチュエーション

2026-12-10 決定。1つの静止ポーズに、複数の予言原案・時間帯・カメラを用意する（背景は2026-12-12 からFEの抽象背景。オツゲIDで決まる。[背景](#背景)）。

| 用語 | 識別子 | 中身 | DBでの置き場所 |
| --- | --- | --- | --- |
| ポーズ（素材） | `poseId`（例: `pose_dev_apose`） | 骨格データ（静止ポーズJSON） | `pose_versions.display_settings.poseId` と `display_settings.staticPose` |
| シチュエーション | `scenarioId`（例: `scn_dev_apose_evening`） | 説明・原案・時間帯・カメラ（背景IDは互換のため保持） | `pose_versions` の1行。**列名は `pose_id` のままだが、中身は scenarioId** |

- MVPでは既存の `pose_versions` を使い、**1行＝1シチュエーション**として登録する。新しいテーブル・カラムはない。
- 同じ骨格データを複数のシチュエーションで使うときは、各行の `display_settings` に同じ `poseId` と同じ `staticPose` を入れる。
- 抽選では異なる素材の `poseId` から均等に1つ、続いてその素材に属する有効なシチュエーションから均等に1つ選ぶ。日次のオツゲでは、前日（日本時間）に公開されたその利用者のオツゲの素材を先に候補から外す（候補が残らなければ外さない。`0011`）。オツゲ枠への固定と版の管理はシチュエーション（行）単位で行う。

## 方針

- 描画データ（素材の `poseId`・静止ポーズ・カメラ・背景ID）は、シチュエーションの版ごとに `pose_versions.display_settings`（jsonb）に入れる。
- **ポーズ・シチュエーションのIDと数はコード・DBスキーマに書かない。** 追加は `pose_versions` に行を追加するだけで、APIとDBスキーマの変更は要らない。
- 同じFBX（同じ抽出元）から複数の静止ポーズを登録できる。抽出元の記録（`asset_url`・`frame_seconds`）に一意制約はない。
- シチュエーションごとに、カメラ・説明（`description`）・原案（`draft_body`）・時間帯（`window_start`・`window_end`）を別々に設定できる。背景IDも行ごとに持つが、FEは背景の選択に使わない（[背景](#背景)）。
- 登録済みの版は変更できない（DBのトリガーで拒否）。直すときは同じ scenarioId（`pose_id` 列）で `revision` を1つ上げた行を追加し、古い版を `is_active = false` にする。1つの scenarioId で `is_active = true` の版は1つまで（`0008` の部分一意インデックス `pose_versions_one_active_revision`。古い版を先に外してから新しい版を有効にする）。**骨格データを直す場合は、素材の `poseId` も新しいものにする**（例: `pose_walk_0733` → `pose_walk_0733_fix1`）。同じ `poseId` は常に同じ骨格データを指すようにする（FEのキャッシュキーになるため）。
- シチュエーションは生成開始時（実行権の確保時）に `is_active = true` の行から選ばれ、オツゲ枠に固定される。初回・日次で共通の抽選関数を使う。旧ポーズは行の `pose_id` を素材IDとして扱う。対象が0件の新規生成は `no_active_pose` で失敗扱いになり、確定済みの版がある再試行ではその版を使う。公開済みのオツゲは、新しい版を追加しても**元の版の描画データ**で表示される。
- 利用条件を確認していない素材は `is_active = true` にしない（配信対象にしない）。リポジトリにも入れない。

## `display_settings` の形

空の `{}` は「描画データのない旧ポーズ」（例: 仮ポーズ `pose_001`）。それ以外は次の形だけを受け付ける（CHECK制約 `pose_versions_render_settings_check`）。

```json
{
  "renderFormat": "otuge-pose-render-v1",
  "poseId": "pose_dev_apose",
  "backgroundId": "bg_dev_gradient",
  "camera": {
    "width": 672, "height": 928, "fov": 34, "near": 0.01, "far": 100,
    "position": [1.38, 0.88, 3.45], "lookAt": [0.0, 0.8, 0.0],
    "scaleWithAvatar": true, "referenceModelScale": 0.894
  },
  "staticPose": {
    "format": "otuge-static-pose-v1",
    "coordinateSystem": "vrm1-normalized-humanoid",
    "hipsPosition": { "yRatio": 1.0, "inPlace": true },
    "bones": { "hips": [0, 0, 0, 1], "leftUpperArm": [0, 0, -0.5, 0.866025] }
  }
}
```

| パス | 必須 | 検証内容 |
| --- | --- | --- |
| 全体 | | object。16KiB以下。トップレベルは上の5キーだけ（不明なキーは拒否） |
| `renderFormat` | 必須 | 文字列 `otuge-pose-render-v1` |
| `poseId` | 必須 | 素材（骨格データ）のID。`^[a-z0-9_]{1,64}$` |
| `backgroundId` | 必須 | `^[a-z0-9_]{1,64}$`。DB・APIの互換のため残す。FEは背景の選択に使わない（[背景](#背景)）。新しい登録は `bg_cheki_abstract` を推奨 |
| `camera` | 必須 | object。キーは下記だけ |
| `camera.width`・`height` | 必須 | 整数 64〜2048 |
| `camera.fov` | 必須 | 数値 1〜120（垂直画角、度） |
| `camera.near`・`far` | 必須 | `0 < near < far <= 10000` |
| `camera.position`・`lookAt` | 必須 | 数値3要素、各 \|x\| ≤ 100。同じ値は不可 |
| `camera.scaleWithAvatar` | 必須 | boolean |
| `camera.referenceModelScale` | `scaleWithAvatar: true` のとき必須 | 数値 0〜100（0は不可） |
| `staticPose` | 必須 | object。キーは `format`・`coordinateSystem`・`hipsPosition`・`bones` だけ（抽出メタ情報 `sourceClipName` などは拒否） |
| `staticPose.format` | 必須 | `otuge-static-pose-v1` |
| `staticPose.coordinateSystem` | 必須 | `vrm1-normalized-humanoid` |
| `staticPose.hipsPosition` | 必須（null可） | null（腰の位置を変えない）か `{ yRatio, inPlace?, xzRatio? }`。`yRatio` は 0〜3（0は不可）、`inPlace` は boolean、`xzRatio` は数値2要素（\|x\| ≤ 10） |
| `staticPose.bones` | 必須 | 1〜55件。キーはVRM 1.0のヒューマノイドボーン名だけ。値は四元数 `[qx, qy, qz, qw]`（各要素 \|x\| ≤ 1、長さ 1±0.001） |

JSONの `null`、型の違い（数値の代わりの文字列など）、必須キーの欠落は、どの階層でも拒否する。数値は小数6桁に丸めて登録する。

## APIの `render.pose`

```json
{
  "scenarioId": "scn_dev_apose_station",
  "poseId": "pose_dev_apose",
  "cameraId": "cheki_fullbody_angle",
  "backgroundId": "bg_dev_gradient",
  "camera": { "...": "display_settings.camera と同じ" },
  "staticPose": { "...": "display_settings.staticPose と同じ" }
}
```

- `scenarioId` は `pose_versions.pose_id`、`poseId` は `display_settings.poseId`（素材のID）。旧ポーズは `poseId` が無いため、`scenarioId` と同じ値（行の `pose_id`）を返す（旧APIの `poseId` と同じ値）。
- 返すのは上の6キーだけ。`display_settings` をまるごと返さない（`renderFormat` も返さない）。
- 返さないもの: `assetUrl`・`frameSeconds`（旧APIにはあった）、`description`・`draftBody`・`licenseNote`・`creditText`・`revision`・時間帯・`is_active`・ポーズ版の行ID。
- 旧ポーズの結果は `backgroundId`・`camera`・`staticPose` が `null`。本文などは通常どおり返す。3つは「すべて値あり」か「すべて null」のどちらか。
- FE用の完全な応答例（架空の値）: [新方式](fixtures/fortune-latest-static-pose.json)・[旧ポーズ](fixtures/fortune-latest-legacy-pose.json)。新方式の例は開発用seed `pose_dev_apose` と同じ値（HTTP結合テストで一致を確認）。

## 静止ポーズの適用（座標系とVRMのバージョン）

2026-12-12 追記。以前の版では VRM 0.0 の分身への座標変換を定めておらず、FE（`renderStill.ts`）は四元数をそのまま適用していた（契約どおりの実装）。本番の分身は CC0素体（`sakurada-fumiriya.vrm`、**VRM 0.0**）から作るため、すべての利用者でポーズが崩れていた（例: A字の開発用ポーズが両腕を上げたY字になる）。この節を正式な適用規則とする。**静止ポーズJSON・DB・APIの応答形式・登録済みデータは変えない。** FEの適用処理だけで変換する。

### 規則

| 項目 | 規則 |
| --- | --- |
| 静止ポーズJSONの座標系 | `vrm1-normalized-humanoid` のまま（VRM 1.0 の正規化ボーン基準。モデルは +Z を向き、モデルの左手側が +X、上が +Y）。DBに入る値・APIで返す値はこの座標系だけ |
| VRM のバージョンの判定 | three-vrm の `vrm.meta?.metaVersion`。`'0'` が VRM 0.x、`'1'` が VRM 1.0 |
| VRM 0.x（`metaVersion === '0'`） | 各ボーンの四元数 `[qx, qy, qz, qw]` を **`[-qx, qy, -qz, qw]`** にしてから正規化ボーン（`humanoid.getNormalizedBoneNode(name)`）に入れる（Y軸まわり180°の座標変換） |
| VRM 1.0（`metaVersion === '1'`） | そのまま入れる |
| バージョン不明（`vrm.meta` が無い・`metaVersion` が上記以外） | **変換しない（VRM 1.0 と同じ）**。下の「rotateVRM0 との関係」のとおり、`rotateVRM0` もこの場合はシーンを回さないため、同じ条件にそろえる。現在の変換経路（CC0素体）では起きない想定なので、開発時はコンソールに警告を出してよい（利用者向けのエラーにはしない） |
| 腰の高さ | `hips.position.y = hipPos0.y * yRatio`（バージョンによらず同じ） |
| 腰の水平位置（`inPlace: true`） | `hips.position.x = hipPos0.x`、`hips.position.z = hipPos0.z`（`hipPos0` はモデル自身の座標なので変換不要） |
| 腰の水平位置（`inPlace: false` で `xzRatio` あり） | `x = hipPos0.x + s * xzRatio[0] * hipPos0.y`、`z = hipPos0.z + s * xzRatio[1] * hipPos0.y`。`s` は VRM 0.x で −1、それ以外で +1 |
| 腰の水平位置（`hipsPosition: null`、または `inPlace` が false で `xzRatio` なし） | x・z は変えない |
| 変換するタイミング | 分身を読み込んだ後（`GVRM.load` が `rotateVRM0` まで終えた後）、正規化ボーンに値を入れるときに1回だけ。続けて `humanoid.update()` で実ボーンへ反映し、分身（スプラット）の変換を更新してから描画する |

### `rotateVRM0` との関係（二重補正を防ぐ）

- `VRMUtils.rotateVRM0(vrm)`（`frontend/src/avatar/vendor/gaussian-vrm/gvrm-format/vrm.js` 126行目）は、`metaVersion === '0'` のときに **モデルのシーン全体をY軸まわりに180°回すだけ** で、ボーンのローカル回転は変えない。VRM 0.x のモデルは −Z を向いているので、これで見た目の向き（+Z）が VRM 1.0 とそろう。
- 正規化ボーンに入れるローカル回転は、回したシーンの内側（VRM 0.x の軸）で解釈される。そのため、シーンを回しても **ボーンの回転の変換（上の符号反転）は別に必要**。両方そろって初めて VRM 1.0 基準のポーズが正しく見える。二重の補正ではない。
- 同じ符号反転は、ベンダーのアニメーション読み込み（同ファイル 370行目の回転、376行目の腰位置）と three-vrm 公式サンプルの Mixamo 読み込みでも行っている。

二重補正の注意:

1. **保存データを書き換えない。** 符号反転は描画直前のメモリ上だけで行う。DB・API・fixture・FEのキャッシュに入れる静止ポーズは常に `vrm1-normalized-humanoid` のまま。
2. **キャッシュ。** `poseId` をキーに「適用済みの値」をキャッシュする場合は、変換後の値が VRM のバージョンに依存するので、キーにバージョンを含めるか、変換前の値をキャッシュして適用のたびに変換する。
3. **シーンやカメラをさらに回さない。** 向きの補正は `rotateVRM0` が済ませている。カメラの `position`・`lookAt` は API の値（と `scaleWithAvatar` の倍率）をそのまま使う。
4. **アニメーション経路と混ぜない。** ベンダーの `loadMixamoAnimation` などすでに符号反転するアニメーション経路の値に、この反転を重ねない。静止ポーズJSONは必ずこの節の規則だけで適用する。
5. **制作側の値は VRM 1.0 基準で作る。** pose-authoring はFBXから直接 VRM 1.0 の正規化ボーン基準で抽出している。VRM 0.x の分身から姿勢を読み取って静止ポーズJSONを作る場合は、保存前に逆の変換（同じく x・z の符号反転）をしてから保存する。

### 確認用の具体例（開発用 `pose_dev_apose`）

| ボーン | 静止ポーズJSON（VRM 1.0 基準＝VRM 1.0 の分身にそのまま入れる値） | VRM 0.x の分身に入れる値 |
| --- | --- | --- |
| `leftUpperArm` | `[0, 0, -0.5, 0.866025]`（Z軸まわり −60°） | `[0, 0, 0.5, 0.866025]` |
| `rightUpperArm` | `[0, 0, 0.5, 0.866025]`（Z軸まわり +60°） | `[0, 0, -0.5, 0.866025]` |
| `leftLowerArm` | `[0, 0, -0.087156, 0.996195]`（−10°） | `[0, 0, 0.087156, 0.996195]` |
| `rightLowerArm` | `[0, 0, 0.087156, 0.996195]`（+10°） | `[0, 0, -0.087156, 0.996195]` |
| `hips` ほか | `[0, 0, 0, 1]` | `[0, 0, 0, 1]`（単位四元数は変わらない） |

期待される姿勢（どちらのバージョンでも同じ見た目）:

- 両腕を体の横で下ろした **A字**。上腕は水平から約60°下、前腕はさらに約10°下を向く。正面を向いて直立し、腰の高さは `hipPos0.y`（`yRatio: 1.0`）。
- 分身の正面（+Z）から見て、モデルの左手は画面の右側（+X）、右手は画面の左側（−X）。
- **両手首は両肩より下**（標準的な体格で肩より約0.5m下、太ももの横あたり）。頭より上には来ない。
- 変換しない場合（VRM 0.x にJSONの値をそのまま入れた現在の不具合）は、上腕が水平から約60°**上**を向き、両手首が頭頂より上に来る **Y字** になる（2026-12-12、標準体格の順運動学で手先の高さ 約1.9m・頭頂 約1.7m。分身2人の描画でも同じ傾向で、正しい姿勢との一致度は 0.55〜0.62）。

FEでの確認方法と回帰テスト案は [FE引き継ぎ](../../../spikes/pose-authoring/handoff/FE-renderStill-VRM0.md)。

## FEでの扱い（#28）

分身の透過描画には指定の幅・高さ・垂直画角をそのまま使い、ポーズに応じた自動ズームは行わない。写真面の比率への調整は[背景との合成時](client-render.md#3d描画の方針)に行う。

| 状況 | 表示 |
| --- | --- |
| `staticPose` が null（旧ポーズ）、または `format`・`coordinateSystem` が想定外 | 写真面は既定背景のプレースホルダー。本文は通常どおり。画像の再試行と保存は出さない |
| `backgroundId` | 値によらず、FE組み込みの抽象背景からオツゲIDで選ぶ（[背景](#背景)）。未知の値でも失敗扱いにしない（FEは空でないことだけを確かめる） |
| 描画失敗（GVRM取得・WebGL・タイムアウトなど） | 既存の画像失敗表示と再試行。APIは再取得しない |
| `bones` に知らないボーン名 | 無視する。各四元数は、[VRMのバージョンに合わせた変換](#静止ポーズの適用座標系とvrmのバージョン)をしてから正規化して適用する |
| 同じ `poseId` の結果 | 骨格データが同じなので、ポーズ適用の結果をキャッシュしてよい（キャッシュキーは `poseId`。VRMのバージョンで変換後の値が変わるので、変換後の値をキャッシュする場合はバージョンもキーに含める）。背景・カメラは `scenarioId` ごとに違うことがある |
| `scaleWithAvatar: true` | `k = avatar.modelScale / referenceModelScale` を `position`・`lookAt` に掛ける |

### 背景

2026-12-12 PO決定（PR #72 の最新実装 ab2e7e0・Issue #70 の方式を採用。同日中の「合成ごとにランダム」の決定を置き換えた）。

- FEに組み込んだ6種類の抽象背景（`frontend/src/assets/avatar-backgrounds/`）を使う。**オツゲID（`GET /fortunes/latest` の `fortune.id`）から**、背景画像1枚と、写真面（770×790px）に収まる範囲の切り出し位置を決める（`composeStill.ts`。IDと用途ごとの文字列のハッシュ）。
- 同じオツゲは、再読み込み・別端末・画像の再試行・PNG保存でも同じ背景と位置になる。異なるオツゲでは背景が変わり得る（同じになることもある）。
- 背景の選択結果はDBに保存しない。APIにも返さない（FEが毎回IDから計算する）。
- FEの背景画像はファイル名順に番号を付けるため、画像の追加・削除・改名や決め方の変更をすると、過去のオツゲの背景が変わることがある（FEの背景素材の管理で扱う。ポーズの登録とは関係しない）。
- ポーズ・分身・本文・予言対象日時は従来どおり固定。
- デザイナーによるシチュエーションごとの背景画像の納品は不要。
- 背景素材の出典・利用条件の確認は、FE側の背景素材の管理として行う（ポーズの登録とは別）。BEは背景のURLを返さない。

`backgroundId` の扱い（DB・APIの互換を保つ）:

| 項目 | 扱い |
| --- | --- |
| DB・API | 列・キーとも残す。削除・マイグレーションの変更はしない。CHECK制約（形式）もそのまま |
| FE | 背景の選択には使わない（空でないことだけを確かめる。DBの形式検査で空にはならない） |
| 新しい登録 | 共通ID **`bg_cheki_abstract`**（「FEの抽象背景を使う」の意味）を推奨する |
| 登録済み・既存の値 | `bg_dev_gradient`（開発用seed）やシチュエーション固有のID（例: `bg_room_night`）もそのまま有効。版を上げて書き換える必要はない |
| 登録ツール | 個別の背景画像が納品物に無いことを理由に配信対象外にしない（下の「スクリプトの仕様」） |

## 開発用データ

- `supabase/seeds/dev/static_pose_dev.sql`: 架空の自作ポーズ `pose_dev_apose`（A字の立ち姿。オイラー角から手計算。FBX由来ではない）を、2つのシチュエーション `scn_dev_apose_station`（終日）と `scn_dev_apose_evening`（17:00〜19:55）で使う。背景はどちらも `bg_dev_gradient`。マイグレーションではないので、本番用DBには入らない。何度実行しても同じ結果。
- `supabase/seeds/dev/dev_disable_legacy_poses.sql`: 描画データのない旧ポーズ（`display_settings = '{}'`）の `is_active` を false にする。描画できる有効なポーズが1件もなければ中止する。ポーズの内容は変えない。

ローカルでの実行（リポジトリ直下。`project_id` が `otuge` の場合）:

```bash
docker exec -i supabase_db_otuge psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/seeds/dev/static_pose_dev.sql
docker exec -i supabase_db_otuge psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/seeds/dev/dev_disable_legacy_poses.sql
```

最後に表示される一覧で、`scn_dev_apose_station`・`scn_dev_apose_evening` が有効（`t`）、`pose_001` が無効（`f`）になっていれば成功。以後に生成される初回のオツゲは、どちらかのシチュエーション（骨格は `pose_dev_apose`）を使う。すでに公開済みのオツゲは元のポーズのまま。

## 正式なポーズの一括登録

管理画面は作らない。ポーズ定義JSON（一覧表）から検証済みのSQLを作り、内容を確認してから手動で適用する。

### 入力: ポーズ定義JSON（git管理外）

```json
{
  "manifestVersion": 1,
  "poses": [
    {
      "poseId": "pose_walk_0733",
      "staticPoseFile": "poses/walking-0733-static-pose.json",
      "sourceLabel": "static-pose:walking@0.733",
      "frameSeconds": 0.733,
      "licenseStatus": "confirmed",
      "licenseNote": "（利用条件の確認結果）",
      "creditText": "（クレジット）"
    }
  ],
  "scenarios": [
    {
      "scenarioId": "scn_walk_station_evening",
      "revision": 1,
      "poseId": "pose_walk_0733",
      "cameraId": "cheki_fullbody_angle",
      "camera": { "width": 672, "height": 928, "fov": 34, "near": 0.01, "far": 100,
                  "position": [1.38, 0.88, 3.45], "lookAt": [0, 0.8, 0],
                  "scaleWithAvatar": true, "referenceModelScale": 0.894 },
      "backgroundId": "bg_station_evening",
      "description": "（LLMに渡すポーズの説明）",
      "draftBody": "（120字以内の原案）",
      "windowStart": "17:00",
      "windowEnd": "19:55",
      "active": true
    }
  ]
}
```

- `poses` は素材（骨格データ）、`scenarios` はシチュエーション。1つの `poseId` を複数の `scenarios` から参照してよい。
- 同じFBXの別フレームは、別の `poseId`・別の `staticPoseFile` として登録する。
- ポーズ・シチュエーションの数とIDの一覧はこのファイルだけが持つ。

### スクリプトの仕様

実装済み（#6）: [`scripts/poses/`](../../../scripts/poses/)。登録の手順は [scripts/poses/README.md](../../../scripts/poses/README.md)。

| 項目 | 内容 |
| --- | --- |
| 置き場所・実行 | リポジトリの `scripts/poses/build-pose-sql.mjs`（Node.js、外部依存なし）。入力と出力はgit管理外のパスを引数で受け取る（`--manifest` と `--validate-only` または `--out`）。入力はデザイナーの納品フォルダ（pose-authoring の `npm run pack`）で、その外のファイルは読まない |
| 抽出 | 静止ポーズJSONから `format`・`coordinateSystem`・`hipsPosition`（`yRatio`・`inPlace`・`xzRatio`）・`bones` だけを取り出す。`sourceClipName` などの抽出メタ情報は捨てる |
| 正規化 | 四元数を正規化し、数値を小数6桁に丸める。不正なボーン名・四元数は正規化前に拒否する |
| 検証 | DBのCHECK制約と同じ規則を先に検査する（`display_settings` の全項目、`backgroundId` の形式、原案は日時・マークアップ・未置換プレースホルダーを含まない1行の平文で1〜120字、時間帯は両方なしか両方5分刻み、`scenarioId` と `revision` の重複、16KiB以下）。入力ファイルは各1 MiB以下。`scenarios[].poseId` が `poses` にあること。規則は pose-authoring の `validateManifest`（`spikes/pose-authoring/src/manifest.mjs`）を共有する |
| 納品の種別 | 検証記録 `check-results.json` の `deliveryMode` が `formal`（内容の異なる分身2人分以上で描画検証）の場合だけ通常どおり登録する。仮納品・検証記録なしはエラー。`--allow-provisional`（確認用の登録）を付けた場合は、`deliveryMode` が `formal` でも、出典確認済み・背景あり・分身2人分の検証記録ありでも、新しく登録する全行を `is_active = false` で出力する（POが仮納品として受け取った納品物を意図せず有効にしないため）。登録済みの行の `is_active` は変えない。見切れのあるシナリオは `is_active = false`。登録担当者の判断で検証記録を省いて配信対象にする方法はない |
| 背景 | `backgroundId` は形式だけを検査する。個別の背景画像（納品物の `backgrounds/`）の有無は配信対象の条件にしない（FEの抽象背景で表示するため）。納品物に背景画像が入っていても使わない（警告）。以前の `--known-backgrounds` は受け付けるが結果を変えない |
| 出力する行 | シチュエーション1件につき `pose_versions` 1行。`pose_id` 列に scenarioId、`display_settings.poseId` に素材のID、`asset_url`・`frame_seconds`・`license_note`・`credit_text` は素材から写す |
| 骨格データの一貫性 | 同じ `poseId` の行は同じ `staticPose` になることを、DBの既存行とも突き合わせて確認する（違えばエラー。骨格を直すときは新しい `poseId` にする） |
| 利用条件 | 素材の `licenseStatus` が `confirmed` 以外なら、その素材を使うシチュエーションをすべて `is_active = false` で出力し、警告を表示する（配信対象にしない） |
| 出力 | 1つのトランザクションの SQL。`INSERT ... ON CONFLICT (pose_id, revision) DO NOTHING`。同じ scenarioId・revision の既存行と不変項目・時間帯・利用条件・クレジットが違えばエラーで中止する（`DO NOTHING` だけで不一致を見逃さない）。何度実行しても同じ結果。同じ入力からは同じSQL（生成日時・絶対パスを含めない）。照合から書き込み終了まで書き込みを直列化する。既存行は削除しない |
| 版の切り替え | 配信対象の新しい版が登録された（DBで `is_active = true` になった）シナリオだけ、古い版を `is_active = false` にする。出典未確認・仮納品の新しい版では旧版を外さない。同じシナリオのより新しい配信中の版がDBにある場合、古い版は `is_active = false` で入れる（古いSQLの再適用で最新版を壊さない）。入力に複数の版があれば最新の有効版だけを配信対象にし、最後に「1シナリオに配信対象は1版まで」を検査する。DBの一意制約に合わせ、古い版を外してから新しい版を登録する |
| 確認用 | 末尾に、有効なポーズの一覧と `octet_length(display_settings::text)` を表示する SELECT を付ける |
| 試験 | 正常な例・不正な例の単体テスト（Node.js の `node:test`）と、全マイグレーションを適用した隔離DBでのテスト（任意実行）。試験データは架空のポーズだけを使う |

### 流れ

1. 静止ポーズJSONを抽出する（開発者のローカル。git管理外）
2. ポーズ定義JSONを書く（素材ごとの利用条件、シチュエーションごとのカメラ・説明・原案・時間帯。背景IDは共通の `bg_cheki_abstract`）
3. `--validate-only` で検証結果と配信対象を確認し、`--out` でSQLを作る
4. ローカルDBで適用して、HTTP結合テストか画面で確認する
5. 共有環境に適用する（`issy-088` が SQL Editor で実行）
6. 旧ポーズを抽選対象から外す（`dev_disable_legacy_poses.sql` と同じ操作）

## MVPの制約（既存テーブルを使うことによるもの）

| 制約 | 影響 | 対応 |
| --- | --- | --- |
| 骨格データは行ごとにコピーされる | 1件約3KB。シチュエーション数×3KBで、数十件なら問題ない | 許容。必要になったら素材テーブルに分ける（新しいマイグレーション） |
| 同じ `poseId` の骨格データの一致はDBで検査しない | 登録ミスで、同じ `poseId` なのに骨格が違う行ができうる | 一括登録スクリプトで検査する。骨格を直すときは新しい `poseId` にする |
| 列名 `pose_id` の中身が scenarioId | 読み違えやすい | この資料とマイグレーションのコメントに明記。列名の変更はしない |
| 素材の利用条件は行ごとの `license_note` | 素材単位でまとめて無効にする操作がない | `UPDATE pose_versions SET is_active = false WHERE display_settings->>'poseId' = '<poseId>'` で無効にできる |

利用条件の確認が済むまで、抽出したポーズJSONと生成したSQLはリポジトリ・公開URL・資料に載せない。
