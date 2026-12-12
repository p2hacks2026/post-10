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
4. BEの検証処理に通す（リポジトリ直下から）: `npx deno run --allow-read --allow-env spikes/gvrm-deflate-compat/validate-files.ts /tmp/gvrm-fixtures/*.gvrm`。結果、Range取得の回数とバイト数、経過時間、プロセスのCPU時間（全スレッドの合計。ワーカー単体より大きめに出る）、JSヒープの増分を1行ずつ表示する。
5. HTTP経由で確かめるには、隔離したローカルSupabaseで `OTUGE_GVRM_FIXTURE_DIR=/tmp/gvrm-fixtures python3 supabase/tests/avatar_gvrm_smoke.py` を実行する。

## 2026-12-12 の結果（開発者のWSL2、ローカルEdge Runtime v1.81）

| GVRM | 圧縮後 | 展開後 | 確定APIの経過時間 | ワーカーのCPU時間 | 結果 |
| --- | --- | --- | --- | --- | --- |
| 旧FE（`integration/mvp`）STORE、5万点 | 35.6 MB | 35.6 MB | 361〜390 ms | 100 ms未満 | 登録 |
| PR #58 STORE（`compactGvrm: false`）、5万点 | 20.6 MB | 20.6 MB | 226〜260 ms | — | 登録 |
| PR #58 DEFLATE、5万点 | 12.6 MB | 19.1 MB | 291〜390 ms | 100〜150 ms | 登録 |
| PR #58 DEFLATE、20万点 | 47.4 MB | 62.4 MB | 961〜990 ms | 200〜300 ms | 登録 |
| PR #58 DEFLATE、40万点（球面調和係数0） | 33.0 MB | 120.1 MB | 754〜840 ms | 300〜350 ms | 登録 |
| 合成の上限近く（乱数20%・0が80%のPLY、`python3` で作成） | 49.5 MiB | 194 MiB | 1.21 s | 450〜500 ms | 登録 |
| PR #58 DEFLATE、24万点 | 56.6 MB | 73.8 MB | — | — | 予約時に拒否（50 MiB超） |

- ワーカーのCPU時間は、Edge Runtimeのイメージを直接起動し、要求ごとに新しいワーカーを `cpuTimeHardLimitMs` を変えて作り、完了するか（200）打ち切られるか（546）で幅を求めた。ワーカーの起動を含む。
- ローカルの `supabase functions serve` もワーカーにCPU 1秒（ソフト）・2秒（ハード）・メモリ256 MBの上限を設けている。ただし、1つのワーカーを複数の要求で使い回すため、CPU時間が要求をまたいで積算される。
- ヒープの増分は、検証中のワーカー内で `Deno.memoryUsage()` を2 ms間隔で測った最大値で、どのケースも1.1 MiB以下だった。ワーカー内では `process.cpuUsage()` は未実装（0を返す）。
- 点群は乱数による合成データで、実際のスキャンの圧縮率とは異なる。
