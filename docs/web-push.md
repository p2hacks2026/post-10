# Web Push 通知（Issue #9）

スマホのホーム画面アプリ・ブラウザへ通知を送る仕組みのBE側の説明。判断資料は Draft PR #68（`spikes/pwa-entry/README.md`）。

| 段階 | 内容 | 状態 |
| --- | --- | --- |
| Phase 1 | 購読の登録・確認・解除API（1人3端末、登録は60秒10回まで）、DB、送信の部品、開発者用テスト送信 | **実装済み・ローカル検証済み。クラウド未反映**（マイグレーション未適用、関数未デプロイ、Secrets未設定） |
| Phase 2 | 日次公開に合わせた通知、再試行、送信記録 | 未実装（[設計方針](#10-phase-2-の設計方針)だけ） |

既定では通知は **無効**（`OTUGE_PUSH_MODE` 未設定）。Phase 1をデプロイしても、Secretsを設定するまで誰にも何も送られない。既存の日次処理（`otuge-dispatch`・Cron）は変更していない。

## 1. 仕組みの概要

```text
FE（Service Worker）── 許可・購読 ──▶ ブラウザのPushサービス（Apple / Google など）
   │                                        ▲
   │ PushSubscription.toJSON()             │ 暗号化した通知（VAPID署名付き）
   ▼                                        │
otuge-api  /push/*  ── 保存 ──▶ push_subscriptions ◀── 読む ── otuge-push-test（開発者だけ、専用トークン）
```

- **VAPID**（ヴァピッド）: 送信元を証明する鍵のペア。公開鍵はFEに渡して購読に使い、秘密鍵はSecretsにだけ置いて通知の署名に使う。
- **購読（subscription）**: 端末・ブラウザごとにPushサービスが発行する送信先URL（`endpoint`）と、通知を暗号化するための鍵（`p256dh`・`auth`）。
- 通知の中身はBEで暗号化して送るため、AppleやGoogleには読めない。

## 2. 採用した送信方式と根拠

**採用: [`npm:@block65/webcrypto-web-push@2.0.0`](https://github.com/block65/webcrypto-web-push)（MIT）で暗号化とVAPID署名を作り、HTTP送信はオツゲ側のコードで行う。** 暗号処理を自作しない。

| 候補 | 暗号化方式 | 実行環境 | 送信の制御 | 依存・ライセンス | 判断 |
| --- | --- | --- | --- | --- | --- |
| `@block65/webcrypto-web-push` 2.0.0 | `aes128gcm`（RFC 8291）とVAPID（RFC 8292、ES256） | Web Crypto APIだけ。Deno・Edge Runtimeで動作確認済み | リクエストを**組み立てるだけ**。送信・リダイレクト・タイムアウトを自前で制御できる | `uint8array-extras`（MIT）1件 | **採用** |
| `web-push` 4.0.0（Node標準） | `aes128gcm` | Nodeの `crypto`・`https` に依存。Edge Runtimeでの互換は未確認 | 送信まで行う（組み立てだけのAPIもある） | `jws`・`asn1.js`・`http_ece`・`https-proxy-agent`。MPL-2.0 | 依存が多く、Node互換層に頼るため見送り |
| `jsr:@negrel/webpush` 0.5.0 | `aes128gcm` | Deno向け | ライブラリ内で `fetch` する（リダイレクト追従・タイムアウトを制御できない） | MIT | 送信先検証を迂回されうるため見送り |
| `@pushforge/builder` 2.0.5 | **旧方式 `aesgcm`** | Web Crypto | 組み立てだけ | 依存なし、MIT | RFC 8291 でないため見送り（Appleは暗号化規則違反を `BadWebPushRequest` で拒否する） |

根拠と確認した内容:

- 両OS: iPhone（iOS 16.4以降のホーム画面Webアプリ）はAppleのPushサービス（`*.push.apple.com`）、AndroidのChromeはFCM（`fcm.googleapis.com`）。どちらも標準のWeb Push（RFC 8030/8291/8292）で送る。Appleの要件（VAPIDの `sub` は `mailto:` か URL、`exp` は24時間以内、`TTL` 必須、`Urgency`・`Topic` の値、404/410の意味）は[Appleの資料](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)で確認した。ライブラリの `exp` は12時間。
- 暗号化の正しさ: 単体テストで、ライブラリが作った本文を**RFC 8291の手順を独立に実装したテスト用コード**で復号し、元の文面に戻ること、VAPIDのJWTが公開鍵で検証できることを確かめた（`_shared/push-sender_test.ts`）。実際のAppleやGoogleへの送信は行っていない（禁止事項）。
- Edge Runtime: ローカルの `supabase functions serve`（CLI 3.6.0 同梱のEdge Runtime）で `otuge-push-test` を起動し、ライブラリの読み込み、暗号化・署名、模擬送信までを結合テスト（`push_smoke.py`）で確認した。
- バージョン固定: import は `npm:@block65/webcrypto-web-push@2.0.0` と完全一致で固定。依存の `uint8array-extras` は `^1.5.0` の範囲指定で、リポジトリにロックファイルがないため1.x の最新が使われる（既存の `supabase-js@2` と同じ扱い。2026-12-12 時点は 1.6.0）。
- 実行時間・メモリ: 1件あたりECDH鍵の生成・HKDF・AES-GCM・ECDSA署名を1回ずつ。単体テストでは1件数ミリ秒。本文はライブラリが4 KiBに詰め物をするため、送信1件は約4 KiB。Edge Functionsの上限（[CPU 2秒・メモリ256 MB・実時間150秒/400秒](https://supabase.com/docs/guides/functions/limits)）に対して、テスト送信（1回の実送信で1件、10秒でタイムアウト）は十分小さい。クラウドでの実測は未実施。Phase 2の一斉送信は件数に応じて分割する（[10章](#10-phase-2-の設計方針)）。
- Deno 2.9 の Web Crypto は、曲線上にない公開鍵を `importKey` で受け付けてしまう。購読の鍵は鍵共有（ECDH）まで実行して確かめている。


## 3. API契約

すべて `otuge-api`（`/functions/v1/otuge-api`）。既存APIと同じく `Authorization: Bearer <Supabaseのアクセストークン>` が必要で、利用者IDはトークンから決める。応答は `Cache-Control: private, no-store`。エラーは既存と同じ `{ code, fieldErrors? }`。CORSは既存の設定（許可メソッド `GET, POST, PUT, DELETE, OPTIONS`）で、`DELETE` のプリフライトも結合テストで確認した。

| 操作 | 応答 | 主なエラー |
| --- | --- | --- |
| `GET /push/config` | `{ "available": true, "publicKey": "<VAPID公開鍵>" }`、使えないときは `{ "available": false, "publicKey": null }` | `401` |
| `POST /push/subscriptions`（本文は `PushSubscription.toJSON()`） | `{ "subscriptionId": "<uuid>", "enabled": true }` | `401`、`409 push_unavailable`（本人が利用対象外・機能無効）、`409 push_subscription_conflict`（その `endpoint` は別アカウントに登録済み）、`422 invalid_input`、`429 push_registration_rate_limited`（`Retry-After` 付き） |
| `POST /push/subscriptions/status`（`{ "endpoint": "..." }`） | 登録済み `{ "subscriptionId": "<uuid>", "enabled": true }`、未登録・他人の購読 `{ "subscriptionId": null, "enabled": false }` | `401`、`422` |
| `DELETE /push/subscriptions/{id}` | `{ "enabled": false }`（未知・削除済み・他人のIDでも同じ。他人の行は消えない） | `401`、`404 not_found`（IDがUUIDでない） |

`POST /push/subscriptions` の入力:

```json
{
  "endpoint": "https://web.push.apple.com/....",
  "expirationTime": null,
  "keys": { "p256dh": "B...(base64url 87文字)", "auth": "...(base64url 22文字)" }
}
```

| 項目 | 規則 | エラー（`fieldErrors`） |
| --- | --- | --- |
| `endpoint` | HTTPS、2048文字以内、ポート指定・ユーザー名・`#` なし、パスあり、ホストが `fcm.googleapis.com`・`*.push.apple.com`・`updates.push.services.mozilla.com`・`*.notify.windows.com` のどれか。IPアドレス・`localhost`・内部ホストは不可 | `required`・`unsupported_push_service` |
| `keys.p256dh` | base64url（末尾の `=` は可）。65バイトの非圧縮P-256公開鍵で、曲線上の点であること | `required`・`invalid` |
| `keys.auth` | base64url。16バイト | `required`・`invalid` |
| `expirationTime` | `null`、またはミリ秒の時刻（2020〜2100年）。過去の時刻は不可 | `invalid`・`expired` |
| 本文全体 | JSONオブジェクト、4 KiB以下。それ以外の項目は無視 | `body: invalid_json`・`body: too_large` |

- 通知が無効な間も、`status` と `DELETE` は使える（利用対象から外れた人も解除できる）。登録だけが `409 push_unavailable` になる。
- `enabled` は「この端末の購読がサーバーに登録されている」こと。通知が実際に届くかは、加えて `GET /push/config` の `available` が `true` であること。
- **端末数（PO決定）**: 1人3件まで。4件目を新しく登録すると、同じ利用者の購読のうち、最後の登録・更新が最も古いものを1件削除する（同じ時刻なら購読IDの小さい方。必ず1件に決まる）。同じ `endpoint` の再登録は件数を増やさず、何も削除しない。並行して登録しても3件を超えない（利用者単位のロック）。
- **登録のレート制限**: 1人あたり60秒間に10回まで。11回目からは `429 { "code": "push_registration_rate_limited" }` と `Retry-After: <秒>`（`Access-Control-Expose-Headers: Retry-After` 付きでFEから読める）。入力不備の `422` も1回と数える。断られた回は数えないので、待っている間に再送しても延びない。`status` と `DELETE` は制限しない（解除・ログアウトを妨げない）。

## 4. DB設計（`0010_push_subscriptions.sql`）

`push_subscriptions`:

| 列 | 型 | 内容 |
| --- | --- | --- |
| `id` | uuid | 購読ID（主キー） |
| `user_id` | uuid | `auth.users(id)`、利用者の削除で行も削除（`ON DELETE CASCADE`） |
| `endpoint` | text | 送信先URL。全利用者で一意。`https://` で始まる2048文字以内 |
| `p256dh`・`auth` | text | base64url（詰め物なし）の形式をCHECK制約で固定 |
| `expiration_time` | timestamptz | ブラウザが示す有効期限（多くは `null`） |
| `created_at`・`updated_at` | timestamptz | 実時刻（`clock_timestamp()`）。`updated_at` は再登録で更新 |

`push_registration_attempts`（登録のレート制限）: `id`・`user_id`・`created_at` だけ。許可した登録要求ごとに1行。呼ばれるたびにその利用者の60秒より古い行を消すので、1人あたり最大10行。利用者の削除で消える。

- **他人への移管の防止**: `endpoint` は一意。登録関数 `register_push_subscription` は、同じ利用者の再登録だけ更新し、別の利用者なら何も変えずに `conflict` を返す。さらにトリガーで `user_id`・`endpoint` の変更を禁止している。
- **端末数の上限**: `register_push_subscription`（既定 `p_max_per_user = 3`）が、利用者単位のロック（`pg_advisory_xact_lock`）の中で挿入と古い行の削除を行う。並べ順は「今回挿入した行を先頭」→ `updated_at` → `created_at` → `id` で、同じ時刻でも削除する行が1つに決まる。
- **レート制限**: `consume_push_registration_attempt`（既定 10回・60秒）が、同じく利用者単位のロックの中で数えて記録する。DBで数えるので、Edge Runtimeのインスタンスが複数でも、同時に呼ばれても成り立つ（プロセス内メモリに頼らない）。既存の回数制限（#87 の `0012`、`avatar_upload_attempts`）は分身のアップロード予約の関数に組み込まれた専用の実装で、共通部品ではない。そのため同じ方式（利用者と時刻だけの記録表＋利用者単位のロック）で購読用に作った。
- **権限**: 両テーブルともRLSを有効にし、ポリシーは作らない。`anon`・`authenticated` からはテーブルも関数も使えない（Data APIから直接操作できない）。読み書きは `service_role`（Edge Functions）だけ。
- **保存しないもの**: User-Agent、IPアドレス、端末名、通知文面。
- 既存のテーブル・関数・行は変更しない。番号は `0010`（チームで #82 用に予約済み）。`0011`（#88）・`0012`（#87）は先にマージされたが、どちらも `0010` に依存せず、`0010` も両者に依存しない。

上限値の根拠: 正常な利用では1端末の登録は「ON操作で1回」と「起動時の照合で必要なときだけ1回」程度で、3端末を数回試しても60秒で10回には届かない。一方、スクリプトで連続登録されても、DBへの書き込みは1人1分10行に抑えられ、購読の行数も3件を超えない。

## 5. 環境変数と機能の切り替え

`OTUGE_LLM_MODE`・`OTUGE_LLM_LIVE_USER_IDS` と同じ考え方の許可制。設定の誤りは「送らない」方向にだけ働き、ほかのAPIは止めない。

| 変数 | 値 | 既定 |
| --- | --- | --- |
| `OTUGE_PUSH_MODE` | `off`・`mock`・`live`。それ以外・未設定は `off` | `off` |
| `OTUGE_PUSH_LIVE_USER_IDS` | **通常の通知の対象者**。利用者UUIDのカンマ区切り、または `ALL`（大文字、単独） | 未設定（誰も使えない） |
| `OTUGE_PUSH_TEST_USER_IDS` | **開発者テスト通知の対象者**。利用者UUIDのカンマ区切りだけ（`ALL` は不可） | 未設定（誰にも送れない） |
| `OTUGE_INTERNAL_PUSH_TEST_TOKEN` | `otuge-push-test` を呼ぶための専用トークン。32文字以上。dispatch用トークン・service roleキーとは別の値 | 未設定（テスト送信は実行不可） |
| `OTUGE_VAPID_PUBLIC_KEY` | VAPID公開鍵（base64url、65バイト） | なし |
| `OTUGE_VAPID_PRIVATE_KEY` | VAPID秘密鍵（base64url、32バイト）。**FEに渡さない・ログに出さない** | なし |
| `OTUGE_VAPID_SUBJECT` | 連絡先。`mailto:...` か `https://...` | なし |

| `OTUGE_PUSH_MODE` | 利用者の扱い | `GET /push/config` | 登録 | 送信 |
| --- | --- | --- | --- | --- |
| `off`（既定） | 全員 | `available: false` | `409` | しない（テスト送信も `409 push_disabled`） |
| `mock` | 通常の対象者（`ALL` なら全員） | `true`＋公開鍵 | できる | 暗号化・署名まで行い、通信はしない（**ローカル・CI専用**） |
| `live` | 通常の対象者（`ALL` なら全員） | `true`＋公開鍵 | できる | Pushサービスへ送る |
| `mock`・`live` で設定不備 | 全員 | `available: false` | `409` | しない。ログに `[OTUGE_PUSH] config_invalid:<理由>` を1回出す |

設定不備とは、VAPIDの3項目のどれかが未設定・形式不正、公開鍵と秘密鍵が対にならない、`OTUGE_PUSH_LIVE_USER_IDS` が不正（小文字 `all`、`ALL` とUUIDの混在、空の要素など）のいずれか。理由のコード（例 `vapid_key_pair_mismatch`）には鍵の値を含めない。

**通常の通知とテスト通知の分離**:

- テスト通知を受け取れるのは、`OTUGE_PUSH_TEST_USER_IDS` に**UUIDで書かれていて**、かつ通常の通知も使える（`OTUGE_PUSH_LIVE_USER_IDS` に含まれる、または `ALL`）利用者だけ。
- `OTUGE_PUSH_LIVE_USER_IDS=ALL` にしても、テスト通知の対象は増えない。
- `OTUGE_PUSH_TEST_USER_IDS` が未設定・空なら誰にも送らない。`ALL`・`all`・UUID以外・空の要素を含むと不正として扱い、テスト送信は `503 push_misconfigured`（通常の通知には影響しない）。
- `OTUGE_PUSH_MODE` が `off` なら、テスト送信も実送信しない。
- 初回検証では、両方のリストに `issy-088` と `shun-god` のテスト用アカウントのUUIDを入れる予定（UUIDはGitに書かない）。

## 6. VAPID鍵・内部トークンの準備と登録（`issy-088` が行う）

鍵は**環境ごとに1組**。作り直すと既存の購読はすべて届かなくなる（FEが購読し直す必要がある）ので、共有環境では一度作ったら使い続ける。値（鍵・トークン・メールアドレス・UUID）はGit・Issue・PR・チャットに書かない。公開鍵だけは書いてよい（`GET /push/config` でも返る）。

1. 自分のPCの、リポジトリの**外**のフォルダで鍵を作る（実行場所: リポジトリ直下）。

   ```bash
   mkdir -p ~/otuge-secrets && chmod 700 ~/otuge-secrets
   npx --yes deno run --no-lock --allow-write=$HOME/otuge-secrets/push-proto.env \
     supabase/scripts/generate-vapid-keys.ts --out $HOME/otuge-secrets/push-proto.env
   ```

   画面には公開鍵だけが表示され、秘密鍵はファイル（権限600）にだけ書かれる。既にファイルがあると上書きせず失敗する。
2. テスト送信用の内部トークンを作って同じファイルに追記する（画面には出さない）。dispatch用の `OTUGE_INTERNAL_DISPATCH_TOKEN` とは必ず別の値にする。

   ```bash
   echo "OTUGE_INTERNAL_PUSH_TEST_TOKEN=$(openssl rand -base64 48 | tr -d '\n/+=' | cut -c1-48)" >> ~/otuge-secrets/push-proto.env
   ```
3. 連絡先を追記する（Pushサービスが問題時に連絡に使う。Apple・Google以外には公開されない）。

   ```bash
   echo 'OTUGE_VAPID_SUBJECT=mailto:<連絡先のメールアドレス>' >> ~/otuge-secrets/push-proto.env
   ```
4. Secretsに登録する（[7章](#7-クラウド反映の手順)の順序で）。ファイルからまとめて登録すると、値が画面・履歴に残らない。

   ```bash
   npx supabase secrets set --project-ref <ref> --env-file ~/otuge-secrets/push-proto.env
   ```
5. ファイルはパスワードマネージャー等に保管するか削除する。テスト送信を行う開発者には、トークンを安全な方法で個別に渡す。
6. 確認: `npx supabase secrets list --project-ref <ref>` に `OTUGE_VAPID_PUBLIC_KEY`・`OTUGE_VAPID_PRIVATE_KEY`・`OTUGE_VAPID_SUBJECT`・`OTUGE_INTERNAL_PUSH_TEST_TOKEN` が出る（値はハッシュ表示）。

秘密鍵が漏れた疑いがあるとき: `OTUGE_PUSH_MODE=off` にしてから新しい鍵を作って差し替える。古い購読は届かなくなり、FEで購読し直す。トークンが漏れた疑いがあるときは、`OTUGE_INTERNAL_PUSH_TEST_TOKEN` を削除（テスト送信が止まる）してから作り直す。

## 7. クラウド反映の手順

マージしただけではクラウドは変わらない。順序を守れば、途中の状態でも既存機能は壊れない。

1. **マイグレーションを適用する**: `npx supabase migration list --linked` で履歴を確認する。`0011`・`0012` がすでに適用済みなら、`0010` は番号が前に戻るため `supabase db push --include-all` が必要（または SQL Editor で `0010` の内容を実行し、履歴を合わせる）。まだなら番号順（`0009` → `0010` → `0011` → `0012`）に適用する。`0010` はテーブル2つと関数2つを追加するだけで、既存のテーブル・関数・行は変えず、他のマイグレーションとの依存もない。
2. **Edge Functions をデプロイする**: `otuge-api`（`/push/*` を追加）と新しい `otuge-push-test`。`OTUGE_PUSH_MODE` が未設定なので、この時点では誰も登録できず、何も送られない。`otuge-dispatch` は内部認証の処理を共通部品に移しただけ（判定は同じ）なので、再デプロイは不要。
   - `0010` より先に `otuge-api` をデプロイすると、`/push/subscriptions*` だけが `503` になる（既存APIは影響なし）。
3. **VAPIDの3項目と `OTUGE_INTERNAL_PUSH_TEST_TOKEN` を登録する**（6章）。まだ `off` のまま。
4. **対象者を限定して有効にする**: `OTUGE_PUSH_LIVE_USER_IDS=<UUID1>,<UUID2>` と `OTUGE_PUSH_TEST_USER_IDS=<UUID1>,<UUID2>` を設定してから、最後に `OTUGE_PUSH_MODE=live`。
5. ログで `[OTUGE_PUSH] config_invalid` と `[otuge-push-test] token_` で始まる行が出ていないことを確かめる（`npx supabase logs --remote=<ref> --service functions --search OTUGE_PUSH --output-format json`）。
6. 実機検証（8章）に合格し、チームで合意してから全体開放（`OTUGE_PUSH_LIVE_USER_IDS=ALL`。テスト対象は増えない）。ただし Phase 1 には自動の通知がないので、全体開放しても届くものはない（Phase 2 の後に意味を持つ）。

## 8. 実機検証の手順

動作保証の対象は **iPhone Safari でホーム画面に追加したWebアプリ** と **Android Chrome**。FEの購読画面とService Worker（`shun-god` が実装）ができてから行う。**テスト送信は自分たちのテスト端末だけに送る。**

準備:

- HTTPSで配信されたFE（Cloudflare Workers）。テスト用のGoogleアカウント。SQL Editorでその `auth.users.id` を調べる（メールアドレスは報告に書かない）。
- 7章の4までを済ませる。

iPhone（iOS 16.4以降、Safari）:

1. Safariでサイトを開き、共有メニューの「ホーム画面に追加」で追加する。
2. ホーム画面のアイコンから開き、Googleでログインし直す（Safariのログイン状態は引き継がれない場合がある）。
3. 画面の「通知を受け取る」をタップし、許可する。
4. SQL Editorで購読ができたことを確認: `SELECT id, split_part(endpoint, '/', 3) AS host, created_at FROM push_subscriptions WHERE user_id = '<UUID>';`（`endpoint` 全体は表示・共有しない）。`host` が `web.push.apple.com` であること。

Android（Chrome）:

1. Chromeでサイトを開いてログインし、「通知を受け取る」をタップして許可する（ホーム画面への追加は任意。追加した場合も確認する）。
2. 同じSQLで `host` が `fcm.googleapis.com` であることを確認する。

テスト送信（開発者のPCから。トークンは画面・履歴に残さない）:

```bash
read -rs PUSH_TEST_TOKEN   # OTUGE_INTERNAL_PUSH_TEST_TOKEN を貼り付けてEnter（表示されない）
FN=https://<ref>.supabase.co/functions/v1/otuge-push-test

# 1) 送信先の確認（dryRun は省略すると true。送らない）
curl -sS -X POST "$FN" -H "Authorization: Bearer $PUSH_TEST_TOKEN" \
  -H "Content-Type: application/json" -d '{"userId":"<UUID>"}'
# → {"mode":"live","dryRun":true,"subscriptionIds":["<購読ID>", ...]}

# 2) 端末をロックしてアプリを閉じてから、1端末だけに送る（dryRun:false と subscriptionId が必須）
curl -sS -X POST "$FN" -H "Authorization: Bearer $PUSH_TEST_TOKEN" \
  -H "Content-Type: application/json" -d '{"userId":"<UUID>","subscriptionId":"<購読ID>","dryRun":false}'
# → {"mode":"live","dryRun":false,"result":{"subscriptionId":"...","outcome":"delivered","status":201,"service":"apple"}}
unset PUSH_TEST_TOKEN
```

| 確認項目 | 合格条件 |
| --- | --- |
| バックグラウンド受信 | ロック画面に「オツゲ / 通知の受信テストです。」が出る |
| タップ後の遷移 | `/fortune` が開き、ログイン中ならHeroを経由せず本人のオツゲ（または公開待ち）が表示される |
| セッション切れ | 本人情報を出さず、再ログインに進む |
| 解除 | 画面でOFFにすると `push_subscriptions` から行が消え、テスト送信が `404 no_subscription` になる |
| 拒否 | 通知を拒否しても登録・閲覧が続けられる |

テスト送信の応答:

| `outcome` | 意味 | 対応 |
| --- | --- | --- |
| `delivered` | Pushサービスが受け付けた（端末への到着は端末で確認） | — |
| `gone` | 404/410。購読が失効している。行は自動で削除済み | 端末で購読し直す |
| `rejected` | 400・403など。403はVAPID鍵の不一致が多い（鍵を作り直した後の古い購読など） | 購読し直す。続く場合はSecretsを確認 |
| `retryable` | 429・5xx・タイムアウト | 少し待って再実行 |
| `expired` | ブラウザが示した有効期限切れ。行は削除済み | 購読し直す |

| エラー | 意味 |
| --- | --- |
| `401 unauthenticated` | トークンなし・不一致。またはトークン未設定・短すぎる・dispatch用トークンやservice roleキーと同じ値（このときログに `[otuge-push-test] token_...` を1回出す）。service roleキーや利用者のJWTでは呼べない |
| `422 invalid_input` | `userId` がUUIDでない、`dryRun:false` なのに `subscriptionId` がない、`title`・`body`・`url`・`endpoint` など許可していない項目がある |
| `403 not_test_user` | その利用者が `OTUGE_PUSH_TEST_USER_IDS` にない（または通常の通知の対象外） |
| `404 no_subscription` | その利用者に購読がない、または `subscriptionId` がその利用者のものでない |
| `409 push_disabled` | `OTUGE_PUSH_MODE` が `off` |
| `503 push_misconfigured` | VAPID設定の不備、または `OTUGE_PUSH_TEST_USER_IDS` が不正（`problems` に理由コード） |

1回の実送信で送るのは1端末だけ。文面・遷移先（`/fortune`）・送信先は固定で、変えられない。

結果（機種・OS・ブラウザ・起動方法・合否）は Issue #9 に記録する。購読URL・鍵・トークンは貼らない。

## 9. 緊急停止

- **最優先**: Secretsの `OTUGE_PUSH_MODE` を削除するか `off` にする。次のリクエストから登録・送信（テスト送信を含む）が0件になる（購読データは残る。解除APIは使える）。
- 特定の人だけ止める: `OTUGE_PUSH_LIVE_USER_IDS`（とテストなら `OTUGE_PUSH_TEST_USER_IDS`）からそのUUIDを外す。
- テスト送信だけ止める: `OTUGE_INTERNAL_PUSH_TEST_TOKEN` を削除する（全リクエストが `401`）。関数ごと消すなら `npx supabase functions delete otuge-push-test --project-ref <ref>`。利用者向けAPIには影響しない。
- 購読データをすべて消す（最終手段、FEで購読し直しになる）: SQL Editorで `DELETE FROM push_subscriptions;`。
- 送信済みの通知は取り消せない。文面に個人情報やオツゲ本文を入れないのはこのため。

## 10. Phase 2 の設計方針

今回は実装しない。日次公開と通知を結び付けるときの方針。

- **送信記録 `push_deliveries`**: `(fortune_slot_id, subscription_id)` を一意にして重複送信を防ぐ。列の案: `status`（`pending / sending / delivered / gone / failed / cancelled`）、`attempts`、`next_attempt_at`、`deadline_at`、`last_status`、`generation`。購読や枠が消えたら行も消す（`ON DELETE CASCADE`）。旧オツゲの回収（`collect_fortune_garbage`）で枠が消えても参照が残らないようにする。
- **予約のタイミング**: 日次枠を `published` にする関数（`run_daily_fortune_maintenance` 内の公開処理）と同じ取引で、その利用者の購読ごとに `push_deliveries` を作る。通常公開（予定時刻）と生成完了時の即時公開の両方が同じ関数を通るようにし、片方だけ通知漏れになるのを防ぐ。**初回枠（`slot_kind = 'initial'`）では作らない**（初回は画面で読めるため）。
- **送信直前の再確認**: Cronの1分ごとの呼び出しで、期限内の `pending` を少数ずつ取り出し、送信直前に「配信中（停止・再開待ちでない）」「配信世代が予約時と同じ」「その枠がまだ最新の公開分」「購読が存在し有効期限内」「`OTUGE_PUSH_MODE`・`OTUGE_PUSH_LIVE_USER_IDS` で許可」を確かめる。満たさなければ `cancelled`。古い公開分の通知は送らない（最新だけ）。
- **再試行**: 公開から30分以内、最大3回。429・5xx・タイムアウトは `next_attempt_at` を延ばして再試行（`Retry-After` があれば従う）。404・410は購読を削除。400・403・413は再試行しない。期限を過ぎたら `failed`。
- **公開を止めない**: 通知の予約・送信の失敗で公開を取り消さない。送信はDBの取引の外で行い、送信処理の例外は記録して終える。
- **一斉送信の分割**: 1回のCron呼び出しで送る件数に上限（例: 50件、並列5）を設け、CPU 2秒・実時間の上限内に収める。残りは次の呼び出しへ。1人最大3端末なので、利用者数×3が上限の目安。
- **文面**: デザイナー決定後に `_shared/push-messages.ts` に追加する。`Topic` を使い、未表示の古い通知を新しい通知で置き換える。
- **既存Cronとの統合**: `otuge-dispatch` のバッチの最後に「通知の送信」段を足す。日次処理の結果とは独立に失敗を数え、`[OTUGE_PUSH]` ログに件数だけを出す。
- **検証**: 模擬時計のpgTAPで「公開前・停止中・再開待ちは0件」「同じ公開の二重予約なし」「世代が変わった予約は取消」、`mock` 送信の結合テストで再試行と404/410の削除を確かめる。

## 11. FE担当（`shun-god`）への引き継ぎ

- **購読の手順**
  1. `GET /push/config` が `available: true` のときだけ通知の設定を表示する（`false` なら案内も出さない。テスト期間中は対象者以外 `false`）。
  2. 利用者のタップで `Notification.requestPermission()` → `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: <publicKeyをbase64urlからUint8Arrayに変換> })`。
  3. `POST /push/subscriptions` に `subscription.toJSON()` をそのまま送る。成功したら `subscriptionId` を保存してONと表示する。
- **エラー時**
  - `409 push_subscription_conflict`: 同じブラウザの購読が別アカウントに登録されている（前の人が解除せずにログアウトした等）。`subscription.unsubscribe()` → もう一度 `subscribe()` → `POST` を1回だけやり直す。新しい購読は別の `endpoint` になる。
  - `409 push_unavailable`: 対象外。OFF表示にして設定を隠す。
  - `422`: 想定外のブラウザ・形式。OFF表示にして、`fieldErrors` のキーだけを記録する（値は記録しない）。
  - `429 push_registration_rate_limited`: 短時間に登録を繰り返した。`Retry-After`（秒）の間はONボタンを押せないようにし、「しばらくしてからお試しください」と表示する。自動で連続再試行しない。
- **端末数**: 1人3端末まで。4台目でONにすると、最後の登録・更新が最も古い端末の購読がサーバーから消える（その端末には届かなくなる）。設定画面に「通知は3台まで。超えると古い端末から解除されます」などの案内を出すかはデザイナーと相談する。消された端末は、次回起動時の照合（下記）でOFF表示になる。
- **起動時の照合**: ブラウザに購読があれば `POST /push/subscriptions/status` で確認する。サーバー側が未登録ならOFFと表示する（自動で再登録しない、#68 の方針）。`config.publicKey` と `subscription.options.applicationServerKey` が違う場合（鍵の作り直し後）は、古い購読を解除してOFFにする。照合は起動ごとに1回までにする（登録APIを毎回呼ぶとレート制限に当たる）。
- **OFF・ログアウト**: `DELETE /push/subscriptions/{subscriptionId}` → `subscription.unsubscribe()`。ログアウト時はセッションを捨てる前に試し、失敗してもログアウトを止めない。`DELETE` は何度送っても同じ応答で、レート制限もないので、通信失敗時は再送してよい。
- **Service Worker**
  - `push` イベントでは**必ず** `showNotification` する（表示しないとSafariが権限を取り消す）。本文は `event.data.json()` の `{ title, body, url }`。知らない項目は無視する。
  - `notificationclick` では、`url` が `/` で始まる同じサイトのパスであることを確かめてから、既存のタブを前面に出すか `clients.openWindow(url)`。テスト通知の `url` は `/fortune`。
  - 個人のGVRM・本文・APIの応答をService Workerにキャッシュしない。
- **動作保証**: iPhone Safari でホーム画面に追加したWebアプリと、Android Chrome。iPhoneはホーム画面から開いたときだけ `PushManager` が使えるので、Safariのタブで開いているときは追加を案内する（`window.matchMedia('(display-mode: standalone)')` などで判定。Draft中の PR #89（未マージ）の追加案内と合わせる）。
- **ローカル開発**: ローカルSupabaseで試すときは、`supabase/functions/.env` などに `OTUGE_PUSH_MODE=mock`、6章の手順で作った**ローカル用**の鍵、`OTUGE_PUSH_LIVE_USER_IDS=<自分のローカルのUUID>` を入れて `functions serve` する。`mock` は通知を実際には送らない。FEのモックモード用に、上の応答例をfixtureにしてよい。

## 12. テストと検証の範囲

| 種類 | ファイル | 内容 |
| --- | --- | --- |
| 単体 | `_shared/push-config_test.ts`・`push-subscription_test.ts`・`push-sender_test.ts`・`internal-auth_test.ts`、`otuge-api/push_test.ts`、`otuge-push-test/input_test.ts`・`handler_test.ts` | 設定の既定値・不正値、通常とテストの許可リストの分離（`ALL` でテスト対象が増えない）、送信先の許可リスト、鍵の検証、本文サイズ、RFC 8291の復号とVAPID署名、HTTPステータスの分類、リダイレクトを追わないこと、3端末の上限と最古の削除、レート制限と解除、内部トークンの認証（未設定・短い・service roleキーやdispatch用トークンとの重複の拒否）、dispatchの判定が変わらないこと、`dryRun` の既定値、実送信の `subscriptionId` 必須と本人確認、通知無効・設定不備で外部送信0件、ログに秘密情報が出ないこと |
| DB（pgTAP） | `supabase/tests/push_subscriptions.test.sql` | 列、RLS、権限、再登録の冪等性、他人の `endpoint` の拒否、所有者の変更禁止、形式のCHECK、上限（既定3）と同じ時刻での削除対象の決定、レート制限（10回・期限・古い行の削除・断った回を記録しない）、利用者削除での削除 |
| 結合 | `supabase/tests/push_smoke.py` | 未認証、CORS（`DELETE` のプリフライト）、登録・再登録・複数端末・状態確認・解除、他人の操作の拒否、対象外の利用者、不正な入力、レート制限（429・`Retry-After`・解除は可能）、6件の並行登録で3件を維持・4件目で最古を削除、Data APIからの直接操作の拒否、テスト送信（専用トークンのみ・テスト対象者のみ・`dryRun` 既定・1端末・本人の購読のみ・固定文面・模擬送信）、dispatch用トークンとの分離、Edge Runtimeのログに購読URL・鍵・秘密鍵・トークンが出ないこと |

未確認（Phase 1 の範囲外または今回禁止されたもの）:

- 実際のApple・Google等への送信と、実機での受信・遷移（8章で行う）。
- クラウドのEdge Runtimeでの動作と処理時間（ローカルのEdge Runtimeでのみ確認）。
- 動作保証の対象外のブラウザ（Firefox・Edge・Samsung Internet など）。許可リストのFCM以外のホスト（Mozilla・WNS）は残しているが検証しない。
