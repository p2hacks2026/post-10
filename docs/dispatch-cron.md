# 日次オツゲと定期実行（Cron）の運用

通常（毎日）のオツゲの予約・生成・公開・破棄・回収は、`otuge-dispatch` を `userId` なしで1分ごとに呼ぶと進みます。この文書は、何時に何が起きるかと、クラウドでCronを有効化・停止・確認する手順をまとめます。仕様の正本は [spec.md](../specs/002-oracle-web-mvp/spec.md)（FR-005、D-01、D-02）です。

| 項目 | 場所 |
| --- | --- |
| DBの処理（時刻の規則・重複防止・回収） | [supabase/migrations/0007_daily_fortune_schedule.sql](../supabase/migrations/0007_daily_fortune_schedule.sql) |
| 呼び出し順（Edge Function） | [supabase/functions/otuge-dispatch/schedule.ts](../supabase/functions/otuge-dispatch/schedule.ts)・[index.ts](../supabase/functions/otuge-dispatch/index.ts) |
| Cron の有効化・確認・停止SQL | [supabase/ops/dispatch-cron/](../supabase/ops/dispatch-cron/) |
| テスト | [schedule.test.sql](../supabase/tests/schedule.test.sql)（DB・模擬時計）・[schedule_smoke.py](../supabase/tests/schedule_smoke.py)（HTTP・模擬時計・模擬LLM）・[schedule_test.ts](../supabase/functions/otuge-dispatch/schedule_test.ts)（呼び出し順） |

## 1. 時刻の規則（すべて日本時間）

公開日を D とします。対象日は D の翌日です。

| 規則 | 内容 |
| --- | --- |
| 予約 | D の 00:00 以降の最初の実行で、利用者ごとに D の枠を1つだけ作る。入力（プロフィール・分身・ポーズ）はまだ固定しない |
| 公開予定時刻 | 08:00〜21:55 の5分刻みから抽選（22:00 未満）。予約時点から45分以上先の時刻だけが候補。Cron が止まっていて 21:10:30 を過ぎてから予約する場合はその日は見送る |
| 生成開始 | 公開予定の45分前から、30分前の「分」の終わりまで（例: 18:00 公開 → 17:15:00〜17:30:59）。この時点のプロフィール・有効な分身・同意で入力を固定する |
| 公開 | 本文が確定していて、公開予定時刻以降、22:00 未満の最初の実行で公開する。本文の確定が公開予定より遅れた場合は確定と同時に公開する。公開の瞬間にも同意を確認し、同意が現在の版（config.ts の v2）でない、または本文を生成した時の同意の版と違う場合は公開せず、本文と入力を破棄する（前回の結果はそのまま、再送しない） |
| 破棄 | 生成開始の締切を過ぎた未開始の枠、22:00 以降の未公開の枠、日付が変わった未公開の枠、失敗した枠、実行期限（120秒）が切れた生成中の枠。翌日へ持ち越さず、同じ日に作り直さない |
| 初回 | 初回生成はこの時間制限の対象外（従来どおり）。初回成功日には通常枠を作らない（翌日から） |
| 停止・再開 | 停止中・再開待ちの日は予約・生成・公開しない。停止すると未公開の通常枠は削除され、生成中の古い結果は確定できない。再開日には新しい結果が公開されるまで `GET /fortunes/latest` は `waiting` |
| 生成対象の選び方 | 1回に生成する人数には上限（20人）がある。上限を当てはめる前に、同意の版・プロフィールの4項目・有効な分身がそろっている人だけに絞るので、条件を満たさない人が先頭を占めて他の人が間に合わなくなることはない。生成開始時（取得時）と外部送信の直前にも改めて確認する。同意し直した人は、生成開始の時間帯の中なら次の実行で生成される |
| 重複起動 | 同じ時刻に Cron が2回動いても、予約は1件、生成（外部送信）は1回、公開は1回（利用者の行ロック・実行トークン・配信世代で判定） |
| 外部送信の再送 | 実行期限が切れた生成や失敗した生成を、同じ入力で自動的に外部へ再送しない。その日の分は見送る |

### 例1: 公開予定 18:00 の普通の日

| 時刻 | 起きること |
| --- | --- |
| 00:01 | D の枠を予約（公開 18:00、生成開始 17:15 と決まる） |
| 17:14 | 何もしない（生成開始前） |
| 17:15 | 生成開始。この時点のプロフィールで入力を固定し、LLMを1回呼ぶ。本文が確定して「公開待ち」 |
| 17:20 にプロフィール編集 | 今日の本文には反映しない（翌日の生成から反映） |
| 17:30 に同意が無効になった場合（版の更新など） | 18:00 に公開しない。今日の本文と入力を破棄し、`GET /fortunes/latest` は前回の結果のまま |
| 17:59 | まだ見えない（`GET /fortunes/latest` は前回の結果のまま） |
| 18:00 | 公開。最新の結果が切り替わり、前の結果の行・画像と、どこからも使われなくなった旧分身を回収する |

### 例2: 22時の締切（公開予定 21:55）

| 時刻 | 起きること |
| --- | --- |
| 21:10〜21:25 | 生成開始できる。21:26 以降に初めて処理できた場合はその日は見送り（枠を破棄） |
| 21:25 に生成開始、21:26 に本文確定 | 「公開待ち」。本文は生成開始から120秒（実行期限）以内に確定しないと破棄 |
| Cron が遅れて 21:59:59 に動く | 公開（22:00 未満） |
| Cron が 22:00 まで動かない | 22:00 の実行で破棄（公開しない） |
| 本文の確定が 22:00 以降になった（試験で実行期限を延ばした場合） | 公開せず失敗として破棄（再送しない） |

### 例3: 初回成功日と翌日

| 時刻 | 起きること |
| --- | --- |
| 12/11 20:00 | 初回のオツゲが公開される（初回は時間制限なし） |
| 12/11 中 | 通常枠は作らない |
| 12/12 00:01 | 12/12 の通常枠を予約。以後は例1と同じ |

### 例4: 生成中に停止 → 翌日再開

| 時刻 | 起きること |
| --- | --- |
| 12/12 17:15 | 生成開始 |
| 12/12 17:16 | 利用者が停止。未公開の通常枠を削除し、配信世代を進める。LLMから遅れて届いた本文は確定・公開されない |
| 12/12 19:00 | 利用者が再開を選ぶ（再開日は 12/13）。12/12 は再開待ちで予約しない。画面は「停止中」 |
| 12/13 00:01 | 12/13 の枠を新しい世代で予約。画面は `waiting`（停止前の結果は再表示しない） |
| 12/13 の公開予定時刻 | 新しい結果を公開して表示 |

### 例5: 初回枠の回収（従来の動作を維持）

| 状況 | 起きること |
| --- | --- |
| 登録完了時の即時呼び出しが届かず、初回枠が `scheduled` のまま | 次の Cron 実行で生成・公開 |
| 停止中の初回枠で、再開日を迎えた | Cron が登録条件を確認して同じ初回枠を `scheduled` に戻し、同じ実行で生成 |
| 初回の生成中に実行期限が切れた | Cron は再送しない。利用者の「再試行」（`POST /initial/retry`）でだけ再実行 |

## 2. Cron の1回分の処理

`otuge-dispatch` を `userId` なしで呼ぶと、次の順で処理します。どれかが失敗しても残りは実行し、応答の `errors` に数えます（HTTP 503）。

1. 再開日を迎えた初回枠の復帰（`resume_due_initial_fortune_slots`、0004）
2. `scheduled` の初回枠の生成・公開（0002・0003）
3. 公開予定を迎えた通常枠の公開 → 締切を過ぎた通常枠の破棄 → 今日の通常枠の予約（`run_daily_fortune_maintenance`）
4. 生成開始の時間帯に入った通常枠の生成（`claim_daily_fortune_slot` → `daily_fortune_can_generate` → LLM → `complete_daily_fortune_slot`）
5. 置き換えた結果・参照のない分身・24時間以上放置されたアップロードの回収（`collect_fortune_garbage`）と、Storage のファイル削除（削除待ちキュー `otuge_storage_deletions` を Storage API で削除）

応答の例（本人の情報は含まない）:

```json
{ "published": 0, "errors": 0, "daily": { "maintenance": { "published": 3, "discarded": 0, "reserved": 0 }, "generated": 2, "publishedOnComplete": 0, "collectedUsers": 3, "removedFiles": 3, "errors": 0 } }
```

保持するもの: 現在の分身、最新の公開結果（停止で隠れている結果も含む）、まだ処理中・停止中の枠が使う分身。Storage の削除は、DBのどの行も参照していないキーだけを対象にします。

## 3. クラウドへの手動反映（`issy-088`）

マージしただけではクラウドは変わりません。次の順で行います。Cron の有効化は最後に、確認が済んでから行います。

1. **リモートの適用履歴を確認する**: リポジトリ直下（`supabase link` 済み）で `npx supabase migration list --linked` を実行し、`Remote` 列に何番まで入っているかを見る。記録上は 2026-12-11 の PR #44 反映時に `0001`〜`0005` が適用済み。記録と違う場合はこの結果を正とし、抜けている番号から順に適用する。
2. **マイグレーション**: 未適用のものを番号順に適用する（通常は `0006_profile_llm_consent.sql` → `0007_daily_fortune_schedule.sql`。`supabase db push` か SQL Editor）。適用済みのファイルは変更しない。`0007` は関数と内部用の表 `otuge_storage_deletions` を追加するだけで、既存の行は変更しない。
   - 確認: もう一度 `npx supabase migration list --linked` で `Remote` に `0007` まで並ぶこと。`select count(*) from public.otuge_storage_deletions;` が 0 を返すこと。
3. **Edge Functions**: リポジトリ直下で `npx supabase functions deploy otuge-api --project-ref <project-ref>` と `npx supabase functions deploy otuge-dispatch --project-ref <project-ref>`。`0006` を適用した場合は、同意の版がコード側にあるため **適用直後に両方を再デプロイする**（`0006` の手順）。`0007` だけなら `otuge-dispatch` だけでよい。
4. **Secrets**:
   - Edge Functions の Secret `OTUGE_INTERNAL_DISPATCH_TOKEN` が設定済みか確認する: `npx supabase secrets list --project-ref <project-ref>`（名前だけが表示される）。未設定なら `openssl rand -hex 32` で作った値を `npx supabase secrets set OTUGE_INTERNAL_DISPATCH_TOKEN=<値> --project-ref <project-ref>` で設定する。値はチャットやIssueに貼らない。
   - **`OTUGE_DISPATCH_TEST_CLOCK` はクラウドに設定しない**（模擬時計はローカル試験専用）。
   - SQL Editor で [1_vault_secrets.sql](../supabase/ops/dispatch-cron/1_vault_secrets.sql) の `<...>` を置き換えて実行し、URL とトークンを Vault に登録する。
5. **手動で1回呼ぶ**（Cron 有効化前の確認）: 手元の端末で

   ```bash
   curl -sS -X POST "https://<project-ref>.supabase.co/functions/v1/otuge-dispatch" \
     -H "Authorization: Bearer $OTUGE_INTERNAL_DISPATCH_TOKEN" -H "Content-Type: application/json" -d '{}'
   ```

   `{"published":0,"errors":0,"daily":{...}}` のような応答（HTTP 200）なら成功。続けて `-d '{"now":"2026-12-13T08:00:00+09:00"}'` で呼び、**422** が返ること（クラウドで模擬時計が無効なこと）を確認する。
6. **Cron 有効化**: [2_enable.sql](../supabase/ops/dispatch-cron/2_enable.sql) を SQL Editor で実行する。
7. **動作確認**: 2〜3分後に [3_check.sql](../supabase/ops/dispatch-cron/3_check.sql) を実行し、`net._http_response` に 200 が並ぶことを確認する。翌日以降は `3_check.sql` の 5. の公開時刻の遅れ（1〜2分以内）も確認する。
8. **停止**: [4_disable.sql](../supabase/ops/dispatch-cron/4_disable.sql)（一時停止、または削除）。

注意:

- 実 OpenAI を呼ぶのは、`OTUGE_LLM_MODE=live` かつ `OTUGE_LLM_LIVE_USER_IDS` に含まれる利用者（`ALL` なら生成条件を満たす全員）の通常枠だけ（1枠につき1回）。初回と同じ判定（`generateFortuneForUser`）で、リストが未設定・不正なら誰にも送らない。旧版の同意やプロフィール不足の利用者は取得の段階で止まり、送信されない。現在のクラウドは `mock`。
- 有効化した日は、その時点から45分以上先の時刻で公開予定を抽選する（21:10 を過ぎて初めて有効化した日は、通常枠はなし）。
- 1回の実行が1分を超えて次の実行と重なっても、DB の行ロックで二重の生成・公開は起きない。
