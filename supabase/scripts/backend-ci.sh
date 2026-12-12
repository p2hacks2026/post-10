#!/usr/bin/env bash
# オツゲ BE CI の各工程を、GitHub Actions とローカルで同じ手順で実行する補助スクリプト。
#
# 使い方（リポジトリ直下で実行）:
#   bash supabase/scripts/backend-ci.sh <工程>
#
# 工程:
#   typecheck  supabase/functions 配下の全 .ts を Deno で型チェック
#   unit       supabase/functions 配下の *_test.ts / *.test.ts を実行
#   start      ローカル Supabase を起動（Edge Functions は serve で別起動）
#   migrations 空のDBに全マイグレーションが適用されたことを確認
#   db         pgTAP（supabase/tests/**/*.test.sql）を実行
#   serve      Edge Functions を模擬LLMモードで起動して応答を待つ
#   smoke      結合テスト（supabase/tests/**/*_smoke.py）を順に実行
#   logs       失敗調査用のログを表示（秘密値は出さない）
#   stop       Edge Functions とローカル Supabase を停止し、データを破棄
#   static     typecheck + unit
#   all        static + start + migrations + db + serve + smoke（最後に stop）
#
# 環境変数:
#   SUPABASE_CLI  Supabase CLI の呼び出し方（既定: npx supabase）
#   DENO_CLI      Deno の呼び出し方（既定: deno があれば deno、なければ npx deno）
#   PYTHON        Python の呼び出し方（既定: python3）
#   OTUGE_CI_DIR  ログ・一時ファイルの置き場（既定: supabase/.temp/backend-ci）
#   OTUGE_CI_DISCARD=1  ローカルでも stop 時にDBデータを破棄する（GitHub Actions 上では常に破棄）
#
# クラウドの Supabase には接続しない。実 OpenAI API も呼ばない（OTUGE_LLM_MODE=mock を強制）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

read -r -a SUPABASE <<<"${SUPABASE_CLI:-npx supabase}"
if [[ -n "${DENO_CLI:-}" ]]; then
  read -r -a DENO <<<"$DENO_CLI"
elif command -v deno >/dev/null 2>&1; then
  DENO=(deno)
else
  DENO=(npx --yes deno)
fi
read -r -a PY <<<"${PYTHON:-python3}"
PROJECT_ID="$(sed -nE 's/^project_id = "([^"]+)".*/\1/p' supabase/config.toml)"
CI_DIR="${OTUGE_CI_DIR:-$ROOT/supabase/.temp/backend-ci}"
FUNCTIONS_ENV="$CI_DIR/functions.env"
SERVE_LOG="$CI_DIR/functions-serve.log"
SERVE_PID="$CI_DIR/functions-serve.pid"
# 結合テストに不要なコンテナを省いて起動を速くする。Edge Functions は serve で別途起動する。
START_EXCLUDES="studio,imgproxy,logflare,vector,supavisor,postgres-meta,mailpit,realtime,edge-runtime"

log() { printf '\n==> %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

# 見つかったファイルを1行ずつ返す。0件なら失敗させ、テストが黙って消えるのを防ぐ。
find_required() {
  local label="$1"; shift
  local files
  files="$(find "$@" -type f | LC_ALL=C sort)"
  [[ -n "$files" ]] || die "$label が1件も見つかりません（検索条件: $*）"
  printf '%s\n' "$files"
}

supabase_status_json() {
  "${SUPABASE[@]}" status --output-format json 2>/dev/null
}

# 起動中のローカル API が localhost であることを確認する（クラウド接続の防止）。
assert_local_stack() {
  local url
  url="$(supabase_status_json | "${PY[@]}" -c 'import json,sys; print(json.load(sys.stdin)["API_URL"])')" \
    || die "ローカル Supabase が起動していません。先に start を実行してください"
  [[ "$url" =~ ^http://(127\.0\.0\.1|localhost): ]] || die "API_URL がローカルではありません: $url"
}

# GitHub Actions 上では、ローカルのキー類もログに出ないようマスクする。
mask_local_keys() {
  [[ -n "${GITHUB_ACTIONS:-}" ]] || return 0
  supabase_status_json | "${PY[@]}" -c '
import json, sys
for key, value in json.load(sys.stdin).items():
    # "local" のような短い値までマスクするとログが読めなくなるため、16文字以上だけを対象にする。
    if isinstance(value, str) and len(value) >= 16 and any(w in key.upper() for w in ("KEY", "SECRET", "JWT", "PASSWORD", "DB_URL", "S3")):
        print(f"::add-mask::{value}")
'
}

cmd_typecheck() {
  log "Deno 型チェック"
  local files
  mapfile -t files < <(find_required "Edge Functions の .ts" supabase/functions -name '*.ts')
  printf '  %s\n' "${files[@]}"
  "${DENO[@]}" check --no-lock "${files[@]}"
}

cmd_unit() {
  log "Deno 単体テスト"
  local files
  mapfile -t files < <(find_required "Deno 単体テスト" supabase/functions \( -name '*_test.ts' -o -name '*.test.ts' \))
  printf '  %s\n' "${files[@]}"
  # 単体テストはネットワーク権限なしで実行し、実 API への誤接続を防ぐ。
  OTUGE_LLM_MODE=mock "${DENO[@]}" test --no-lock --allow-env --allow-read "${files[@]}"
}

cmd_start() {
  log "ローカル Supabase 起動（除外: $START_EXCLUDES）"
  mkdir -p "$CI_DIR"
  # 起動ログにはローカル用キーが含まれるため、一度ファイルに書いてからマスクして表示する。
  if ! "${SUPABASE[@]}" start -x "$START_EXCLUDES" >"$CI_DIR/start.log" 2>&1; then
    mask_local_keys || true
    grep -viE 'key|secret|jwt|password' "$CI_DIR/start.log" || true
    die "supabase start に失敗しました"
  fi
  mask_local_keys
  assert_local_stack
  grep -viE 'key|secret|jwt|password' "$CI_DIR/start.log" | tail -n 20 || true
}

cmd_migrations() {
  log "マイグレーション適用確認"
  assert_local_stack
  local expected applied
  expected="$(find supabase/migrations -maxdepth 1 -name '*.sql' -printf '%f\n' | sed -E 's/_.*//' | LC_ALL=C sort)"
  [[ -n "$expected" ]] || die "supabase/migrations に .sql がありません"
  applied="$("${SUPABASE[@]}" migration list --output-format json 2>/dev/null | "${PY[@]}" -c '
import json, sys
data = json.load(sys.stdin)
if data.get("target", {}).get("kind") != "local":
    sys.exit("migration list の対象がローカルではありません")
for row in data["migrations"]:
    if row.get("remote"):
        print(row["remote"])
' | LC_ALL=C sort)"
  echo "ファイル: $(echo "$expected" | tr '\n' ' ')"
  echo "適用済み: $(echo "$applied" | tr '\n' ' ')"
  [[ "$expected" == "$applied" ]] || die "マイグレーションファイルと適用済みの一覧が一致しません"
}

cmd_db() {
  log "pgTAP DBテスト"
  assert_local_stack
  local files
  mapfile -t files < <(find_required "pgTAP テスト" supabase/tests -name '*.test.sql')
  printf '  %s\n' "${files[@]}"
  # 引数なしで supabase/tests 配下の全テストが対象になる。--remote は絶対に付けない。
  "${SUPABASE[@]}" test db
}

cmd_serve() {
  log "Edge Functions 起動（模擬LLM）"
  assert_local_stack
  mkdir -p "$CI_DIR"
  # 実 API キーは渡さない。OPENAI_API_KEY を空にし、模擬モードを明示する。
  # OTUGE_DISPATCH_TEST_CLOCK=1 は otuge-dispatch に模擬時計（本文の now）を許可する。ローカル試験専用で、
  # クラウドの Secrets には設定しない。
  cat >"$FUNCTIONS_ENV" <<'EOF'
OTUGE_LLM_MODE=mock
OPENAI_API_KEY=
OTUGE_DISPATCH_TEST_CLOCK=1
EOF
  # Web Push は模擬送信（OTUGE_PUSH_MODE=mock: 暗号化・署名までして通信はしない）。VAPID鍵と内部トークンは
  # この実行専用に毎回生成し、stop で functions.env ごと消す。許可利用者は push_smoke.py が作る固定IDの架空
  # ユーザー（通常通知は4人、テスト通知はそのうち1人）。dispatch 用トークンも別の値で設定し、分離を確かめる。
  rm -f "$CI_DIR/vapid.env"
  "${DENO[@]}" run --no-lock --allow-write="$CI_DIR/vapid.env" supabase/scripts/generate-vapid-keys.ts \
    --out "$CI_DIR/vapid.env" >/dev/null
  cat "$CI_DIR/vapid.env" >>"$FUNCTIONS_ENV"
  rm -f "$CI_DIR/vapid.env"
  {
    echo "OTUGE_INTERNAL_PUSH_TEST_TOKEN=$("${PY[@]}" -c 'import secrets; print(secrets.token_urlsafe(32))')"
    echo "OTUGE_INTERNAL_DISPATCH_TOKEN=$("${PY[@]}" -c 'import secrets; print(secrets.token_urlsafe(32))')"
  } >>"$FUNCTIONS_ENV"
  cat >>"$FUNCTIONS_ENV" <<'EOF'
OTUGE_PUSH_MODE=mock
OTUGE_PUSH_LIVE_USER_IDS=0e5c0000-0000-4000-8000-00000000a001,0e5c0000-0000-4000-8000-00000000a002,0e5c0000-0000-4000-8000-00000000a003,0e5c0000-0000-4000-8000-00000000a004
OTUGE_PUSH_TEST_USER_IDS=0e5c0000-0000-4000-8000-00000000a001
OTUGE_VAPID_SUBJECT=mailto:push-ci@example.test
EOF
  "${SUPABASE[@]}" functions serve --env-file "$FUNCTIONS_ENV" >"$SERVE_LOG" 2>&1 &
  echo $! >"$SERVE_PID"

  local url anon i code
  url="$(supabase_status_json | "${PY[@]}" -c 'import json,sys; print(json.load(sys.stdin)["API_URL"])')"
  anon="$(supabase_status_json | "${PY[@]}" -c 'import json,sys; print(json.load(sys.stdin)["ANON_KEY"])')"
  for i in $(seq 1 90); do
    # 認証なしの GET /me は 401 を返す。応答が返れば関数が読み込めている。
    code="$(curl -s -o /dev/null -w '%{http_code}' -H "apikey: $anon" "$url/functions/v1/otuge-api/me" || true)"
    if [[ "$code" == "401" ]]; then
      echo "otuge-api が応答しました（${i}秒）"
      return 0
    fi
    kill -0 "$(cat "$SERVE_PID")" 2>/dev/null || { cat "$SERVE_LOG"; die "functions serve が終了しました"; }
    sleep 1
  done
  cat "$SERVE_LOG"
  die "otuge-api が90秒以内に応答しませんでした（最後のHTTPコード: $code）"
}

cmd_smoke() {
  log "結合テスト（smoke）"
  assert_local_stack
  local files f
  mapfile -t files < <(find_required "結合テスト" supabase/tests -name '*_smoke.py')
  for f in "${files[@]}"; do
    log "実行: $f"
    # smoke は assert で判定するため、assert を無効化する PYTHONOPTIMIZE を必ず外す。
    env -u PYTHONOPTIMIZE OTUGE_SUPABASE_CLI="${SUPABASE[*]}" OTUGE_CI_FUNCTIONS_ENV="$FUNCTIONS_ENV" \
      "${PY[@]}" "$f"
  done
}

cmd_logs() {
  log "失敗調査用ログ"
  echo "--- docker ps -a"
  docker ps -a --filter "label=com.supabase.cli.project=$PROJECT_ID" \
    --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}' || true
  if [[ -f "$SERVE_LOG" ]]; then
    echo "--- functions serve（末尾200行）"
    tail -n 200 "$SERVE_LOG"
  fi
  local c
  # 他のプロジェクト（開発中のローカル環境など）のコンテナは対象にしない。
  for c in $(docker ps -a --filter "label=com.supabase.cli.project=$PROJECT_ID" --format '{{.Names}}' \
      | grep -E '^supabase_(db|auth|storage|rest|kong|edge_runtime)_' || true); do
    echo "--- $c（末尾80行）"
    docker logs --tail 80 "$c" 2>&1 || true
  done
}

cmd_stop() {
  log "後処理"
  if [[ -f "$SERVE_PID" ]]; then
    kill "$(cat "$SERVE_PID")" 2>/dev/null || true
    rm -f "$SERVE_PID"
  fi
  # CI では DB データも破棄する。ローカルでは開発中のデータを守るため、
  # OTUGE_CI_DISCARD=1 を指定したときだけ破棄する。
  if [[ -n "${GITHUB_ACTIONS:-}" || "${OTUGE_CI_DISCARD:-}" == "1" ]]; then
    "${SUPABASE[@]}" stop --no-backup || true
  else
    "${SUPABASE[@]}" stop || true
  fi
  rm -f "$FUNCTIONS_ENV"
}

cmd_static() { cmd_typecheck; cmd_unit; }

cmd_all() {
  cmd_static
  trap 'status=$?; if [[ $status -ne 0 ]]; then cmd_logs; fi; cmd_stop; exit $status' EXIT
  cmd_start
  cmd_migrations
  cmd_db
  cmd_serve
  cmd_smoke
  log "BE CI の全工程が成功しました"
}

step="${1:-}"
case "$step" in
  typecheck|unit|start|migrations|db|serve|smoke|logs|stop|static|all) "cmd_$step" ;;
  *) sed -n '2,24p' "$0"; exit 2 ;;
esac
