-- otuge-dispatch の Cron の動作確認。実行場所: クラウドの Supabase Dashboard > SQL Editor。
-- 本人の情報は含まれない（応答は件数だけ）。

-- 1. ジョブの登録状態
select jobid, jobname, schedule, active from cron.job where jobname = 'otuge-dispatch';

-- 2. 直近の実行（status = succeeded は「HTTP要求を送った」まで。関数の結果は 3. で見る）
select status, return_message, start_time, end_time
from cron.job_run_details
where jobid = (select jobid from cron.job where jobname = 'otuge-dispatch')
order by start_time desc
limit 10;

-- 3. otuge-dispatch の応答（200 と {"published":..,"errors":0,"daily":{..}} なら正常。
--    401 はトークン不一致、503 は errors あり → Edge Functions のログを見る）
select id, status_code, timed_out, error_msg, created, left(content::text, 300) as content
from net._http_response
order by created desc
limit 10;

-- 4. 日次枠の状況（JST の今日）。件数だけを見る。
select status, count(*)
from public.fortune_slots
where slot_kind = 'daily'
  and publish_date = (now() at time zone 'Asia/Tokyo')::date
group by status
order by status;

-- 5. 予定どおり公開されているか（今日の公開予定と公開時刻の差。1〜2分以内が目安）
select scheduled_publish_at at time zone 'Asia/Tokyo' as publish_jst,
       published_at at time zone 'Asia/Tokyo' as published_jst,
       published_at - scheduled_publish_at as delay
from public.fortune_slots
where slot_kind = 'daily'
  and status = 'published'
  and publish_date = (now() at time zone 'Asia/Tokyo')::date
order by scheduled_publish_at
limit 20;

-- 6. Storage の削除待ち（増え続ける場合は otuge-dispatch のログの storage_remove_failed を確認）
select bucket_id, count(*), min(enqueued_at) from public.otuge_storage_deletions group by bucket_id;
