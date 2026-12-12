# 技術調査 — OTUGE Web MVP

機能上の未決事項は[仕様](spec.md)のD-03〜D-13を参照する（D-01・D-02は決定済み）。表の暫定案は設計・模擬試験の前提で、チームの合意や実測結果は確認後に反映する。

## 選定した設計

| 決定 | 理由 | 比較した案 |
| --- | --- | --- |
| React/ViteのSPAをCloudflare Workers Static Assetsで配信し、プレビューはレビュー対象コミットと固定のデプロイURLを記録 | 認証コールバックや深いURLを直接開いても同じSPAに戻せる。PRは架空データで動作確認でき、本番データから切り離せる | フロント用WorkerでAPIを再実装する案はSupabaseとの責務が重なる |
| Google OAuthはSupabase AuthとPKCE。環境ごとにコールバックを許可し、ブラウザに公開用キーだけを置く | Google認証の入口を共通化でき、本人判定をサーバーで行える | プレビュー全体への広い認証許可は使わず、架空データを既定とする |
| 分身はブラウザ内でPLYから変換し、GVRMを本人の非公開Storageへ直接アップロード。中断復帰はTUS | 大きい素材をEdge Functionsで中継する必要がない。Storageの実上限と端末性能は #3 で測る | 単発アップロードは小素材だけなら簡単だが、会場回線で大きいファイルを最初から再送する |
| DBで初回・JST日次枠を一意にし、短い取引で実行権を取得。内部CronとEdge Functionsで処理 | 再試行や並行実行でも確定済みの本文とポーズを保てる。停止と公開は同じ利用者行で直列化できる | 常駐サーバー、Supabase Queuesは後続。DBの一意性だけでは外部APIの重複送信を防げないため、送信有無が不明な試行を自動再送しない |
| 本文確定と描画を分離。静止画は初回・通常ともスマホで成立させる | PCが止まっても公開後に描画でき、画像失敗でも本文を出せる。保存は同じ静止画と本文から作る | PC常時稼働を前提とする案は #11 で判断。GLBは生成済み静止画を使う演出の別検証 |

| 分身の描画（2026-12-10 決定）: CC0素体を使う `shun-god` のGVRM変換で本人のPLYを端末内で変換。ポーズは `otuge-static-pose-v1` の静止ポーズJSONをDBに格納してAPIで渡し、アバターを透過描画してFEの背景と合成（背景は2026-12-12にFE組み込みの抽象背景へ変更。オツゲIDで背景と切り出し位置が決まる）（当初は写真面 21:29、#51 で合成後の写真面を幅77:高さ79に変更）。合成済み画像をチェキ表示とPNG保存に共用 | 本人データを端末から出さずに変換できる。スマホは数KBのJSONだけを受け取り、生FBXの取得・解析が不要。Walking 1種でポーズ再現と透過描画を確認済み | FBXを実行時にスマホへ配信する旧方式（現在のAPIの `render.pose`）。JSON構造の確定、全ポーズ・別人物・実機の確認、派生データの利用条件は未完了 |
参照資料。[CloudflareのSPA配信](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/)・[プレビュー連携](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/)・[Supabase Google認証](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)・[認証リダイレクト](https://supabase.com/docs/guides/auth/redirect-urls)・[Edge Functionsの認証](https://supabase.com/docs/guides/functions/auth)・[定期実行](https://supabase.com/docs/guides/functions/schedule-functions)

素材と競合の参照資料。[Storage権限](https://supabase.com/docs/guides/storage/security/access-control)・[アップロード再開](https://supabase.com/docs/guides/storage/uploads/resumable-uploads)・[ファイル上限](https://supabase.com/docs/guides/storage/uploads/file-limits)・[PostgreSQLの競合処理](https://www.postgresql.org/docs/current/sql-insert.html)・[Three.jsのリソース解放](https://threejs.org/manual/pages/how-to-dispose-of-objects.html)・[Gaussian-VRMの素材利用条件](https://github.com/naruya/gaussian-vrm#license)

## 未決事項に対する設計の扱い

| ID | 設計で使う前提 | 合意・検証 |
| --- | --- | --- |
| D-01 | 1分周期の処理で、公開予定の45分前から30分前までに1回だけ生成を開始。締切を過ぎた未開始枠はその日分を見送る。生成済みで未公開なら予定時刻以降、公開締切まで同じ枠を再確認して公開する | 決定（2026-12-10）: 通常公開は JST 08:00以上22:00未満。22:00以降に未公開の日次分は破棄。初回生成は対象外 |
| D-02 | 停止画面に再開ボタン。公開済み最新分は内部保持し、停止中・再開待ちの閲覧は無効。停止前の公開分は再開後も再表示しない | 決定（2026-12-10） |
| D-03 | MVPは静止状態。演出を試す場合は同じ結果の再閲覧と動き軽減時に静止表示 | 端末間の既読共有は演出採用時に判断。演出詳細はデザイナー |
| D-04 | `gpt-4.1-mini` はDeprecated（2027-01-14終了予定）のため撤回し、OpenAI `gpt-6-luna`（Responses API・`reasoning.effort="none"`・Structured Outputs `json_schema` `strict: true`・`store: false`・APIキーはバックエンドのみ管理）を第一候補とする。他社API比較は優先度を下げ、職業と自己紹介＋ポーズ説明＋原案の最小項目で架空プロフィールによる実API品質・応答時間を先に検証する | #4で `gpt-6-luna` の実API品質・速度・利用枠・送信項目と同意文を確認してから実プロフィールを送る |
| D-05 | 現段階は参照がなくなった素材・結果を回収する。アカウント削除を採用する場合は対象データと端末保存物の扱いを定義 | 追加目標の設計時 |
| D-06 | Android Chrome・iPhone Safariで、同じ許諾済み素材と素材サイズ違いを測る。変換失敗は再選択か対応PCへ。PNGの実保存を機種ごとに確認 | #3、実機、開発用Storage。サイズ上限と対応機種は測定後 |
| D-07 | 30・50・100人の模擬計測を先行。キャッシュの有無、初回登録から閲覧までの区間を記録 | #7、会場回線、端末と予算。99%・p95 15秒を正式要件として扱わない |
| D-08 | Calendarは追加同意を要する別機能。通常生成への接続点は任意入力 | #10で認可、継続・解除、API使用条件と情報保存を確認 |
| D-09 | 通常分も初期設計はスマホ描画。PCワーカーは画像供給だけを追加できる | #11でWindowsの実GPUと30回連続を測定し、公開の30〜60分前に確保できる処理時間と運用負担で採否判断 |
| D-10 | 初回結合は許諾済みポーズ1組で成立。平常時の有効な本文と、タイムアウト・外部障害・設定不備などの失敗を分ける。原案フォールバック時は内部のオツゲ枠に `body_source`（`llm` / `fallback_draft`）と非機密の `llm_error_code`（`configuration` / `upstream_auth` / `rate_limit` / `timeout` / `upstream` / `invalid_output`）を記録し、非機密の構造化アラートログ（`[OTUGE_ALERT] llm_fallback`）とDB集計ビューでAPI設定ミスによる全件原案表示を運営が即座に検知できるようにする | #4と#6。障害として扱う場合だけ原案を無加工で使用。権限不備や同意不足では原案も表示しない。2026-12-10（#15）: #4で模擬検証したチェキ観察文の検査（改行・URL・日時の先頭付与・占い調主語・敬体/推量/過去形・句点なし・4〜55文字の範囲外）をBEへ移植し、該当時は `invalid_output` とする。改善プロンプトの `gpt-6-luna` 実API確認は未実施 |

### 派生検証

- **Cron遅延のMVP案**。公開予定が08:00なら07:15に生成可能となり、07:30ちょうどまで開始できる。07:31に初めて処理できた場合は生成を開始しない。08:00に本文が準備中なら、次の周期で同じ枠の `ready` を確認する。公開時刻を引き直す処理や、取りこぼした前日分の再生成は設けない。初回はこの通常分の締切ルールと独立し、配信可能日と登録条件で実行する。
- GLBは仮素材で2〜3人時を目安に、写真差し替え、演出同期、再閲覧、動き軽減、静止画への切り替えをスマホで測る。受け渡しは[描画契約](contracts/client-render.md)を使う。
- PWAとWeb Pushは必須導線の後。通知は公開の確定後に送り、本人情報を通知ペイロードへ載せない。iPhoneの要件は #9 で実機確認する。[WebKitのWeb Push案内](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)
