# 実OpenAIへの限定接続試験とLLMログ

新しいテスト用アカウント1件だけで、実OpenAI（`gpt-6-luna`）へのリクエストを**原則1回**送り、オツゲ本文が実際のAPIから作られることを確かめる手順です。あわせて、Edge Functionのログ（`[OTUGE_LLM]`）の読み方と、緊急停止の手順をまとめます。

- 作業者: `issy-088`（Supabase の Secrets とデプロイを操作できる人）
- 関連資料: [引き継ぎ資料の「実OpenAIへの接続の段階的な開放」](../specs/002-oracle-web-mvp/implementation-handoff.md#実openaiへの接続の段階的な開放)・[日次オツゲとCron](dispatch-cron.md)
- コード: [fortune-provider.ts](../supabase/functions/otuge-dispatch/fortune-provider.ts)（OpenAIへの依頼）・[generate-for-user.ts](../supabase/functions/otuge-dispatch/generate-for-user.ts)（送信先の判定）・[llm-log.ts](../supabase/functions/otuge-dispatch/llm-log.ts)（ログ）

> **大事な前提**: 許可一覧（`OTUGE_LLM_LIVE_USER_IDS`）は「誰が実OpenAIを使えるか」を絞る機能で、**回数は制限しません**。Cronは毎分動いているので、許可したアカウントは、試験の翌日以降も毎日1回ずつ実OpenAIへ送られます。回数を1回に抑えるのは下の手順（同じ日のうちにmockへ戻す）の役目です。

## 1. 仕組みの要点

| 設定 | 結果 |
| --- | --- |
| `OTUGE_LLM_MODE=mock`（既定） | 全員が模擬LLM。外部送信は0件 |
| `OTUGE_LLM_MODE=live`、`OTUGE_LLM_LIVE_USER_IDS` が未設定・空 | 全員が模擬LLM。外部送信は0件 |
| `OTUGE_LLM_MODE=live`、`OTUGE_LLM_LIVE_USER_IDS=<UUID>` | そのUUIDの利用者だけ実OpenAI。ほかの全員は模擬LLM |
| `OTUGE_LLM_MODE=live`、一覧の値が不正 | 誰にも送らず、原案を公開（`configuration`）。`[OTUGE_ALERT]` が出る |

- どの設定でも、**現在の版（`2026-12-12.v2`）への同意・プロフィール4項目・有効な分身・配信中**の条件がそろわなければ生成も送信もしません（DBで判定）。
- 1つの枠につきOpenAIへの送信は1回だけです。タイムアウトや失敗でも自動で再送はしません（失敗したら原案を公開するか、その日を見送ります）。
- 初回: 登録（プロフィール・同意・分身）がそろった時点で1回。利用者が失敗画面で「再試行」を押すともう1回送ります。
- 日次: 初回が公開された**翌日**から。00:00以降に枠を予約し、公開予定（08:00〜21:55）の45〜30分前に1回送ります。いちばん早い送信は翌日の07:15ごろです。

## 2. ログの読み方（`[OTUGE_LLM]`）

`otuge-dispatch` は、生成のたびに次のJSONを1行ずつ出します。利用者ID・メール・プロフィール・年齢・性別・プロンプト・入力・生成本文・APIキー・応答そのものは**含みません**（許可した項目だけを組み立て、値も決まった候補か数値の範囲だけを通す）。

| 項目 | 内容 |
| --- | --- |
| `event` | `llm_live_attempt`（実OpenAIへ送る**直前**に1行）／`llm_generation`（生成1回につき結果を1行） |
| `slotKind` | `initial`（初回）／`daily`（日次） |
| `route` | `mock`（模擬）／`live`（実OpenAIの対象）／`misconfigured`（許可一覧の設定エラー） |
| `result` | `mock_generated`（模擬で作成）／`live_accepted`（実OpenAIの応答を検証して本文に採用。保存・公開の成功ではない）／`fallback_draft`（原案に切り替え）／`consent_invalid`（送信直前の確認で中止。原因は同意とは限らない） |
| `sent` | 実OpenAIへのHTTPリクエストを始めたか（`true` でも失敗していることはある） |
| `model` | 使ったモデル名（`route` が `mock` のときは出さない）。ログに出すのは登録済みのモデル名（現在は `gpt-6-luna` だけ。`llm-log.ts` の `LOGGABLE_MODELS`）で、それ以外は `unrecognized` と記録する（UUIDや秘密値を誤って設定しても、ログには出ない）。OpenAIへ指定するモデルは設定値のまま |
| `durationMs` | 実OpenAIへの送信開始から応答（または失敗）までのミリ秒。送信したときだけ |
| `errorCode` | 原案に切り替えた理由: `configuration` / `upstream_auth` / `rate_limit` / `timeout` / `upstream` / `invalid_output` |
| `httpStatus` | OpenAIが2xx以外を返したときのHTTPステータス |
| `inputTokens` / `outputTokens` | OpenAIの応答の `usage` にあった場合だけ。推定値は入れない |

出力例（架空の試験での値）:

```text
{"tag":"[OTUGE_LLM]","event":"llm_live_attempt","slotKind":"initial","route":"live","model":"gpt-6-luna"}
{"tag":"[OTUGE_LLM]","event":"llm_generation","slotKind":"initial","route":"live","result":"live_accepted","model":"gpt-6-luna","sent":true,"durationMs":1840,"inputTokens":812,"outputTokens":23}
```

### 結果の見分け方

| 状況 | ログ |
| --- | --- |
| 模擬LLMで作った | `llm_generation`・`route:"mock"`・`result:"mock_generated"`・`sent:false`。`llm_live_attempt` はない |
| 実OpenAIへの送信を試みた | `llm_live_attempt` が1行 |
| 実OpenAIの応答を採用した（成功） | `llm_generation`・`route:"live"`・`result:"live_accepted"`・`sent:true` |
| 実OpenAIへの送信が失敗した | `result:"fallback_draft"`・`sent:true`・`errorCode` が `timeout` / `upstream` / `upstream_auth` / `rate_limit`（`httpStatus` があればHTTPエラー） |
| 応答は届いたが検証で不採用 | `result:"fallback_draft"`・`sent:true`・`errorCode:"invalid_output"`（トークン数は記録される） |
| 設定エラー（送っていない） | `result:"fallback_draft"`・`sent:false`・`errorCode:"configuration"`。`route:"misconfigured"` は許可一覧の誤り、`route:"live"` はAPIキー未設定 |
| 送信直前の確認で中止（同意の無効・配信停止・期限切れなど） | `result:"consent_invalid"`・`sent:false`（`route` は「条件を満たしていれば使われた経路」の参考） |

### ログで分かること・分からないこと

- **`llm_live_attempt` は「送信を試みた」記録で、OpenAIに届いた回数の完全な証明ではありません。** 送信の直前に出すため、通信の失敗や処理の中断で届かなかった場合も1件と数えます（少なく数えることはありません）。届いた回数は「4. 確認」のOpenAIの利用記録と照らし合わせます。
- **`live_accepted` は「応答を検証して本文として採用した」ところまでです。** DBへの保存と公開が成功したことは表しません。保存・公開はその後にDBが判定し、停止や同意の変更があれば公開しません。公開されたかは「4. 確認」のSQL（`status = 'published'`）で必ず確かめます。
- **原案フォールバック（`fallback_draft`）でも公開は成功します。** 画面に本文が出ても、それが実OpenAIの本文とは限りません。成功の条件は「ログが `live_accepted`」かつ「DBが `published`・`body_source = 'llm'`・`llm_error_code IS NULL`」の両方です。
- **生成が止まる原因は、同意の無効だけではありません。** 送信直前の確認（`*_fortune_can_generate`）は、同意のほかに配信の停止・実行トークン・配信世代・実行期限も見ます。どれで止まっても、ログは同じ `consent_invalid` です。ログだけで原因を同意と決めつけず、DBの状態（配信状態・枠の状態）と合わせて判断します。
- 従来の `[OTUGE_ALERT]`（`console.error`）はそのまま残ります。役割は「運営が対応すべき異常」（原案への切り替え、許可一覧の誤り）。`[OTUGE_LLM]`（`console.log`）は「どの経路を通ったか」の記録です。失敗時は両方が出ます。
- 毎分のCronで生成対象がいないときは、`[OTUGE_LLM]` は1行も出ません。行が出るのは生成した回数ぶんだけです（初回は登録時、日次は1人1日1回）。

**このログは、この変更を含む `otuge-dispatch` をデプロイした後から出ます。** 2026-12-12時点のクラウド（`otuge-dispatch` v4）には入っていません。

## 3. 試験の手順

### 3-0. 事前準備（試験日より前でよい）

1. この変更を含む `otuge-dispatch` をクラウドへデプロイする（`otuge-api` は変更なし）。デプロイ元のコミットが、クラウドに適用済みのマイグレーションと合っていることを確かめる（[日次オツゲとCron](dispatch-cron.md#3-クラウドへの手動反映issy-088)の手順1）。
2. デプロイ後、既存利用者の日次生成の時刻を過ぎてから、Supabase Dashboard → Edge Functions → `otuge-dispatch` → Logs で `[OTUGE_LLM]` を検索し、`"route":"mock"` の行が出ていることを確認する（ログが動いていることと、まだmockであることの確認）。
3. OpenAI の管理画面で、**この試験専用のプロジェクトと、そのプロジェクト専用のAPIキー**を用意する（ほかの用途のキーは使わない）。可能なら利用上限（予算）を低く設定し、キーの権限を必要最小限にする。専用にしておくと、利用記録の件数がそのままこの試験の送信回数になる。
4. Secretsの名前だけを確認する（値は表示されない）。リポジトリ直下で:

   ```bash
   npx supabase secrets list --project-ref <project-ref>
   ```

   `OTUGE_OPENAI_MODEL` が**ない**こと（あるとモデル名が上書きされる。ログの `model` でも確認できる）、`OTUGE_LLM_MODE` があれば値が `mock` のままであることを確かめる。
5. 試験用の新しいGoogleアカウントを用意する（既存の利用者や個人のアカウントは使わない）。

### 3-1. 試験日の時間帯

- **日中（JST 09:00〜20:00ごろ）に始め、同じ日のうちに終える。** 日付をまたいでliveのままだと、翌日07:15以降にテストアカウントの日次分が実OpenAIへ送られる。
- 試験中も既存利用者は模擬LLMのまま（許可一覧に入っていないため）。Cronを止める必要はない。

### 3-2. テストアカウントでログインし、UUIDを確認する（初回生成の前に）

初回生成は「プロフィール・同意・分身」の3つがそろった瞬間に始まります。**ログインだけして、登録画面では何も保存しないで止める。**

1. スマホ（またはブラウザ）で開発用URLを開き、試験用のGoogleアカウントでログインする。プロフィール登録画面が出たら、**入力・保存しないで**そのままにする。
2. Supabase Dashboard → Authentication → Users で、試験用アカウントのメールアドレスを検索し、User UID（`xxxxxxxx-xxxx-...` の形）をコピーする。
   - SQL Editorで確認する場合: `select id, created_at from auth.users order by created_at desc limit 3;`（直前に作ったアカウントが先頭）。
   - UUIDやメールアドレスはチャット・Issue・PRに貼らない。この後の手順でSupabaseの画面に入力するだけにする。
3. まだ初回が始まっていないことを確かめる（SQL Editor。`<UUID>` を置き換える）:

   ```sql
   select count(*) from public.fortune_slots where user_id = '<UUID>';
   ```

   `0` ならよい。

### 3-3. Secretsを登録する（順序を守る）

**APIキー → 許可一覧 → 最後に `live`** の順で設定します。途中のどの段階でも、ほかの利用者が実OpenAIへ送られることはありません。

1. **`OPENAI_API_KEY`**: Supabase Dashboard → Edge Functions → Secrets（Project Settings 内の Edge Functions の Secrets 画面）で、名前 `OPENAI_API_KEY`、値にOpenAIで発行したキーを貼って保存する。
   - **ブラウザの画面で入力するのがいちばん安全**（シェルの履歴やチャットに残らない）。
   - キーをチャット・Issue・PR・メモに貼らない。AIエージェント（Claude Code など）の会話の中でコマンドとして実行しない（`! コマンド` で実行すると出力が会話に残る）。
   - どうしても端末で設定する場合は、履歴に残らないように入力を隠して一時ファイル経由にする:

     ```bash
     # リポジトリ直下（supabase link 済み）で実行。キーは画面に表示されない
     umask 077; read -rs -p 'OpenAI API key: ' K; echo
     printf 'OPENAI_API_KEY=%s\n' "$K" > /tmp/otuge-openai.env; unset K
     npx supabase secrets set --env-file /tmp/otuge-openai.env --project-ref <project-ref>
     shred -u /tmp/otuge-openai.env 2>/dev/null || rm -f /tmp/otuge-openai.env
     ```

2. **`OTUGE_LLM_LIVE_USER_IDS`**: 同じ画面で、値に3-2のUUIDを**1つだけ**入れて保存する（`ALL` は使わない）。
3. **`OTUGE_LLM_MODE`**: 値を `live` にして保存する。
4. `npx supabase secrets list --project-ref <project-ref>` で、3つの名前が並ぶことを確認する（値は表示されない）。

Secretsの変更が、動いているEdge Functionにいつ反映されるかは、この資料の作成時点では確かめていません。次の手順のログの `route` が `live` になっていれば反映済みです（`mock` のままなら原案ではなく模擬本文が出るだけで、外部送信は起きない）。

### 3-4. テストアカウントで登録を完了する（ここで1回送られる）

1. 3-2の画面に戻り、架空のプロフィール（職業・あなたについて・性別・生年月日）を入れ、同意して保存する。分身を登録する。
   - 「あなたについて」などの自由記述欄には、実在の人物名・住所・連絡先などの個人情報を書かない（入力した文がそのままOpenAIへ送られる）。
2. 3つがそろうと初回生成が始まり、OpenAIへ1回送られる。オツゲ画面に本文が出るまで待つ（タイムアウトは8秒）。
3. **失敗画面になっても「再試行」は押さない**（押すともう1回送られる）。まず「4. 確認」で原因を見る。

### 3-5. すぐにmockへ戻す

確認に必要な結果が出たら、その場で戻します（確認作業はmockに戻した後でもできる）。

1. `OTUGE_LLM_MODE` を `mock` にする（これだけで、次の実行から誰にも送らない）。
2. `OTUGE_LLM_LIVE_USER_IDS` を削除する。
3. `OPENAI_API_KEY` は、次の試験まで使わないなら削除する（`mock` の間は読まれない）。
4. テストアカウントの登録情報変更画面で、配信を「停止」にしておく（以後の日次分の生成も止まる。二重の安全策）。

## 4. 確認（ログ・DB・OpenAIの利用記録）

確認は3つの独立した記録で行います。どれにも本人の情報や本文を貼らずに済みます。

1. **Edge Functionのログ**（Supabase Dashboard → Edge Functions → `otuge-dispatch` → Logs、試験の時間帯に絞る）
   - `llm_live_attempt` で検索して**1件だけ**であること（＝実OpenAIへの送信は1回）。
   - `llm_generation` の該当行が `"route":"live"`・`"result":"live_accepted"`・`"sent":true` で、`inputTokens`・`outputTokens` があること。
   - `[OTUGE_ALERT]` が出ていないこと。
   - 試験の時間帯に、ほかの `"route":"live"` の行がないこと（許可一覧が1人なので、liveの行はすべてテストアカウントのもの）。
2. **DB**（SQL Editor。UUIDは画面内だけで使う）

   ```sql
   select status, body_source, llm_error_code, target_at
   from public.fortune_slots
   where user_id = '<UUID>' and slot_kind = 'initial';
   ```

   `published`・`llm`・`NULL` なら成功。スマホのオツゲ画面に `M月D日 HH:MM、本文` が出ていることも見る。
3. **OpenAIの利用記録**（OpenAIの管理画面のUsage。試験用のプロジェクト・キー・モデル `gpt-6-luna` で絞る）
   - 試験の時間帯のリクエストが1件であること。トークン数がログの `inputTokens` / `outputTokens` と合うこと（集計の反映には時間がかかることがある）。
   - 依頼は `store: false`（応答をOpenAI側のログや会話の履歴として保存しない指定）で送っている。ただし、これでOpenAI側のあらゆる保持がなくなるわけではない（不正利用の監視などのための保持は、OpenAIのデータ利用方針による）。利用記録（回数・トークン数）も残る。

### 失敗したとき

| ログ／DB | 意味と対処 |
| --- | --- |
| `fallback_draft`・`errorCode:"configuration"`・`sent:false`・`route:"live"` | APIキーが読めていない。Secretsの名前 `OPENAI_API_KEY` を確認 |
| `route:"misconfigured"` | 許可一覧の書式の誤り（UUID以外、空の要素など）。送信はしていない |
| `route:"mock"`（テストアカウントなのに） | UUIDの貼り間違い、または `OTUGE_LLM_MODE` が `live` になっていない（反映前を含む） |
| `errorCode:"upstream_auth"`（`httpStatus` 401/403） | キーが無効か権限不足。OpenAI側で確認 |
| `errorCode:"rate_limit"`（429） | 上限や残高。OpenAI側で確認 |
| `errorCode:"timeout"` | 8秒以内に応答がなかった |
| `errorCode:"invalid_output"` | 応答は届いたが、本文の形式チェックで不採用。原案を公開済み |
| `consent_invalid` | 送信直前の確認で止まった。同意のほか、配信停止・実行期限切れ・配信世代の変化でも同じ表示になるので、DBの状態を見て原因を判断する |
| 画面に本文が出たのに `fallback_draft` | 原案での公開。公開は成功しているが、実OpenAIの本文ではない |

原案（`fallback_draft`）で公開された初回はやり直せません。もう一度試す場合は、別の新しいテストアカウントで3-2からやり直します（リクエストはもう1回増える）。

## 5. 緊急停止

| 優先 | 操作 | 効果 |
| --- | --- | --- |
| 1 | Secretsの `OTUGE_LLM_MODE` を `mock` にする（または削除する） | 次の実行から外部送信0件。許可一覧の値は関係なくなる |
| 2 | `OTUGE_LLM_LIVE_USER_IDS` を削除する | 全員が模擬LLM |
| 3 | キーの漏えいが疑われる場合: OpenAIの管理画面でキーを無効にし、`OPENAI_API_KEY` を削除する | 送っても認証で失敗する（原案を公開） |
| 最後の手段 | [4_disable.sql](../supabase/ops/dispatch-cron/4_disable.sql) でCronを止める | 全員の日次の予約・生成・公開が止まる。必要がない限り使わない |

戻した後は、ログで新しい `llm_generation` の行が `"route":"mock"` になっていることを確かめます。

## 付録A. OpenAIへ送る内容（2026-12-12時点のコード）

| 項目 | 値 |
| --- | --- |
| 送信先 | `POST https://api.openai.com/v1/responses`（ヘッダーは `authorization` と `content-type` だけ） |
| モデル | `gpt-6-luna`（`OTUGE_OPENAI_MODEL` があればその値） |
| reasoning | `{ "effort": "none" }` |
| 出力形式 | Structured Outputs（`json_schema`、`strict: true`、`{"fortune": string}` だけ） |
| 出力の上限 | `max_output_tokens: 256` |
| 保存 | `store: false` |
| タイムアウト | 初回8秒・日次15秒 |
| 再試行 | なし（失敗は原案。日次は実行期限切れでも再送しない。初回は利用者の「再試行」でだけ再送） |
| 指示文 | [fortune-provider.ts](../supabase/functions/otuge-dispatch/fortune-provider.ts) の `FORTUNE_INSTRUCTIONS` |

架空のプロフィールでの `input`（実際は1行のJSON文字列として送る）:

```json
{
  "targetDate": "2026-12-14",
  "targetTime": "18:05",
  "occupation": "架空の灯台守",
  "about": "週末は架空の島で凧を揚げている",
  "gender": "女性",
  "age": 41,
  "poseDescription": "両手で胸の前に四角を作り、少し首をかしげる",
  "draftBody": "窓辺で空を見上げて、雲の形を数えている。"
}
```

- `gender` は「回答しない」のときは入らない。`age` は生年月日から求めた、予言対象日時点の満年齢（DBで計算。生年月日そのものはEdge Functionにも渡らない）。
- 送らないもの: 生年月日、メールアドレス、Googleアカウントの情報、利用者ID（UUID）、分身（GVRM・PLY）、Storageのパスや署名URL、内部トークン。依頼に `user` や `metadata` の項目も付けない。
- 同意画面の「送信するあなたの情報」（職業・あなたについて・性別・年齢）と「あわせて送る情報」（ポーズの説明・予言の原案・予言の対象日時）に一致する。
- 「職業」「あなたについて」は利用者の自由記述で、書かれた文がそのまま送られる。利用者が自分で氏名・連絡先などを書いた場合、それもOpenAIへ届く（アプリ側では検出・除去していない）。
