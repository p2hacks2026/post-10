# API契約 — OTUGE Web MVP

ReactクライアントとSupabase Edge Functions間の契約。各APIの実装状況は[引き継ぎ資料](../implementation-handoff.md#実装状況)を参照する。以下のパスは `/functions/v1/otuge-api` を起点とする。JSONの詳細は[並行開発用の契約](#並行開発用の契約)を使う。認証はSupabase AuthのJWT。所有者は認証主体から決定し、レスポンスは `Cache-Control: private, no-store` とする。

## 利用者API

| 操作 | 入力 | 応答・条件 |
| --- | --- | --- |
| `GET /me` | なし | 本人のプロフィール・分身登録状態、同意文の版と同意状態、配信状態、初回の `missing_requirements / processing / failed / paused / completed`。初回ログイン直後の未登録時も `404` ではなく `200` で全項目 `null` の `profile` を返す。予定分の本文、画像、ポーズは返さない |
| `PUT /profile` | 職業、あなたについて、性別、生年月日（4項目とも必須、D-13） | 本人プロフィール。空欄・未来の生年月日などの入力エラーは項目別に返す |
| `GET /llm-consent` | なし | 同意文の版、送信先、目的、送信項目（プロフィール由来・アプリが用意するもの）、必要な場合に再同意を示す状態（現在の版に同意していなければ `accepted: false`） |
| `PUT /llm-consent` | 表示済みの同意文の版、肯定の選択 | 有効な同意状態。旧版は再表示を要求。不同意・未同意はスキップしても生成条件を満たさない |
| `POST /avatars/uploads` | GVRMのサイズ・メディア型、クライアントの再試行キー | 本人パスのアップロード識別子・Storage送信先。JWTで本人のみ送信。再試行時は同じセッションの再開を許可 |
| `POST /avatars/uploads/{id}/finish` | パス内のアップロードID | 本人のファイルの存在と制約を確認後、分身の版を確定し有効化して利用者の書き込み権限を失効させる。同じIDの再送は同じ版を返し、有効版の切替を繰り返さない。失敗時は有効版を保つ |
| `GET /fortunes/latest` | なし | 公開済み最新分または `waiting / stopped`。配信停止中と翌日再開待ちの間はどちらも `stopped` を返し、公開済みの結果は内部に保持したまま表示しない。再開日以降も停止前に公開された結果は返さず、再開後に新しい結果が公開されるまでは `waiting` を返す（D-02）。公開分はID、JST公開日・対象日、予言対象日時、確定本文（BEが先頭に `M月D日 HH:MM、` を合成済み）、同じ分身・ポーズの描画参照、任意の事前描画の取得参照。別の日指定や履歴参照は設けない |
| `POST /initial/retry` | なし | 失敗した初回枠を再試行。同じ初回枠・ポーズを使い、同じJST日付なら同じ予言対象日時、日付をまたいだ場合は再試行日の翌日の日時で生成する。処理中は同じ状態を返す。停止中・再開操作の当日・保留中・初回成功済みは `409`。描画の再試行はこのAPIを呼ばない |
| `PUT /delivery` | `enabled` | 現在の配信設定と、再開時の有効JST日付。再送は同じ状態を返す（停止の再送で世代を進めず、再開の再送で再開日を延ばさない）。停止は即時反映し、未公開の初回枠を保留し、通常の未公開枠を破棄し、停止前に始まった生成の結果を確定・公開させない。再開は操作したJST日付の翌日を再開日に設定するだけで生成を呼ばない。再開日になると内部処理が同じ初回枠を再開する |

| `GET /push/config` | なし | Web Push（Issue #9、Phase 1）を本人が使えるか。使える場合だけVAPID公開鍵を返す（秘密鍵は返さない）。機能が無効・設定不備・テスト利用者以外は `available: false` |
| `POST /push/subscriptions` | ブラウザの `PushSubscription.toJSON()`（`endpoint`・`expirationTime`・`keys.p256dh`・`keys.auth`） | この端末・ブラウザの購読を本人に登録する。同じ `endpoint` の再登録は同じIDを返す（鍵・期限は更新）。1人3件まで（4件目の新規登録で、最後の登録・更新が最も古い1件を削除。再登録では削除しない）。登録要求は1人60秒10回まで（超えると `429 push_registration_rate_limited`、`Retry-After` 付き）。他人が登録済みの `endpoint` は移さず `409 push_subscription_conflict`。本人が利用対象外なら `409 push_unavailable` |
| `POST /push/subscriptions/status` | `{ endpoint }` | この端末の購読が本人に登録済みか。未登録と他人の購読は同じ応答。機能が無効でも答える。レート制限なし |
| `DELETE /push/subscriptions/{id}` | パス内の購読ID | 本人の購読を削除する。未知・削除済み・他人のIDも同じ `200 { enabled: false }`（他人の行は変更しない、再送しても安全）。IDの形式が不正なら `404`。機能が無効でも、レート制限中でも削除できる |

プロフィール・同意・分身確定の各操作で初回生成条件を照合する。条件が揃い配信可能なら同じ取引で初回枠を確保し、コミット後に内部処理を起動する。即時起動が失敗しても内部Cronが拾う。停止または再開日当日に設定を編集しても生成は始まらない。

エラー応答は安定した `code` と、必要に応じて `fieldErrors` を返す。`401` は再認証、`404` は操作対象が見つからないか参照不可、`409` は状態・バージョン競合、`422` は入力不備、`429`・`503` は一時失敗。第三者の素材や未公開結果の有無、LLM事業者からの生のエラーは公開しない。

## 並行開発用の契約

JSONのキーは以下を固定する。応答例は架空データ。フロントは同じ形のfixtureで先行し、BE接続後も画面の状態判定を共用する。

| 型／操作 | フィールド |
| --- | --- |
| `Profile` | `occupation, about, gender, birthDate`。応答ではすべて文字列または `null`（必須化前に登録した利用者は `gender`・`birthDate` が `null` のことがある）。保存時は4項目とも必須（D-13）: `occupation` と `about` は空白のみ不可（目安上限: `occupation` 100文字、`about` 1,000文字）、`gender`（選択例: `"男性" \| "女性" \| "その他" \| "回答しない"`、50文字以内）、`birthDate`（`YYYY-MM-DD`、`1900-01-01` 以降、JSTの今日以前）。未入力・空文字・`null` は `422 { code: "invalid_input", fieldErrors: { gender: "required", birthDate: "required" } }`、不正・未来の日付は `birthDate: "invalid_date"` |
| `Delivery` | `enabled: boolean`、`resumeOn: YYYY-MM-DD または null`。3状態: 配信中 `{ enabled: true, resumeOn: null }`、停止中 `{ enabled: false, resumeOn: null }`、翌日再開待ち `{ enabled: true, resumeOn: "<翌日>" }`。再開操作の当日は `enabled: true` でも `resumeOn` の前日までは配信保留。`resumeOn` は未来の日付の間だけ返し、再開日以降は `null` |
| `GET /me` | `profile: Profile`（未入力時は各項目 `null`）、`consent: { version: string, accepted: boolean }`、`avatar: null` または `{ id: string }`、`delivery: Delivery`、`initialStatus` |
| `GET /llm-consent` | `version, provider, purpose: string`、`fields: string[]`、`contextFields: string[]`、`accepted: boolean`。`fields` はプロフィール由来の送信項目のキー（現在 `["occupation", "about", "gender", "age"]`。`age` は生年月日からBEが算出した満年齢）、`contextFields` はアプリが同じ依頼に加える項目のキー（現在 `["poseDescription", "draftBody", "targetDateTime"]`）。FEはキーを表示名に置き換え、未知のキーはそのまま表示する。版は `2026-12-12.v2`（コードで固定。送信項目を変えるときは版を上げる） |
| `PUT /profile`、`PUT /llm-consent`、`PUT /delivery` | それぞれ `Profile`、`{ version: string, accepted: true }`、`{ enabled: boolean }`。応答も同形。ただし配信の応答は `Delivery`。`enabled` が真偽値でなければ `422 { code: "invalid_input", fieldErrors: { enabled: "required" } }` |
| アップロード開始、確定 | 開始の入力は `{ byteSize: integer, mediaType: string, requestKey: string }`（`byteSize` は `1〜52,428,800`［50 MiB上限］、`mediaType` 既定 `"application/octet-stream"`、`.ply` 拡張子不可）、応答は `{ uploadId: string, bucket: string, objectKey: string }`。確定は本文なしで `{ avatarId: string }` を返す。同じ予約の確定がほかの要求で検証中なら `409 { code: "avatar_validation_in_progress" }`。未確定の予約が上限に達していれば開始は `429 { code: "avatar_upload_limit" }`、直近1時間の新規予約が上限に達していれば `429 { code: "avatar_attempt_limit" }`（[予約の上限](#アップロード予約の上限)） |
| `GET /fortunes/latest` | `{ status: "waiting" }`、`{ status: "stopped" }`、公開時だけ下記の `published` 応答。`body` は表示用の完成文字列で、予言対象日時がある場合は `M月D日 HH:MM、本文` 形式（月日はゼロ埋めなし、時刻は24時間制ゼロ埋め）。FEは日時を付け足さない。追加項目 `targetAt` はJSTのISO 8601文字列（例: `"2026-12-11T13:25:00+09:00"`）または `null`（0003適用前の結果。`body` は保存値のまま） |
| `POST /initial/retry` | 成功は `202 { initialStatus: "processing" }`。停止中・当日保留・成功済みは `409 { code: "initial_retry_unavailable" }` |
| Web Push（[詳細](../../../docs/web-push.md#3-api契約)） | `GET /push/config` → `{ available: boolean, publicKey: string \| null }`。`POST /push/subscriptions`・`POST /push/subscriptions/status` → `{ subscriptionId: string \| null, enabled: boolean }`。`DELETE /push/subscriptions/{id}` → `{ enabled: false }`。入力不備は `422 { code: "invalid_input", fieldErrors }`（`endpoint: "required" \| "unsupported_push_service" \| "invalid"`、`keys`・`keys.p256dh`・`keys.auth: "required" \| "invalid"`、`expirationTime: "invalid" \| "expired"`、`body: "invalid_json" \| "too_large"`［本文4 KiB上限］）。登録のしすぎは `429 { code: "push_registration_rate_limited" }` と `Retry-After`（秒、`Access-Control-Expose-Headers` で公開）。送信先は対応するPushサービス（FCM・Apple・Mozilla・WNS）のHTTPS URLに限る |

```json
{
  "status": "published",
  "fortune": {
    "id": "fixture-1",
    "publishDate": "2026-12-10",
    "targetDate": "2026-12-11",
    "targetAt": "2026-12-11T13:25:00+09:00",
    "body": "12月11日 13:25、普段通話することは少ない人と、ぎこちなく通話する。",
    "render": {
      "avatar": { "bucket": "avatars", "objectKey": "fixture/avatar.gvrm" },
      "pose": {
        "scenarioId": "scn_dev_apose_station",
        "poseId": "pose_dev_apose",
        "cameraId": "cheki_fullbody_angle",
        "backgroundId": "bg_dev_gradient",
        "camera": { "width": 672, "height": 928, "fov": 34, "near": 0.01, "far": 100,
                    "position": [1.38, 0.88, 3.45], "lookAt": [0.0, 0.8, 0.0],
                    "scaleWithAvatar": true, "referenceModelScale": 0.894 },
        "staticPose": { "format": "otuge-static-pose-v1", "coordinateSystem": "vrm1-normalized-humanoid",
                        "hipsPosition": { "yRatio": 1.0, "inPlace": true },
                        "bones": { "hips": [0, 0, 0, 1], "leftUpperArm": [0, 0, -0.5, 0.866025] } }
      },
      "image": null
    }
  }
}
```

`render.pose` は `{ scenarioId, poseId, cameraId, backgroundId, camera, staticPose }`（`0005_static_pose_render.sql`）。`scenarioId` はシチュエーション（原案・背景・時間帯の組）、`poseId` は素材（骨格データ）のIDで、同じ `poseId` を複数のシチュエーションが使う。各項目の形・検証規則・FEでの扱いは[ポーズの描画データ契約](pose-render.md)に定める。`staticPose` は分身のVRMのバージョンによらず常に `vrm1-normalized-humanoid` 基準の同じ値を返す。VRM 0.x の分身（本番のCC0素体）では、FEが四元数の x・z の符号を反転して適用する（[適用規則](pose-render.md#静止ポーズの適用座標系とvrmのバージョン)）。旧ポーズ（描画データなし、例: 仮ポーズ `pose_001`）の結果は `backgroundId`・`camera`・`staticPose` が `null`、`poseId` は `scenarioId` と同じ値で、本文は通常どおり返す。旧APIの `assetUrl`・`frameSeconds` は返さない。fixtureにそのまま使える完全な応答例（架空の値）: [新方式](fixtures/fortune-latest-static-pose.json)・[旧ポーズ](fixtures/fortune-latest-legacy-pose.json)。`image` がある場合は認証付きで取得する `{ bucket, objectKey }`。事前描画がなければ `null` で同じ描画入力を使う。未ログイン・認証切れは `401 { code: "unauthenticated" }`、入力不足は `422 { code: "invalid_input", fieldErrors: { occupation: "required" } }` をfixtureに含める。URL・Bucket名・素材キーの例は実環境の値ではない。

### GVRMの形式と確定時の検証

`POST /avatars/uploads/{uploadId}/finish` は、Storageに置かれたGVRMを次の条件で検証してから分身を切り替える。検証に失敗した場合は `422 { code: "invalid_input", fieldErrors: { file: "invalid_gvrm" } }` を返し、登録済みの分身はそのまま使われる。

| 項目 | 条件 |
| --- | --- |
| 形式 | ZIP。`model.vrm`（glTF 2.0バイナリ）・`model.ply`（`ply` で始まる）・`data.json`（JSONオブジェクト）の3ファイルが必須 |
| 圧縮方式 | 各ファイルは STORE（無圧縮、従来版）または DEFLATE（PR #58 の軽量版）。混在も可。データディスクリプター（JSZip の `streamFiles`）にも対応する。それ以外の方式・暗号化・ZIP64・分割ZIPは拒否 |
| 圧縮後（GVRM全体） | 50 MiB（52,428,800バイト）以下。予約時の `byteSize` とStorageの実サイズが一致すること（従来どおり） |
| 展開後（ファイルごと） | `model.vrm` 32 MiB、`model.ply` 160 MiB、`data.json` 64 MiB、その他のファイル各1 MiB以下 |
| 展開後（合計） | 200 MiB以下 |

- 展開後の上限は、ZIPに書かれた申告サイズと、実際に展開したサイズの両方で確認する。DEFLATE はファイルごとにストリーミングで展開し、申告サイズを超えた時点で中断する。展開後のサイズとCRC-32が申告と一致しなければ拒否する。
- 上限の根拠: 同梱のCC0素体は軽量版4.65 MB・旧版19.59 MB。PR #58 の保存処理で作った合成データでは、展開後÷圧縮後の比は1.3〜3.6倍だった（球面調和係数が0の点群で最大）。最大比のまま圧縮後50 MiBまで増やすと、展開後はPLY約137 MiB・JSON約40 MiB・合計約181 MiBになる。これを収める値として、合計を圧縮後上限の4倍（200 MiB）とした。
- STORE は従来どおり、HTTP Rangeで末尾・各ファイルの先頭部分だけを読む（全体は取得しない）。DEFLATE は圧縮データ全体を読むが、展開結果はファイルの先頭64バイトとCRC以外を保持しない。

### アップロード予約の上限

`POST /avatars/uploads` は、1人の利用者が同時に持てる未確定の予約（確定前のアップロード）を **2件まで** に制限する（`0009_avatar_upload_limit.sql`）。公開時の過剰利用でStorageが埋まるのを防ぐため。

| 項目 | 規則 |
| --- | --- |
| 数える対象 | 確定していない予約だけ。登録済みの分身（確定済み）は数えない |
| 同じ `requestKey` の再送 | 上限に達していても同じ予約（または登録済みの分身）を返す。二重に数えない |
| 上限を超えた開始 | `429 { code: "avatar_upload_limit" }`。何も予約しない。入力不備（`422`）・未認証（`401`）の判定はこれより先 |
| 期限切れ | 作成から30分を過ぎた未確定の予約は数えない。同じ利用者が **別の** `requestKey` で予約を開始したときにDBから外し、Storageのキー（ファイルがあってもなくても）を削除待ちに入れる。予約し直さない利用者の分は、従来どおり24時間後の回収で消える |
| 期限切れ後の同じ `requestKey` | 期限切れより同じキーの判定を先に行う。外されていなければ同じ予約（同じ `uploadId`・`objectKey`）を返し、外しも追加もしない。そのまま送信・確定できる（応答が失われた後の再送で、送信済みのファイルを確定できるようにするため） |
| 外された予約 | その `uploadId` の確定は `404 { code: "not_found" }`。そのキーへのStorage送信は拒否される（送信中に外れた場合は送信完了時に拒否）。同じ `requestKey` で開始し直すと新しい予約（新しい `uploadId`）になる |
| 確定と期限切れが同時 | どちらも利用者ごとの同じ行ロックの中で処理するため、混ざらない。確定が先なら登録済みになり以後外されない。外す処理が先なら確定は `404`。ファイルの検証中（下の「検証中」）の予約は、30分を過ぎていても外さない |
| 同じ予約の確定の同時送信（`0013_avatar_validation_lease.sql`） | ファイルを検証するのは1件だけ。検証を始める前に予約ごとの「検証中」の権利（最長150秒）をDBで取り、ほかの確定は `409 { code: "avatar_validation_in_progress" }` を返す（検証しない）。登録済みの予約への確定の再送は、従来どおり検証せずに同じ `avatarId` を返す |
| 検証中の権利の期限 | 150秒（Edge Functionsが応答なしで `504` を返すまでの時間）。検証の途中でワーカーが止まっても、150秒後には次の確定が検証できる。Storageの通信失敗（`503`）・ファイルなし（`409 avatar_object_missing`）のときは権利をすぐ返す。期限を過ぎて別の確定に引き継がれた古い処理は、登録も予約の解除もできない |
| 確定で拒否されたファイル | `422 invalid_gvrm`・`size_mismatch` を返した予約はその場で外し、ファイルを削除待ちに入れる（その予約IDの確定は以後 `404`）。`409 avatar_object_missing` の予約は残す（同じ予約へ送り直せる） |
| 同時の開始 | 利用者ごとの行ロックの中で判定するので、同時に送っても上限を超えない |
| 新規予約の回数（`0012_avatar_upload_attempts.sql`） | 直近1時間に **新しく成立した予約** が20件に達していれば `429 { code: "avatar_attempt_limit" }`。何も予約しない。ちょうど1時間前の予約は数えない |
| 回数に数えるもの | 新しく成立した予約だけ。その後に確定・`422` で解除・期限切れで解除されても数えたまま。同じ `requestKey` の再送（既存の予約・登録済みの分身を返す場合）と、`429`（どちらの上限でも）で断られた開始は数えない |
| 判定の順序 | 同じ `requestKey` の再送 → 期限切れの解除 → 未確定2件（`avatar_upload_limit`）→ 1時間20件（`avatar_attempt_limit`）→ 予約。両方の上限に達しているときは `avatar_upload_limit` を返す |
| 記録 | 利用者と時刻だけを記録する（キー・ファイル名・サイズは記録しない）。アカウント削除で消え、24時間を過ぎた記録は毎分の回収で消える |

- 期限切れの予約は、上限で断られた利用者でも最長30分で再び開始できる（24時間締め出されることはない）。
- 既存の登録済み分身・公開済みのオツゲは、上限・期限切れ・拒否のどの処理でも変わらない。削除待ちに入ったキーでも、分身の版が参照していれば削除しない（`list_safe_storage_deletions`）。
- 取り残しの防止: 毎分の回収（`collect_fortune_garbage`）で、どの分身の版からも参照されず1時間を過ぎた `avatars` のファイルを削除待ちに入れる。予約は必ず送信より先に作られるので、参照のないファイルは使われていない。

#### FEでの扱い

「試行」はFEが1回の登録操作に使う `requestKey` と、その予約の `uploadId` の組。

| 応答 | 表示の目安 | 自動の再試行 | `requestKey`・`uploadId` |
| --- | --- | --- | --- |
| 開始で `429 avatar_upload_limit` | 「未完了のアップロードが多いため、30分ほど待ってからやり直してください」 | しない（利用者の操作を待つ） | 維持（同じキーの再送は上限に関係なく通る） |
| 開始で `429 avatar_attempt_limit` | 「短い時間に何度も登録を試したため、1時間ほど時間をおいてからやり直してください」 | しない | 維持 |
| 確定で `409 avatar_validation_in_progress` | 「登録を確認しています…」（エラーにしない） | する: 3秒ほど待って同じ `uploadId` の確定を送り直す。合計60秒（目安）で止め、案内を出す | 維持 |
| 確定で `409 avatar_object_missing` | 「アップロードしたGVRMを確認できませんでした。もう一度送信してください」 | しない（利用者の操作で送り直す） | 維持（同じ予約へ送信し直す） |
| 確定で `404 not_found` | 「登録の受付が切れました。もう一度登録してください」 | しない | 破棄（新しい `requestKey` で予約から） |
| 送信（Storage）で `403`（RLS違反） | 「アップロードが許可されませんでした。ログイン状態を確認してください」。予約が無効になった場合に備え、予約からやり直す操作を1回だけ出す | しない | 予約からやり直す場合は破棄。`403` は予約の失効（30分・`422`・24時間の回収）のほか、登録済みの予約への送信・本人以外のパス・ログイン状態の不備でも返り、FEは原因を区別できない。トークン切れ（`InvalidJWT` など）は `401` として扱う |
| 確定で `422`（`invalid_gvrm`・`size_mismatch`） | 「GVRMの形式（サイズ）を確認できませんでした。PLYを変換し直してください」 | しない | 破棄（予約はBEで外れている。変換し直した後に新しい `requestKey`） |
| `503 service_unavailable` | 「通信状態を確認し、もう一度お試しください」 | しない（利用者の操作で同じ操作を送り直す） | 維持（同じキー・同じ予約で再開できる） |

- 無限再試行の防止: 自動で送り直すのは `409 avatar_validation_in_progress` だけ（時間の上限つき）。「予約からやり直す」のは同じ操作で1回までとし、続けて失敗したら案内を出して利用者の操作を待つ。

### モック独立動作と実API切替（FE・BE境界）

FEはBEの完成やSupabase構築を待たず、以下の切替境界で完全に独立して開発できる。

- **FE独立モック動作（既定）**: `VITE_API_MODE=mock`（または `VITE_SUPABASE_URL` 未設定時）では、Supabase環境・APIキー・Google認証なしで起動し、主要画面状態（未ログイン・登録途中・生成/公開待ち `waiting`・初回/描画失敗 `failed`・公開済み `published`・配信停止 `stopped`）をモックデータのみで再現する。
- **実API接続時（12/10結合）**: `VITE_API_MODE=live` と公開環境変数 `VITE_SUPABASE_URL`・`VITE_SUPABASE_ANON_KEY`（任意で `VITE_OTUGE_API_BASE_URL`、既定は `${VITE_SUPABASE_URL}/functions/v1/otuge-api`）のみをFEへ渡す。
- **認証・CORS・Storage**: 実接続時は `Authorization: Bearer <supabase_access_token>` を付与する。BE `otuge-api` は `OPTIONS` プリフライトとCORS（許可ヘッダー `authorization, x-client-info, apikey, content-type`）を返す。GVRMのアップロードと取得は契約の `{ bucket, objectKey }` を使い認証付きStorageクライアントで直接行う（PLYは送信しない）。

## 内部契約

- 内部Cronは認証済み経路でEdge Functionを呼ぶ。時刻を注入できる経路はローカル試験に限定する（`otuge-dispatch` の本文 `now` は Secret `OTUGE_DISPATCH_TEST_CLOCK=1` のときだけ受け付け、それ以外は422）。内部処理は配信可能日・期限・世代・同意を確認し、取得の取引でプロフィール・分身・ポーズを固定する。外部送信直前に配信状態と同意を再検査し、本文・画像の保存と公開は実行トークンと世代が一致する場合に限る。
- 配信停止・再開（`0004_delivery_control.sql`）: `set_delivery_enabled` が利用者行をロックして停止・再開を行う。停止は配信世代を進め、初回の `scheduled / generating / ready / failed` を `paused` にし（同じID・ポーズ・分身を保持、本文・実行トークン・固定入力を破棄）、未公開の通常枠を削除する。`otuge-dispatch` を `userId` なしで呼ぶと、`resume_due_initial_fortune_slots` が再開日を迎えた利用者の登録条件を再確認し、保留中の初回枠を同じIDで `scheduled` に戻す（停止中に登録が揃い枠がない利用者は初回枠を確保する）。その後の実行権確保は0003の日付規則（同じポーズ、再開した日の翌日の日時を選び直す）に従う。D-02の表示判定は配信世代で行う: `get_latest_fortune` と Storage の最新分経由の読み取り（事前描画画像・最新分だけが参照する過去の分身）は、最新IDの枠の `generation` が利用者の現在の世代と一致する場合だけ許可する。停止のたびに世代が進むため、停止前の公開分は再開後も読めない。公開済み枠の `generation` は変更不可（0004でトリガーに追加）。現在の有効な分身は従来どおり読める。
- 日次の予約・生成・公開（`0007_daily_fortune_schedule.sql`、T017）: Cron（1分ごと）が `otuge-dispatch` を `userId` なしで呼ぶと、初回枠の復帰・生成に続いて、`run_daily_fortune_maintenance`（公開予定を迎えた `ready` の公開 → 締切を過ぎた未公開枠の破棄 → 今日の枠の予約）、`claim_daily_fortune_slot`（公開予定の45分前〜30分前の分の終わりに入力を固定）→ `daily_fortune_can_generate` → LLM → `complete_daily_fortune_slot`、`collect_fortune_garbage` とStorageの削除待ちの処理を行う。公開予定は JST 08:00〜21:55 の5分刻み、公開は22:00未満（D-01）。初回成功日には通常枠を作らない。通常枠は予約・取得・公開とも現在の配信世代で行い、停止中・再開待ちは何もしない（D-02）。実行期限切れや失敗した生成は再送せずその日を見送る。新しい最新結果の公開時に置き換えた結果と、参照されなくなった分身・事前描画画像・24時間以上放置されたアップロードを回収する。公開の瞬間にも同意（現在の版、かつ生成時と同じ版）を確認し、満たさなければ公開せず破棄する。生成対象の一覧は上限を当てはめる前に生成条件で絞る。生成入力と外部送信は初回と同じ規則（0006のプロフィール必須判定・同意の版と項目・対象日の満年齢、`generateFortuneForUser` による `OTUGE_LLM_LIVE_USER_IDS` の利用者判定）。時刻の例と運用は [日次オツゲとCron](../../../docs/dispatch-cron.md)。`GET /fortunes/latest` の形は変わらない。
- 静止ポーズの描画データ（`0005_static_pose_render.sql`）: `pose_versions` の1行を1シチュエーションとし（`pose_id` 列＝scenarioId）、`display_settings` に `{ renderFormat, poseId, backgroundId, camera, staticPose }`（`poseId` は素材のID）を入れ、CHECK制約（`otuge_pose_render_settings_is_valid`）で形を固定する（空の `{}` は旧ポーズ）。`get_latest_fortune` は0004の定義（`p_now`、停止中・再開待ちの `stopped`、配信世代が一致する結果だけを返す判定、本文の日時合成、`service_role` だけが実行可）を保ち、`render.pose` だけを差し替える。ポーズの版は変更不可で、公開済み枠の `pose_version_id` も変更不可なので、公開済みのオツゲは常に同じ描画データで再表示される。
- プロフィールと同意の整合（`0006_profile_llm_consent.sql`）: 初回枠の確保・実行権の確保・再試行・再開の条件に性別・生年月日を加える（`otuge_profile_is_complete`）。`claim_initial_fortune_slot` は利用者の同意行の `allowed_fields` にある項目だけを `profile_snapshot` に入れ、`age` は予言対象日（JST）時点の満年齢（`otuge_age_on`）として算出する。Edge Functionsが要求する同意の版（`config.ts` の `2026-12-12.v2`）と異なる版の同意しかない利用者は、確保・実行権の確保・外部送信直前の確認・確定のいずれでも止まり、外部送信は0件になる。公開済みの枠は変更しない。
- 初回の内部処理: 実行権の確保（`claim_initial_fortune_slot`）で予言対象日時を確定し、外部送信直前の確認（`initial_fortune_can_generate`）と本文確定（`complete_initial_fortune_slot`）では対象日が「その時点のJST日付の翌日」であることも検査する。日付をまたいだ実行は送信せず、確定時は `target_date_expired` を返して初回枠を `failed` に戻し、実行トークンを無効化する。
- LLMアダプターは明示済みの最小限のプロフィール（職業・あなたについて・性別・満年齢。0006以降、同意の `allowed_fields` にある項目だけが生成入力に固定され、性別「回答しない」は含めない。生年月日の年月日・メール・GVRMは含めない）、ポーズ説明、予言原案、アプリが確定した予言対象日（`targetDate`: `YYYY-MM-DD`）・時刻（`targetTime`: `HH:MM`）と、追加連携採用時のみ同意済みの予定タイトルを受け取る。指示文は #4 で検証したチェキ観察文プロンプト（`CHEKI_INSTRUCTIONS`）を基にし、LLMは日時を含まない本文だけを `{"fortune": "..."}` で返す。出力は改行・URL・日時の先頭付与・占い調の主語・敬体/推量/過去形・句点なし・4〜55文字の範囲外を決定論的に拒否し、`invalid_output` として原案へ切り替える。実OpenAIへの送信は許可制で、`OTUGE_LLM_MODE=live` かつ `OTUGE_LLM_LIVE_USER_IDS` に明示した利用者（UUIDのカンマ区切り、または単独の `ALL`）だけに限る。未設定・空は全員が模擬LLM、不正な値は設定エラー（送信0件・原案・`[OTUGE_ALERT]`）。判定は生成条件の確認後に `generateFortuneForUser` で行い、生成条件を迂回しない（[引き継ぎ資料](../implementation-handoff.md#実openaiへの接続の段階的な開放)）。第一候補はOpenAI `gpt-6-luna`（Responses API・`reasoning.effort="none"`・Structured Outputs `json_schema` `strict: true`・`store: false`）。成功時は本文のみ、失敗時は `configuration / upstream_auth / rate_limit / timeout / upstream / invalid_output` の分類を返す。内部のオツゲ枠に `body_source`（`llm` / `fallback_draft`）と `llm_error_code` を記録し、`configuration / upstream_auth` や連続フォールバック時は非機密の構造化ログ（`[OTUGE_ALERT]`）を出力して、API設定ミスによる全件原案表示を運営が即座に把握できるようにする（利用者APIには生のエラーを返さない）。送信するデータや分類の採否は[技術調査](../research.md)による。
- 利用者JWTには生成枠・生成入力の直接取得を許さない。APIは最新ID・所有者・公開状態・公開時刻をサーバーで確認してから結果を返す。Storageも認証付きの本人・公開済み最新分を検査し、公開前の画像取得・一覧・署名URL発行を拒否する。
- Web Push（`0010_push_subscriptions.sql`、Issue #9 Phase 1）: 購読は `push_subscriptions`（端末・ブラウザ単位、`endpoint` 一意）に保存し、`service_role` だけが読み書きする（RLS有効・ポリシーなし、`anon`・`authenticated` は権限なし）。登録は `register_push_subscription` が利用者単位のロックで行い、他人の `endpoint` は移さない。利用者の削除で購読も消える。送信は `OTUGE_PUSH_MODE`（既定 `off`、`mock`、`live`）と `OTUGE_PUSH_LIVE_USER_IDS`（`OTUGE_LLM_LIVE_USER_IDS` と同じ書式）で許可制にする。登録はさらに `consume_push_registration_attempt`（`push_registration_attempts`、1人60秒10回）でDB上でレート制限し、端末は1人3件まで。開発者用のテスト送信は別関数 `otuge-push-test`（専用トークン `OTUGE_INTERNAL_PUSH_TEST_TOKEN` のみ、`OTUGE_PUSH_TEST_USER_IDS` にUUIDで明示したテスト利用者だけ、既定は送らない確認のみ、実送信は1端末ずつ、固定文面）。日次公開との統合（Phase 2）は未実装で、既存の日次処理は変えていない。詳細は [Web Push](../../../docs/web-push.md)。
- 通常PC事前描画は #11 採用時だけ設ける。専用権限でジョブ取得、対応するGVRM読み取り、PNG添付に限定し、完了時に対象枠・世代・実行権を検査する。外部から描画PCへの接続は不要。
