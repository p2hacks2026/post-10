-- otuge-dispatch の定期実行（Cron）用の秘密値を Supabase Vault に登録する。初回に1回だけ実行する。
-- 実行場所: クラウドの Supabase Dashboard > SQL Editor（issy-088 が手動で実行）。
-- このファイルには実際の値を書かない。<...> を SQL Editor 上で置き換えてから実行し、保存しない。
--   otuge_project_url    : https://<project-ref>.supabase.co（末尾の / なし）
--   otuge_dispatch_token : Edge Functions の Secret OTUGE_INTERNAL_DISPATCH_TOKEN と同じ値
-- 値を変えるときは vault.update_secret を使う（2_enable.sql は値を読むだけなので再実行は不要）。

select vault.create_secret('<https://project-ref.supabase.co>', 'otuge_project_url',
  'OTUGE: base URL used by the otuge-dispatch Cron job');
select vault.create_secret('<OTUGE_INTERNAL_DISPATCH_TOKEN と同じ値>', 'otuge_dispatch_token',
  'OTUGE: bearer token for otuge-dispatch (same value as the Edge Function secret)');

-- 確認（値そのものは表示しない）: 2行が出ること。
select name, description, created_at from vault.secrets
where name in ('otuge_project_url', 'otuge_dispatch_token');

-- 値を差し替える場合:
-- select vault.update_secret(
--   (select id from vault.secrets where name = 'otuge_dispatch_token'), '<新しい値>');
