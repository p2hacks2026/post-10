BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap;
SET LOCAL search_path TO public, extensions;
SET LOCAL timezone TO 'UTC';
SELECT no_plan();

-- ============================================================================
-- Helpers (rolled back with the transaction)
-- ============================================================================

CREATE FUNCTION pg_temp.jst(p timestamptz) RETURNS timestamp
LANGUAGE sql AS $$ SELECT p AT TIME ZONE 'Asia/Tokyo' $$;

-- All candidates of a window: draw with r = i / n for i in 0..n-1 over a generous n.
CREATE FUNCTION pg_temp.candidates(p_date date, p_start time, p_end time)
RETURNS SETOF time
LANGUAGE sql AS $$
  SELECT DISTINCT (otuge_pick_target_at(p_date, p_start, p_end, i / 2000.0) AT TIME ZONE 'Asia/Tokyo')::time
  FROM generate_series(0, 1999) AS i
  ORDER BY 1
$$;

CREATE FUNCTION pg_temp.ready_user(p_id uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_avatar uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id) VALUES (p_id);
  INSERT INTO avatar_versions (id, user_id, object_key, byte_size, status, registered_at)
  VALUES (v_avatar, p_id, p_id || '/avatar.gvrm', 12, 'ready', now());
  UPDATE profiles SET occupation = '研究者', about = '散歩が好き', gender = '回答しない',
    birth_date = '1990-01-01', active_avatar_version_id = v_avatar
  WHERE user_id = p_id;
  INSERT INTO llm_consents (user_id, notice_version, allowed_fields_version, allowed_fields, consented_at)
  VALUES (p_id, 'notice', 'fields', ARRAY['occupation', 'about'], now());
END;
$$;

-- Only one test pose is active so claims are predictable.
UPDATE pose_versions SET is_active = false;
INSERT INTO pose_versions (id, pose_id, revision, asset_url, frame_seconds, description, draft_body,
  license_note, credit_text, is_active, window_start, window_end)
VALUES ('99999999-0000-0000-0000-000000000001', 'test_night', 1, '/examples/pose.fbx', 0.1,
  '夜更かしのポーズ', '  布団の中で、明日の目覚ましを一つ増やしている。  ', 'test', 'test', true, '22:00', '02:00');

-- ============================================================================
-- 1. Time selection: window, 5-minute steps, wrap-around, whole day
-- ============================================================================

SELECT is((SELECT count(*) FROM pg_temp.candidates('2026-12-11', '17:00', '20:00')), 37::bigint,
  '17:00-20:00 has 37 candidates (both ends inclusive, 5-minute steps)');
SELECT is((SELECT min(t) FROM pg_temp.candidates('2026-12-11', '17:00', '20:00') AS t), '17:00'::time,
  'Window start is a candidate');
SELECT is((SELECT max(t) FROM pg_temp.candidates('2026-12-11', '17:00', '20:00') AS t), '20:00'::time,
  'Window end is a candidate');
SELECT is((SELECT count(*) FROM pg_temp.candidates('2026-12-11', '17:00', '20:00') AS t
  WHERE extract(epoch FROM t)::integer % 300 <> 0), 0::bigint,
  'Every candidate is on a 5-minute mark');

SELECT is((SELECT count(*) FROM pg_temp.candidates('2026-12-11', '22:00', '02:00')), 49::bigint,
  '22:00-02:00 wraps: 00:00-02:00 (25) + 22:00-23:55 (24)');
SELECT is((SELECT count(*) FROM pg_temp.candidates('2026-12-11', '22:00', '02:00') AS t
  WHERE t > '02:00' AND t < '22:00'), 0::bigint,
  'Wrapping window has no candidates between its end and start');
SELECT is((SELECT count(*) FROM generate_series(0, 999) AS i
  WHERE (otuge_pick_target_at('2026-12-11', '22:00', '02:00', i / 1000.0) AT TIME ZONE 'Asia/Tokyo')::date
        <> '2026-12-11'), 0::bigint,
  'Wrapping window keeps every candidate on the target day');

SELECT is((SELECT count(*) FROM pg_temp.candidates('2026-12-11', NULL, NULL)), 288::bigint,
  'No window means the whole day (00:00-23:55, 288 candidates)');
SELECT is((SELECT count(*) FROM pg_temp.candidates('2026-12-11', '13:25', '13:25')), 1::bigint,
  'A single-point window always returns that time');
SELECT is(pg_temp.jst(otuge_pick_target_at('2026-12-11', '22:00', '02:00', 0)), '2026-12-11 00:00'::timestamp,
  'Lowest draw of a wrapping window is 00:00 of the target day');
SELECT is(pg_temp.jst(otuge_pick_target_at('2026-12-11', '22:00', '02:00', 0.9999999)), '2026-12-11 23:55'::timestamp,
  'Highest draw of a wrapping window is 23:55 of the target day');
SELECT is(pg_temp.jst(otuge_pick_target_at('2026-12-11', '17:00', '20:00', 1.5)), '2026-12-11 20:00'::timestamp,
  'Out-of-range random values are clamped into the window');

-- Month-end and year-end target days stay on that calendar day in JST.
SELECT is(pg_temp.jst(otuge_pick_target_at('2027-01-01', '00:00', '00:00', 0.5)), '2027-01-01 00:00'::timestamp,
  'Year-end: target day 2027-01-01 00:00 JST');
SELECT is(otuge_pick_target_at('2027-01-01', '00:00', '00:00', 0.5), '2026-12-31 15:00+00'::timestamptz,
  'JST midnight is stored as 15:00 UTC on the previous day');
SELECT is(pg_temp.jst(otuge_pick_target_at('2027-03-01', '23:55', '23:55', 0)), '2027-03-01 23:55'::timestamp,
  'Month-end after February: target day 2027-03-01');

-- ============================================================================
-- 2. Constraints and pose window immutability
-- ============================================================================

SELECT throws_ok($$UPDATE pose_versions SET window_start = '07:03', window_end = '09:00' WHERE pose_id = 'pose_001'$$,
  '23514', NULL, 'Window bounds must be on 5-minute marks');
SELECT throws_ok($$INSERT INTO pose_versions (pose_id, revision, asset_url, frame_seconds, description, draft_body,
  license_note, credit_text, window_start) VALUES ('x', 1, 'a', 0, 'd', 'b', 'l', 'c', '07:00')$$,
  '23514', NULL, 'Window bounds are set as a pair');
SELECT throws_ok($$UPDATE pose_versions SET window_end = '22:00' WHERE pose_id = 'test_night'$$,
  '23514', 'pose_versions time window is immutable once set', 'A set window cannot be changed');
INSERT INTO pose_versions (pose_id, revision, asset_url, frame_seconds, description, draft_body, license_note, credit_text, is_active)
VALUES ('legacy', 1, 'a', 0, 'd', 'b', 'l', 'c', false);
SELECT lives_ok($$UPDATE pose_versions SET window_start = '06:00', window_end = '09:00' WHERE pose_id = 'legacy'$$,
  'A legacy pose without a window can be backfilled once');
SELECT is((SELECT window_start::text || '-' || window_end::text FROM pose_versions WHERE pose_id = 'pose_001'),
  '17:00:00-20:00:00', 'The seeded placeholder pose has its provisional window');

-- ============================================================================
-- 3. Claim fixes the moment; JST day boundary; month-end / year-end via claim
-- ============================================================================

\set u1 '00000000-0000-0000-0000-0000000000a1'
\set u2 '00000000-0000-0000-0000-0000000000a2'
\set u3 '00000000-0000-0000-0000-0000000000a3'
\set u4 '00000000-0000-0000-0000-0000000000a4'
SELECT pg_temp.ready_user(:'u1') AS ready \gset
SELECT pg_temp.ready_user(:'u2') AS ready \gset
SELECT pg_temp.ready_user(:'u3') AS ready \gset
SELECT pg_temp.ready_user(:'u4') AS ready \gset

-- 23:59:59 JST on 2025-12-31 -> target day 2026-01-01 (year-end).
SELECT is(reserve_initial_fortune_slot(:'u1', 'notice', 'fields', '2025-12-31 14:59:59+00')->>'outcome', 'reserved', 'Reserve slot for u1');
SELECT claim_initial_fortune_slot(:'u1', 'notice', 'fields', 60, '2025-12-31 14:59:59+00') AS c1 \gset
SELECT is(:'c1'::jsonb->>'target_date', '2026-01-01', 'Claim at 23:59:59 JST on Dec 31 targets Jan 1');
-- 00:00:00 JST on 2025-12-01 (15:00 UTC Nov 30) -> target day 2025-12-02.
SELECT is(reserve_initial_fortune_slot(:'u2', 'notice', 'fields', '2025-11-30 15:00:00+00')->>'outcome', 'reserved', 'Reserve slot for u2');
SELECT claim_initial_fortune_slot(:'u2', 'notice', 'fields', 60, '2025-11-30 15:00:00+00') AS c2 \gset
SELECT is(:'c2'::jsonb->>'target_date', '2025-12-02', 'Claim at 00:00 JST uses the new JST day, not the UTC day');
-- 23:30 JST on 2025-11-30 -> month-end target day 2025-12-01.
SELECT is(reserve_initial_fortune_slot(:'u3', 'notice', 'fields', '2025-11-30 14:30:00+00')->>'outcome', 'reserved', 'Reserve slot for u3');
SELECT claim_initial_fortune_slot(:'u3', 'notice', 'fields', 60, '2025-11-30 14:30:00+00') AS c3 \gset
SELECT is(:'c3'::jsonb->>'target_date', '2025-12-01', 'Month-end claim targets the 1st of the next month');

SELECT ok(:'c1'::jsonb->>'target_time' ~ '^([01][0-9]|2[0-3]):[0-5][05]$', 'Claim returns HH:MM on a 5-minute mark');
SELECT ok((:'c1'::jsonb->>'target_time')::time <= '02:00' OR (:'c1'::jsonb->>'target_time')::time >= '22:00',
  'Claimed time lies inside the pose window');
SELECT is((SELECT to_char(target_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD HH24:MI') FROM fortune_slots WHERE user_id = :'u1'),
  (:'c1'::jsonb->>'target_date') || ' ' || (:'c1'::jsonb->>'target_time'),
  'Stored target_at equals the date and time sent to the LLM');
SELECT ok((SELECT publish_date IS NULL AND target_date IS NULL FROM fortune_slots WHERE user_id = :'u1'),
  'Publish and target dates are not set until publication');

-- ============================================================================
-- 4. Retry and JST day boundary (simulated clock, past dates so publications are visible)
-- ============================================================================

\set u5 '00000000-0000-0000-0000-0000000000a5'
\set u6 '00000000-0000-0000-0000-0000000000a6'
\set u7 '00000000-0000-0000-0000-0000000000a7'
\set u8 '00000000-0000-0000-0000-0000000000a8'
\set u9 '00000000-0000-0000-0000-0000000000a9'
\set u10 '00000000-0000-0000-0000-0000000000b0'
SELECT pg_temp.ready_user(:'u5') AS ready \gset
SELECT pg_temp.ready_user(:'u6') AS ready \gset
SELECT pg_temp.ready_user(:'u7') AS ready \gset
SELECT pg_temp.ready_user(:'u8') AS ready \gset
SELECT pg_temp.ready_user(:'u9') AS ready \gset
SELECT pg_temp.ready_user(:'u10') AS ready \gset

-- 4a. Same JST day retry (u4): 10:00 JST start fails, 12:00 JST retry keeps slot, pose and moment.
SELECT is(reserve_initial_fortune_slot(:'u4', 'notice', 'fields', '2025-12-10 01:00+00')->>'outcome', 'reserved',
  'u4 reserved at 10:00 JST');
SELECT claim_initial_fortune_slot(:'u4', 'notice', 'fields', 60, '2025-12-10 01:00+00') AS c4 \gset
SELECT is((SELECT pose_version_id FROM fortune_slots WHERE user_id = :'u4'),
  (public.otuge_pick_pose_version((:'c4'::jsonb->>'slot_id')::uuid)).id, 'Initial claim uses the two-stage picker');
UPDATE pose_versions SET is_active = false WHERE id = (SELECT pose_version_id FROM fortune_slots WHERE user_id = :'u4');
SELECT (SELECT target_at FROM fortune_slots WHERE user_id = :'u4') AS first_target \gset
SELECT is(fail_initial_fortune_slot((:'c4'::jsonb->>'slot_id')::uuid, :'u4',
  (:'c4'::jsonb->>'run_token')::uuid, 1)->>'failed', 'true', 'The first run fails');
SELECT is(retry_failed_initial_fortune_slot(:'u4', 'notice', 'fields', '2025-12-10 03:00+00')->>'outcome', 'retried',
  'Same-day retry reschedules the same slot');
SELECT claim_initial_fortune_slot(:'u4', 'notice', 'fields', 60, '2025-12-10 03:00+00') AS r4 \gset
SELECT is(:'r4'::jsonb->>'slot_id', :'c4'::jsonb->>'slot_id', 'Same-day retry uses the same slot');
SELECT is((SELECT target_at FROM fortune_slots WHERE user_id = :'u4'), :'first_target'::timestamptz,
  'Same-day retry keeps target_at');
SELECT is(:'r4'::jsonb->>'target_time', :'c4'::jsonb->>'target_time', 'Same-day retry sends the same time to the LLM');
SELECT is(:'r4'::jsonb->>'draft_body', :'c4'::jsonb->>'draft_body', 'Same-day retry keeps the pose and its draft');

UPDATE pose_versions SET is_active = true WHERE id = (SELECT pose_version_id FROM fortune_slots WHERE user_id = :'u4');

-- Fallback publication on the same day.
SELECT is(complete_initial_fortune_slot((:'r4'::jsonb->>'slot_id')::uuid, :'u4', (:'r4'::jsonb->>'run_token')::uuid, 1,
  :'r4'::jsonb->>'draft_body', 'fallback_draft', 'timeout', 'notice', 'fields', '2025-12-10 03:00:20+00')->>'completed', 'true',
  'Fallback publishes');
SELECT is((SELECT body FROM fortune_slots WHERE user_id = :'u4'), '  布団の中で、明日の目覚ましを一つ増やしている。  ',
  'Fallback draft is stored unmodified and without a date');
SELECT ok((SELECT f.publish_date = '2025-12-10' AND f.target_date = '2025-12-11'
    AND (f.target_at AT TIME ZONE 'Asia/Tokyo')::date = f.target_date
    AND (f.published_at AT TIME ZONE 'Asia/Tokyo')::date = f.publish_date
    AND d.initial_completed_date = f.publish_date
  FROM fortune_slots f JOIN user_delivery_states d USING (user_id) WHERE f.user_id = :'u4'),
  'publish_date = JST day of published_at = initial_completed_date; target_date = next day = target_at day');

SELECT get_latest_fortune(:'u4') AS latest4 \gset
SELECT is(:'latest4'::jsonb->'fortune'->>'body',
  (SELECT to_char(target_at AT TIME ZONE 'Asia/Tokyo', 'FMMM"月"FMDD"日" HH24:MI') FROM fortune_slots WHERE user_id = :'u4')
    || '、布団の中で、明日の目覚ましを一つ増やしている。',
  'Fallback is shown as "M月D日 HH:MM、原案"');
SELECT is(:'latest4'::jsonb->'fortune'->>'targetAt',
  (SELECT to_char(target_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD"T"HH24:MI:SS"+09:00"') FROM fortune_slots WHERE user_id = :'u4'),
  'targetAt is returned as JST ISO 8601');
SELECT is(get_latest_fortune(:'u4'), :'latest4'::jsonb, 'Re-reading returns the identical result');

-- Published content is frozen.
SELECT throws_ok($$UPDATE fortune_slots SET body = '書き換え。' WHERE user_id = '00000000-0000-0000-0000-0000000000a4'$$,
  '23514', 'published fortune content is immutable', 'Published body cannot change');
SELECT throws_ok($$UPDATE fortune_slots SET target_at = target_at + interval '5 minutes' WHERE user_id = '00000000-0000-0000-0000-0000000000a4'$$,
  '23514', 'published fortune content is immutable', 'Published target_at cannot change');
SELECT throws_ok($$UPDATE fortune_slots SET pose_version_id = NULL WHERE user_id = '00000000-0000-0000-0000-0000000000a4'$$,
  '23514', NULL, 'Published pose cannot change');
SELECT lives_ok($$UPDATE fortune_slots SET prerendered_image_key = user_id || '/initial.png' WHERE user_id = '00000000-0000-0000-0000-0000000000a4'$$,
  'An image can still be attached to the published slot');
SELECT is(get_latest_fortune(:'u4')->'fortune'->>'body', :'latest4'::jsonb->'fortune'->>'body',
  'Attaching an image keeps the published body and moment');
SELECT is(retry_failed_initial_fortune_slot(:'u4', 'notice', 'fields', '2025-12-11 03:00+00')->>'reason',
  'initial_completed', 'A published initial slot is never retried');

-- 4b. Next-day retry (u5): failed on Dec 10 JST, retried Dec 11 JST -> targets Dec 12, same slot and pose.
SELECT is(reserve_initial_fortune_slot(:'u5', 'notice', 'fields', '2025-12-10 01:00+00')->>'outcome', 'reserved', 'u5 reserved');
SELECT claim_initial_fortune_slot(:'u5', 'notice', 'fields', 60, '2025-12-10 01:00+00') AS c5 \gset
SELECT (SELECT pose_version_id FROM fortune_slots WHERE user_id = :'u5') AS pose5 \gset
SELECT is(:'c5'::jsonb->>'target_date', '2025-12-11', 'First run targets Dec 11');
SELECT is(fail_initial_fortune_slot((:'c5'::jsonb->>'slot_id')::uuid, :'u5', (:'c5'::jsonb->>'run_token')::uuid, 1)->>'failed',
  'true', 'u5 first run fails');
SELECT is(retry_failed_initial_fortune_slot(:'u5', 'notice', 'fields', '2025-12-11 00:00+00')->>'outcome', 'retried',
  'Next-day retry reschedules');
SELECT claim_initial_fortune_slot(:'u5', 'notice', 'fields', 60, '2025-12-11 00:00+00') AS r5 \gset
SELECT is(:'r5'::jsonb->>'slot_id', :'c5'::jsonb->>'slot_id', 'Next-day retry uses the same slot');
SELECT is((SELECT pose_version_id FROM fortune_slots WHERE user_id = :'u5'), :'pose5'::uuid, 'Next-day retry keeps the pose');
SELECT is(:'r5'::jsonb->>'target_date', '2025-12-12', 'Next-day retry targets the new tomorrow (Dec 12)');
SELECT ok((:'r5'::jsonb->>'target_time')::time <= '02:00' OR (:'r5'::jsonb->>'target_time')::time >= '22:00',
  'The new moment is drawn from the same pose window');
SELECT is(complete_initial_fortune_slot((:'r5'::jsonb->>'slot_id')::uuid, :'u5', (:'r5'::jsonb->>'run_token')::uuid, 1,
  '寝ている。', 'llm', NULL, 'notice', 'fields', '2025-12-11 00:00:30+00')->>'completed', 'true', 'Next-day retry publishes');
SELECT ok((SELECT f.publish_date = '2025-12-11' AND f.target_date = '2025-12-12' AND d.initial_completed_date = '2025-12-11'
  FROM fortune_slots f JOIN user_delivery_states d USING (user_id) WHERE f.user_id = :'u5'),
  'Next-day retry: success day Dec 11, target Dec 12');
SELECT is(get_latest_fortune(:'u5')->'fortune'->>'body',
  to_char((SELECT target_at FROM fortune_slots WHERE user_id = :'u5') AT TIME ZONE 'Asia/Tokyo', '"12月12日 "HH24:MI') || '、寝ている。',
  'A short LLM body is shown with the new date');

-- 4c. Retry three days later (u6): the old Dec 11 prediction is never published.
SELECT is(reserve_initial_fortune_slot(:'u6', 'notice', 'fields', '2025-12-10 01:00+00')->>'outcome', 'reserved', 'u6 reserved');
SELECT claim_initial_fortune_slot(:'u6', 'notice', 'fields', 60, '2025-12-10 01:00+00') AS c6 \gset
SELECT is(fail_initial_fortune_slot((:'c6'::jsonb->>'slot_id')::uuid, :'u6', (:'c6'::jsonb->>'run_token')::uuid, 1)->>'failed',
  'true', 'u6 first run fails');
SELECT is(retry_failed_initial_fortune_slot(:'u6', 'notice', 'fields', '2025-12-13 01:00+00')->>'outcome', 'retried',
  'Retry three days later reschedules');
SELECT claim_initial_fortune_slot(:'u6', 'notice', 'fields', 60, '2025-12-13 01:00+00') AS r6 \gset
SELECT is(:'r6'::jsonb->>'target_date', '2025-12-14', 'Three days later the target is Dec 14, not Dec 11');
SELECT is(complete_initial_fortune_slot((:'r6'::jsonb->>'slot_id')::uuid, :'u6', (:'r6'::jsonb->>'run_token')::uuid, 1,
  '湯を沸かす。', 'llm', NULL, 'notice', 'fields', '2025-12-13 01:00:30+00')->>'completed', 'true', 'u6 publishes');
SELECT ok(get_latest_fortune(:'u6')->'fortune'->>'body' LIKE '12月14日 %、湯を沸かす。', 'Shown date is Dec 14');
SELECT ok((SELECT target_date = '2025-12-14' AND publish_date = '2025-12-13' FROM fortune_slots WHERE user_id = :'u6'),
  'No past prediction is published');

-- 4d. Start at 23:59 JST, LLM answers after 00:00 JST (u7).
SELECT is(reserve_initial_fortune_slot(:'u7', 'notice', 'fields', '2025-12-20 14:59:00+00')->>'outcome', 'reserved', 'u7 reserved');
SELECT claim_initial_fortune_slot(:'u7', 'notice', 'fields', 120, '2025-12-20 14:59:00+00') AS c7 \gset
SELECT is(:'c7'::jsonb->>'target_date', '2025-12-21', 'Started 23:59 JST Dec 20 -> targets Dec 21');
SELECT ok(initial_fortune_can_generate((:'c7'::jsonb->>'slot_id')::uuid, :'u7', (:'c7'::jsonb->>'run_token')::uuid, 1,
  'notice', 'fields', '2025-12-20 14:59:30+00'), 'Before midnight the run may contact the LLM');
SELECT ok(NOT initial_fortune_can_generate((:'c7'::jsonb->>'slot_id')::uuid, :'u7', (:'c7'::jsonb->>'run_token')::uuid, 1,
  'notice', 'fields', '2025-12-20 15:00:05+00'), 'After midnight the stale run must not contact the LLM');
SELECT is(complete_initial_fortune_slot((:'c7'::jsonb->>'slot_id')::uuid, :'u7', (:'c7'::jsonb->>'run_token')::uuid, 1,
  '古い予言。', 'llm', NULL, 'notice', 'fields', '2025-12-20 15:00:10+00')->>'reason', 'target_date_expired',
  'A result arriving at 00:00:10 JST for "Dec 21" is not published');
SELECT ok((SELECT status = 'failed' AND body IS NULL AND run_token IS NULL AND published_at IS NULL
  FROM fortune_slots WHERE user_id = :'u7'), 'The slot returns to failed (retryable) and drops the old token');
SELECT ok((SELECT profile_snapshot IS NULL FROM fortune_generation_inputs WHERE user_id = :'u7'),
  'The profile snapshot of the stale run is cleared');
SELECT is(get_latest_fortune(:'u7'), '{"status":"waiting"}'::jsonb, 'Nothing is shown for the stale run');
SELECT is(complete_initial_fortune_slot((:'c7'::jsonb->>'slot_id')::uuid, :'u7', (:'c7'::jsonb->>'run_token')::uuid, 1,
  '古い予言。', 'llm', NULL, 'notice', 'fields', '2025-12-20 15:00:20+00')->>'reason', 'stale_run',
  'The old token cannot be confirmed later');
SELECT is(retry_failed_initial_fortune_slot(:'u7', 'notice', 'fields', '2025-12-20 15:01:00+00')->>'outcome', 'retried',
  'The same slot can be retried');
SELECT claim_initial_fortune_slot(:'u7', 'notice', 'fields', 60, '2025-12-20 15:01:00+00') AS r7 \gset
SELECT is(:'r7'::jsonb->>'slot_id', :'c7'::jsonb->>'slot_id', 'Retry after midnight keeps the slot');
SELECT is(:'r7'::jsonb->>'target_date', '2025-12-22', 'Retry after midnight targets Dec 22');
SELECT is(complete_initial_fortune_slot((:'c7'::jsonb->>'slot_id')::uuid, :'u7', (:'c7'::jsonb->>'run_token')::uuid, 1,
  '古い予言。', 'llm', NULL, 'notice', 'fields', '2025-12-20 15:01:05+00')->>'reason', 'stale_run',
  'The old token cannot overwrite the new run');
SELECT is(complete_initial_fortune_slot((:'r7'::jsonb->>'slot_id')::uuid, :'u7', (:'r7'::jsonb->>'run_token')::uuid, 1,
  :'r7'::jsonb->>'draft_body', 'fallback_draft', 'timeout', 'notice', 'fields', '2025-12-20 15:01:10+00')->>'completed', 'true',
  'The new run publishes (fallback)');
SELECT ok((SELECT f.publish_date = '2025-12-21' AND f.target_date = '2025-12-22' AND d.initial_completed_date = '2025-12-21'
    AND (f.published_at AT TIME ZONE 'Asia/Tokyo')::date = '2025-12-21' AND f.body_source = 'fallback_draft'
  FROM fortune_slots f JOIN user_delivery_states d USING (user_id) WHERE f.user_id = :'u7'),
  'Success day is the real publish day (Dec 21), target Dec 22');
SELECT ok(get_latest_fortune(:'u7')->'fortune'->>'body' LIKE '12月22日 %、布団の中で、明日の目覚ましを一つ増やしている。',
  'Fallback after midnight is shown with the new date');
SELECT is((SELECT count(*) FROM fortune_slots WHERE user_id = :'u7'), 1::bigint, 'Still exactly one initial slot');

-- 4e. Paused slot resumed on a later day (u8) draws a new moment; same slot and pose.
SELECT is(reserve_initial_fortune_slot(:'u8', 'notice', 'fields', '2025-12-10 01:00+00')->>'outcome', 'reserved', 'u8 reserved');
SELECT claim_initial_fortune_slot(:'u8', 'notice', 'fields', 60, '2025-12-10 01:00+00') AS c8 \gset
SELECT is(fail_initial_fortune_slot((:'c8'::jsonb->>'slot_id')::uuid, :'u8', (:'c8'::jsonb->>'run_token')::uuid, 1)->>'failed',
  'true', 'u8 run fails');
UPDATE fortune_slots SET status = 'paused' WHERE user_id = :'u8';
SELECT is(reserve_initial_fortune_slot(:'u8', 'notice', 'fields', '2025-12-12 01:00+00')->>'outcome', 'resumed_scheduled',
  'Paused slot resumes on a later day');
SELECT claim_initial_fortune_slot(:'u8', 'notice', 'fields', 60, '2025-12-12 01:00+00') AS r8 \gset
SELECT is(:'r8'::jsonb->>'target_date', '2025-12-13', 'Resumed run targets the day after resumption');

-- 4f. Consent revoked while generating (u9): no send, no publish, even near midnight.
SELECT is(reserve_initial_fortune_slot(:'u9', 'notice', 'fields', '2025-12-10 01:00+00')->>'outcome', 'reserved', 'u9 reserved');
SELECT claim_initial_fortune_slot(:'u9', 'notice', 'fields', 60, '2025-12-10 01:00+00') AS c9 \gset
DELETE FROM llm_consents WHERE user_id = :'u9';
SELECT ok(NOT initial_fortune_can_generate((:'c9'::jsonb->>'slot_id')::uuid, :'u9', (:'c9'::jsonb->>'run_token')::uuid, 1,
  'notice', 'fields', '2025-12-10 01:00:10+00'), 'Revoked consent blocks the send');
SELECT is(complete_initial_fortune_slot((:'c9'::jsonb->>'slot_id')::uuid, :'u9', (:'c9'::jsonb->>'run_token')::uuid, 1,
  '原案。', 'fallback_draft', 'timeout', 'notice', 'fields', '2025-12-10 01:00:20+00')->>'reason', 'consent_invalid',
  'Revoked consent blocks publication');

-- 4g. Legacy run claimed before 0003 (u10: target_at NULL while generating) still completes.
SELECT is(reserve_initial_fortune_slot(:'u10', 'notice', 'fields', '2025-12-10 01:00+00')->>'outcome', 'reserved', 'u10 reserved');
SELECT claim_initial_fortune_slot(:'u10', 'notice', 'fields', 60, '2025-12-10 01:00+00') AS c10 \gset
UPDATE fortune_slots SET target_at = NULL WHERE user_id = :'u10';
SELECT is(complete_initial_fortune_slot((:'c10'::jsonb->>'slot_id')::uuid, :'u10', (:'c10'::jsonb->>'run_token')::uuid, 1,
  '旧来の本文。', 'llm', NULL, 'notice', 'fields', '2025-12-10 01:00:20+00')->>'completed', 'true', 'Legacy in-flight run publishes');
SELECT ok((SELECT publish_date = '2025-12-10' AND target_date = '2025-12-11' AND target_at IS NULL
  FROM fortune_slots WHERE user_id = :'u10'), 'Legacy run uses the publish day + 1 rule');
SELECT is(get_latest_fortune(:'u10')->'fortune'->>'body', '旧来の本文。', 'Legacy published body is returned as stored');
SELECT ok(get_latest_fortune(:'u10')->'fortune' ? 'targetAt'
  AND get_latest_fortune(:'u10')->'fortune'->'targetAt' = 'null'::jsonb, 'Legacy targetAt is null');

-- ============================================================================
-- 5. Composition rules and constraints
-- ============================================================================

SELECT is(otuge_compose_fortune_body('2026-12-11 04:25+00', '普段通話することは少ない人と、ぎこちなく通話する。'),
  '12月11日 13:25、普段通話することは少ない人と、ぎこちなく通話する。', 'Designer example format');
SELECT is(otuge_compose_fortune_body('2027-01-01 00:05+09', '寝ている。'), '1月1日 00:05、寝ている。',
  'Short bodies are composed; month/day without zero padding, time with');
SELECT is(otuge_compose_fortune_body('2026-12-11 04:25+00', '12月11日 13:25、寝ている。'), '12月11日 13:25、寝ている。',
  'A body that already has a date is not prefixed twice');
SELECT is(otuge_compose_fortune_body('2026-12-11 04:25+00', '13:25、寝ている。'), '13:25、寝ている。',
  'A body that already has a time is not prefixed twice');
SELECT is(otuge_compose_fortune_body(NULL, '旧来の本文。'), '旧来の本文。', 'Legacy slots keep their body');

SELECT throws_ok($$UPDATE fortune_slots SET target_at = target_at + interval '1 minute'
  WHERE user_id = '00000000-0000-0000-0000-0000000000a1'$$, '23514', NULL, 'target_at must be on a 5-minute mark');
INSERT INTO auth.users (id) VALUES ('00000000-0000-0000-0000-0000000000b1');
SELECT throws_ok($$INSERT INTO fortune_slots (user_id, slot_kind, status, publish_date, target_date, target_at)
  VALUES ('00000000-0000-0000-0000-0000000000b1', 'initial', 'scheduled', '2025-12-10', '2025-12-11', '2025-12-12 03:00+00')$$,
  '23514', 'new row for relation "fortune_slots" violates check constraint "fortune_slots_target_at_check"',
  'target_at must lie on target_date (JST)');
SELECT lives_ok($$INSERT INTO fortune_slots (user_id, slot_kind, status, publish_date, target_date, target_at)
  VALUES ('00000000-0000-0000-0000-0000000000b1', 'initial', 'scheduled', '2025-12-10', '2025-12-11', '2025-12-11 03:00+00')$$,
  'A matching target_at and target_date is accepted');

-- ============================================================================
-- 6. Access control regression
-- ============================================================================

SELECT set_config('request.jwt.claim.sub', :'u4', true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*) FROM fortune_slots), 0::bigint, 'Owner JWT still cannot read slots or target_at');
SELECT is((SELECT count(*) FROM pose_versions), 0::bigint, 'Owner JWT still cannot read pose windows');
SELECT ok(NOT has_function_privilege('authenticated',
  'public.otuge_pick_target_at(date,time,time,double precision)', 'EXECUTE'), 'Clients cannot call the picker');
SELECT ok(NOT has_function_privilege('authenticated',
  'public.otuge_compose_fortune_body(timestamptz,text)', 'EXECUTE'), 'Clients cannot call the composer');
SELECT ok(NOT has_function_privilege('authenticated', 'public.get_latest_fortune(uuid,timestamptz)', 'EXECUTE'),
  'Clients still cannot call the latest RPC with an arbitrary owner');
SELECT ok(NOT has_function_privilege('authenticated',
  'public.claim_initial_fortune_slot(uuid,text,text,integer,timestamptz)', 'EXECUTE'),
  'Clients still cannot claim runs');
RESET ROLE;
SELECT ok(NOT has_function_privilege('anon',
  'public.otuge_pick_target_at(date,time,time,double precision)', 'EXECUTE'), 'Anonymous cannot call the picker');
SELECT ok(has_function_privilege('service_role', 'public.get_latest_fortune(uuid,timestamptz)', 'EXECUTE'),
  'service_role keeps access to the latest RPC after replacement');
SELECT ok(has_function_privilege('service_role',
  'public.claim_initial_fortune_slot(uuid,text,text,integer,timestamptz)', 'EXECUTE'),
  'service_role keeps access to claim after replacement');

SELECT * FROM finish();
ROLLBACK;
