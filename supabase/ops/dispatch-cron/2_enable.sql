-- otuge-dispatch を1分ごとに userId なしで呼ぶ Cron を有効化する（作成・再設定どちらにも使える）。
-- 実行場所: クラウドの Supabase Dashboard > SQL Editor。前提: 1_vault_secrets.sql 済み、0006 適用済み、
-- otuge-dispatch をデプロイ済み、手動の1回呼び出し（docs/dispatch-cron.md の手順4）が成功していること。
-- トークンは毎回 Vault から読み出すので、このSQLにもジョブ定義にも秘密値は残らない。

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 同じ名前で再実行すると定義が置き換わる（二重登録にならない）。
select cron.schedule(
  'otuge-dispatch',
  '* * * * *',
  $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'otuge_project_url')
           || '/functions/v1/otuge-dispatch',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets
                                     where name = 'otuge_dispatch_token')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  ) as request_id;
  $job$
);

-- 確認: active = true の1行
select jobid, jobname, schedule, active from cron.job where jobname = 'otuge-dispatch';
