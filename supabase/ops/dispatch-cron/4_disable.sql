-- otuge-dispatch の Cron を止める。実行場所: クラウドの Supabase Dashboard > SQL Editor。
-- 止めている間は、日次枠の予約・生成・公開と、停止明けの初回枠の再開・取り残された初回枠の回収が
-- 行われない（登録直後の初回生成は otuge-api からの即時呼び出しで従来どおり動く）。
-- 止めた日の未公開分は、再開後の最初の実行で締切どおり破棄される（翌日以降へ持ち越さない）。

-- 一時停止（定義は残す。再開は active := true）
select cron.alter_job(job_id := (select jobid from cron.job where jobname = 'otuge-dispatch'),
                      active := false);

-- 完全に削除する場合（再開は 2_enable.sql を再実行）
-- select cron.unschedule('otuge-dispatch');

-- 確認: active = false、または0行
select jobid, jobname, schedule, active from cron.job where jobname = 'otuge-dispatch';
