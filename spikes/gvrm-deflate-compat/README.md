# GVRM DEFLATE 互換性の検証（#54・PR #58）

PR #58 の実際の保存処理 `GVRM.save()` で、合成PLYと同梱のCC0素体からGVRMを作り、BEの検証処理に通すための検証コード。本人のPLY・GVRM・写真は使わない。生成したGVRMはGitに含めない。

## 使い方

1. PR #58（または `integration/mvp`）の `frontend/` で `npm ci --ignore-scripts` を実行し、`npx vite --port 5199 --strictPort --host 127.0.0.1` で開発サーバーを起動する。
2. このフォルダーで `npm i --no-save --ignore-scripts playwright-core@1.57.0` を実行する。Chromiumの場所は環境変数 `CHROME_PATH` で指定できる。
3. GVRMを生成する（引数: 開発サーバーのURL、出力先、名前、点の数、`1`=軽量版DEFLATE・`0`=STORE、非表示にする点の割合）。

   ```sh
   node make-gvrm.mjs http://127.0.0.1:5199 /tmp/gvrm-fixtures pr58-deflate-200k 200000 1
   ZERO_SH=1 node make-gvrm.mjs http://127.0.0.1:5199 /tmp/gvrm-fixtures pr58-deflate-zsh-400k 400000 1
   ```

   登録時と同じ `download=false`（`generateInternalStream` と `streamFiles`）の経路で保存する。`ZERO_SH=1` は球面調和係数を0にして、最も圧縮が効く点群を作る。
4. BEの検証処理に通す（リポジトリ直下から）: `npx deno run --allow-read spikes/gvrm-deflate-compat/validate-files.ts /tmp/gvrm-fixtures/*.gvrm`。結果・Range取得の回数とバイト数・所要時間・RSSの増分を1行ずつ表示する。
5. HTTP経由で確かめるには、隔離したローカルSupabaseで `OTUGE_GVRM_FIXTURE_DIR=/tmp/gvrm-fixtures python3 supabase/tests/avatar_gvrm_smoke.py` を実行する。

## 2026-12-12 の結果（開発者のWSL2、ローカルEdge Runtime v1.81）

| GVRM | 圧縮後 | 展開後 | 確定APIの検証時間 | 結果 |
| --- | --- | --- | --- | --- |
| 旧FE（`integration/mvp`）STORE、5万点 | 35.6 MB | 35.6 MB | 361 ms | 登録 |
| PR #58 STORE（`compactGvrm: false`）、5万点 | 20.6 MB | 20.6 MB | 226 ms | 登録 |
| PR #58 DEFLATE、5万点 | 12.6 MB | 19.1 MB | 291 ms | 登録 |
| PR #58 DEFLATE、20万点 | 47.4 MB | 62.4 MB | 961 ms | 登録 |
| PR #58 DEFLATE、40万点（球面調和係数0） | 33.0 MB | 120.1 MB | 754 ms | 登録 |
| PR #58 DEFLATE、24万点 | 56.6 MB | 73.8 MB | — | 予約時に拒否（50 MiB超） |

点群は乱数による合成データで、実際のスキャンの圧縮率とは異なる。
