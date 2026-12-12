-- T018: daily fortune schedule (0007_daily_fortune_schedule.sql)
-- Simulated clock: every RPC receives p_now, written in JST (+09). Publish day D = 2026-12-12.
-- Profiles and consents follow 0006 (all four items required; gender and age are sent, never the birth date).
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap;
SET LOCAL search_path TO public, extensions;
SET LOCAL timezone TO 'UTC';
SELECT plan(177);

\set a '00000000-0000-0000-0000-0000000006a1'
\set b '00000000-0000-0000-0000-0000000006b1'
\set c '00000000-0000-0000-0000-0000000006c1'
\set d '00000000-0000-0000-0000-0000000006d1'
\set e '00000000-0000-0000-0000-0000000006e1'
\set f '00000000-0000-0000-0000-0000000006f1'
\set g '00000000-0000-0000-0000-000000000611'
\set h '00000000-0000-0000-0000-000000000612'
\set i '00000000-0000-0000-0000-000000000613'
\set j '00000000-0000-0000-0000-000000000614'
\set k '00000000-0000-0000-0000-000000000615'
\set pose '99999999-0000-0000-0000-0000000006a1'
-- p_random that selects 18:00 (index 120 of the 168 marks 08:00..21:55) and 21:55 (last mark).
\set r1800 0.7172619
\set r2155 0.9999

-- One active test pose (whole-day window) so claims are predictable.
UPDATE pose_versions SET is_active = false;
INSERT INTO pose_versions (id, pose_id, revision, asset_url, frame_seconds, description, draft_body,
  license_note, credit_text, is_active, window_start, window_end)
VALUES (:'pose', 'test_schedule', 1, '/examples/pose.fbx', 0.1, '日次テストのポーズ',
  '駅の階段で、ふと足元を見つめている。', 'test', 'test', true, NULL, NULL);

-- A registered user whose initial fortune was published on p_initial_date (JST).
CREATE FUNCTION pg_temp.completed_user(p_id uuid, p_initial_date date) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_avatar uuid := gen_random_uuid();
  v_slot uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id) VALUES (p_id);
  INSERT INTO avatar_versions (id, user_id, object_key, byte_size, status, registered_at)
  VALUES (v_avatar, p_id, p_id || '/avatar-1.gvrm', 12, 'ready', now());
  UPDATE profiles SET occupation = '研究者', about = '散歩が好き', gender = '回答しない',
    birth_date = '1990-01-01', active_avatar_version_id = v_avatar
  WHERE user_id = p_id;
  INSERT INTO llm_consents (user_id, notice_version, allowed_fields_version, allowed_fields, consented_at)
  VALUES (p_id, 'notice', 'fields', ARRAY['occupation', 'about', 'gender', 'age'], now());
  INSERT INTO fortune_slots (id, user_id, slot_kind, status, avatar_version_id, pose_version_id, generation,
    publish_date, target_date, body, body_source, published_at, prerendered_image_key)
  VALUES (v_slot, p_id, 'initial', 'published', v_avatar, '99999999-0000-0000-0000-0000000006a1', 1,
    p_initial_date, p_initial_date + 1, '初回の予言', 'llm', (p_initial_date + time '10:00') AT TIME ZONE 'Asia/Tokyo',
    p_id || '/initial.png');
  UPDATE user_delivery_states
  SET initial_completed_date = p_initial_date, latest_fortune_slot_id = v_slot
  WHERE user_id = p_id;
END;
$$;

CREATE FUNCTION pg_temp.daily(p_user uuid) RETURNS fortune_slots
LANGUAGE sql AS $$
  SELECT * FROM fortune_slots WHERE user_id = p_user AND slot_kind = 'daily'
  ORDER BY publish_date DESC LIMIT 1
$$;

CREATE FUNCTION pg_temp.daily_count(p_user uuid) RETURNS bigint
LANGUAGE sql AS $$ SELECT count(*) FROM fortune_slots WHERE user_id = p_user AND slot_kind = 'daily' $$;

CREATE FUNCTION pg_temp.latest(p_user uuid, p_now timestamptz) RETURNS jsonb
LANGUAGE sql AS $$ SELECT get_latest_fortune(p_user, p_now) $$;

-- Claim + confirm with a fixed body. Returns the complete_* result.
CREATE FUNCTION pg_temp.run(p_user uuid, p_claim_at timestamptz, p_done_at timestamptz,
  p_lease integer DEFAULT 7200) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_claim jsonb := claim_daily_fortune_slot(p_user, 'notice', 'fields', p_lease, p_claim_at);
BEGIN
  IF NOT (v_claim->>'claimed')::boolean THEN
    RETURN v_claim;
  END IF;
  RETURN complete_daily_fortune_slot((v_claim->>'slot_id')::uuid, p_user, (v_claim->>'run_token')::uuid,
    (v_claim->>'generation')::bigint, '看板を見上げている。', 'llm', NULL, 'notice', 'fields', p_done_at);
END;
$$;

-- ============================================================================
-- 1. Publish time draw (08:00 <= t < 22:00, 5-minute marks, at least 45 minutes ahead)
-- ============================================================================

SELECT is(otuge_pick_daily_publish_at('2026-12-12', '2026-12-12 00:05+09', 0),
  '2026-12-12 08:00+09'::timestamptz, 'The earliest publish time is 08:00 JST');
SELECT is(otuge_pick_daily_publish_at('2026-12-12', '2026-12-12 00:05+09', 0.9999),
  '2026-12-12 21:55+09'::timestamptz, 'The latest publish time is 21:55 JST (before 22:00)');
SELECT is(otuge_pick_daily_publish_at('2026-12-12', '2026-12-12 00:05+09', :r1800),
  '2026-12-12 18:00+09'::timestamptz, 'The fixed random value selects 18:00 JST');
SELECT is(otuge_pick_daily_publish_at('2026-12-12', '2026-12-12 21:10+09', 0),
  '2026-12-12 21:55+09'::timestamptz, 'At 21:10 only 21:55 is still 45 minutes ahead');
SELECT ok(otuge_pick_daily_publish_at('2026-12-12', '2026-12-12 21:10:30+09', 0) IS NULL,
  'From 21:10:30 no publish time is left today');
SELECT is(otuge_pick_daily_publish_at('2026-12-12', '2026-12-12 12:01+09', 0),
  '2026-12-12 12:50+09'::timestamptz, 'A late reservation rounds up to the next 5-minute mark');
SELECT ok(NOT EXISTS (
    SELECT 1 FROM generate_series(0, 999) AS s(n)
    WHERE NOT (
      (otuge_pick_daily_publish_at('2026-12-12', '2026-12-12 00:05+09', s.n / 1000.0) AT TIME ZONE 'Asia/Tokyo')::time
        BETWEEN time '08:00' AND time '21:55'
      AND extract(epoch FROM otuge_pick_daily_publish_at('2026-12-12', '2026-12-12 00:05+09', s.n / 1000.0))::bigint % 300 = 0
    )
  ), 'Every drawn time is a 5-minute mark within 08:00..21:55 JST');

-- ============================================================================
-- 2. Reservation: once per user and JST day, never on the initial success day
-- ============================================================================

SELECT pg_temp.completed_user(:'a', '2026-12-11');

SELECT is(reserve_daily_fortune_slot(:'a', '2026-12-11 12:00+09', 0)->>'reason', 'initial_not_before_today',
  'No daily slot on the initial success day');
SELECT is(run_daily_fortune_maintenance('notice', 'fields', 500, '2026-12-11 23:59+09')->>'reserved', '0',
  'The batch reserves nothing on the initial success day');
SELECT is(pg_temp.daily_count(:'a'), 0::bigint, 'No daily row exists on the initial success day');

SELECT reserve_daily_fortune_slot(:'a', '2026-12-12 00:05+09', :r1800) AS res_a \gset
SELECT is(:'res_a'::jsonb->>'reserved', 'true', 'A: the 12/12 slot is reserved after midnight');
SELECT is((pg_temp.daily(:'a')).status, 'scheduled', 'A: reserved slot is scheduled');
SELECT is((pg_temp.daily(:'a')).scheduled_publish_at, '2026-12-12 18:00+09'::timestamptz, 'A: publish at 18:00');
SELECT is((pg_temp.daily(:'a')).scheduled_generate_at, '2026-12-12 17:15+09'::timestamptz,
  'A: generation may start 45 minutes before');
SELECT is((pg_temp.daily(:'a')).publish_date, '2026-12-12'::date, 'A: publish day is 12/12');
SELECT is((pg_temp.daily(:'a')).target_date, '2026-12-13'::date, 'A: target day is the next day');
SELECT ok((pg_temp.daily(:'a')).avatar_version_id IS NULL AND (pg_temp.daily(:'a')).pose_version_id IS NULL
  AND (pg_temp.daily(:'a')).body IS NULL, 'A: inputs are not fixed at reservation');
SELECT is((pg_temp.daily(:'a')).generation, (SELECT generation FROM user_delivery_states WHERE user_id = :'a'),
  'A: the slot carries the current delivery generation');
SELECT is((SELECT last_daily_scheduled_date FROM user_delivery_states WHERE user_id = :'a'), '2026-12-12'::date,
  'A: the last reserved day is recorded');

SELECT is(reserve_daily_fortune_slot(:'a', '2026-12-12 00:06+09', 0)->>'reason', 'already_reserved_today',
  'A duplicate reservation (second Cron) is refused');
SELECT is(run_daily_fortune_maintenance('notice', 'fields', 500, '2026-12-12 00:06+09')->>'reserved', '0',
  'A repeated batch reserves nothing more');
SELECT is(pg_temp.daily_count(:'a'), 1::bigint, 'Still exactly one daily slot for A on 12/12');
SELECT throws_ok($$INSERT INTO fortune_slots (user_id, slot_kind, publish_date, target_date, scheduled_generate_at, scheduled_publish_at)
  VALUES ('00000000-0000-0000-0000-0000000006a1', 'daily', '2026-12-12', '2026-12-13', '2026-12-12 09:15+09', '2026-12-12 10:00+09')$$,
  '23505', NULL, 'The unique index also rejects a second 12/12 row');

-- ============================================================================
-- 3. Generation start window, inputs fixed at claim, publish exactly at the scheduled time
-- ============================================================================

-- Edit before the claim: the new profile is used. A's birthday is the target day (12/13), so the
-- age sent is the age on the target day (34), not on the claim day (33).
UPDATE profiles SET occupation = '編集後の職業', gender = 'その他', birth_date = '1992-12-13' WHERE user_id = :'a';

SELECT ok(NOT (:'a' = ANY(ARRAY(SELECT list_claimable_daily_fortune_users('notice', 'fields', 20, '2026-12-12 17:14:59+09')))),
  'A is not claimable before 17:15');
SELECT is(claim_daily_fortune_slot(:'a', 'notice', 'fields', 600, '2026-12-12 17:14:59+09')->>'reason', 'too_early',
  'Claim before the start window is refused');
SELECT ok(:'a' = ANY(ARRAY(SELECT list_claimable_daily_fortune_users('notice', 'fields', 20, '2026-12-12 17:15+09'))),
  'A is claimable from 17:15');

SELECT claim_daily_fortune_slot(:'a', 'notice', 'fields', 600, '2026-12-12 17:15+09') AS claim_a \gset
SELECT :'claim_a'::jsonb->>'slot_id' AS slot_a, :'claim_a'::jsonb->>'run_token' AS token_a,
       (:'claim_a'::jsonb->>'generation')::bigint AS gen_a \gset
SELECT is((SELECT pose_version_id FROM fortune_slots WHERE id = :'slot_a'),
  (public.otuge_pick_pose_version(:'slot_a')).id, 'Daily claim uses the two-stage picker');
SELECT is(:'claim_a'::jsonb->>'claimed', 'true', 'A: claimed at 17:15');
SELECT is(:'claim_a'::jsonb->>'target_date', '2026-12-13', 'A: the target moment is on 12/13');
SELECT is(:'claim_a'::jsonb->'profile_snapshot'->>'occupation', '編集後の職業',
  'A: an edit saved before the claim is used');
SELECT is(:'claim_a'::jsonb->'profile_snapshot'->>'gender', 'その他', 'A: gender is in the generation input');
SELECT is(:'claim_a'::jsonb->'profile_snapshot'->'age', '34'::jsonb, 'A: the age on the target day is in the input');
SELECT ok(NOT (:'claim_a'::jsonb->'profile_snapshot' ?| ARRAY['birth_date', 'birthDate', 'email']),
  'A: the birth date is never in the generation input');
SELECT ok((SELECT profile_snapshot::text NOT LIKE '%1992-12-13%' FROM fortune_generation_inputs
  WHERE fortune_slot_id = (:'claim_a'::jsonb->>'slot_id')::uuid), 'A: the frozen input has no birth date');
SELECT is(claim_daily_fortune_slot(:'a', 'notice', 'fields', 600, '2026-12-12 17:15:01+09')->>'reason', 'not_scheduled',
  'A duplicate claim (second Cron) gets no run right');
SELECT ok(NOT (:'a' = ANY(ARRAY(SELECT list_claimable_daily_fortune_users('notice', 'fields', 20, '2026-12-12 17:15:01+09')))),
  'A claimed slot is no longer listed');

-- Edit after the claim: the frozen input is not changed; the next day uses it.
UPDATE profiles SET occupation = '取得後の職業' WHERE user_id = :'a';
SELECT is((SELECT profile_snapshot->>'occupation' FROM fortune_generation_inputs WHERE fortune_slot_id = :'slot_a'),
  '編集後の職業', 'A: an edit after the claim does not change the frozen input');
SELECT ok(daily_fortune_can_generate(:'slot_a', :'a', :'token_a', :gen_a, 'notice', 'fields', '2026-12-12 17:16+09'),
  'A: the pre-send check passes for the current run');

SELECT complete_daily_fortune_slot(:'slot_a', :'a', :'token_a', :gen_a, '看板を見上げている。', 'llm', NULL,
  'notice', 'fields', '2026-12-12 17:20+09') AS done_a \gset
SELECT is(:'done_a'::jsonb->>'completed', 'true', 'A: body confirmed at 17:20');
SELECT is(:'done_a'::jsonb->>'published', 'false', 'A: not published before 18:00');
SELECT is((pg_temp.daily(:'a')).status, 'ready', 'A: slot is ready');
SELECT ok((SELECT profile_snapshot IS NULL FROM fortune_generation_inputs WHERE fortune_slot_id = :'slot_a'),
  'A: the profile copy is dropped once the body is fixed');
SELECT is(complete_daily_fortune_slot(:'slot_a', :'a', :'token_a', :gen_a, '別の本文。', 'llm', NULL,
  'notice', 'fields', '2026-12-12 17:21+09')->>'reason', 'stale_run', 'A second confirmation is refused');

SELECT isnt(pg_temp.latest(:'a', '2026-12-12 17:59:59+09')->'fortune'->>'id', :'slot_a',
  'A: the ready result is not visible just before 18:00');
SELECT is(publish_daily_fortune_slot(:'a', 'notice', 'fields', '2026-12-12 17:59:59+09')->>'reason', 'too_early',
  'A: publishing at 17:59:59 is refused');
SELECT is(run_daily_fortune_maintenance('notice', 'fields', 500, '2026-12-12 17:59:59+09')->>'published', '0',
  'The batch at 17:59:59 publishes nothing');
SELECT is(run_daily_fortune_maintenance('notice', 'fields', 500, '2026-12-12 18:00+09')->>'published', '1',
  'The batch at 18:00 publishes A');
SELECT is((pg_temp.daily(:'a')).status, 'published', 'A: slot is published');
SELECT is((pg_temp.daily(:'a')).published_at, '2026-12-12 18:00+09'::timestamptz, 'A: published at 18:00');
SELECT is(pg_temp.latest(:'a', '2026-12-12 18:00+09')->'fortune'->>'id', :'slot_a', 'A: the daily result is the latest');
SELECT is(pg_temp.latest(:'a', '2026-12-12 18:00+09')->'fortune'->>'publishDate', '2026-12-12', 'A: publishDate 12/12');
SELECT is(pg_temp.latest(:'a', '2026-12-12 18:00+09')->'fortune'->>'targetDate', '2026-12-13', 'A: targetDate 12/13');
SELECT is(run_daily_fortune_maintenance('notice', 'fields', 500, '2026-12-12 18:01+09')->>'published', '0',
  'A repeated batch does not publish again');
SELECT is(publish_daily_fortune_slot(:'a', 'notice', 'fields', '2026-12-12 18:01+09')->>'reason', 'not_ready',
  'A direct second publish is refused');

-- Retention: the replaced initial result is removed and its image is queued for Storage removal.
SELECT is((SELECT count(*) FROM fortune_slots WHERE user_id = :'a' AND slot_kind = 'initial'), 0::bigint,
  'A: the replaced initial result is collected');
SELECT ok(EXISTS (SELECT 1 FROM otuge_storage_deletions WHERE bucket_id = 'fortune-images' AND object_key = :'a' || '/initial.png'),
  'A: the replaced result image is queued for removal');
SELECT is((SELECT initial_completed_date FROM user_delivery_states WHERE user_id = :'a'), '2026-12-11'::date,
  'A: the initial success day is kept after the initial row is collected');
SELECT is(reserve_initial_fortune_slot(:'a', 'notice', 'fields', '2026-12-12 18:02+09')->>'outcome', 'initial_completed',
  'A: no new initial slot can be reserved after collection');

-- ============================================================================
-- 4. 21:59 / 22:00: publish before 22:00, discard from 22:00 (D-01)
-- ============================================================================

SELECT pg_temp.completed_user(:'b', '2026-12-11');
SELECT pg_temp.completed_user(:'c', '2026-12-11');
SELECT pg_temp.completed_user(:'d', '2026-12-11');
SELECT pg_temp.completed_user(:'e', '2026-12-11');
SELECT reserve_daily_fortune_slot(:'b', '2026-12-12 00:05+09', :r2155);
SELECT reserve_daily_fortune_slot(:'c', '2026-12-12 00:05+09', :r2155);
SELECT reserve_daily_fortune_slot(:'d', '2026-12-12 00:05+09', :r2155);
SELECT reserve_daily_fortune_slot(:'e', '2026-12-12 00:05+09', :r2155);
SELECT is((pg_temp.daily(:'b')).scheduled_publish_at, '2026-12-12 21:55+09'::timestamptz, 'B: publish at 21:55');

-- B: ready at 21:30, Cron delayed until 21:59:59 -> still published.
SELECT is(pg_temp.run(:'b', '2026-12-12 21:10+09', '2026-12-12 21:30+09')->>'published', 'false', 'B: ready at 21:30');
-- D: ready at 21:30, Cron down until 22:00 -> discarded.
SELECT is(pg_temp.run(:'d', '2026-12-12 21:10+09', '2026-12-12 21:30+09')->>'published', 'false', 'D: ready at 21:30');
-- C: the body arrives at 21:59:30 (after 21:55) -> published at once.
SELECT is(pg_temp.run(:'c', '2026-12-12 21:10+09', '2026-12-12 21:59:30+09')->>'published', 'true',
  'C: a body confirmed at 21:59 after the publish time is published at once');
-- E: generation start deadline (publish 21:55 -> start until the 21:25 minute).
SELECT ok(:'e' = ANY(ARRAY(SELECT list_claimable_daily_fortune_users('notice', 'fields', 20, '2026-12-12 21:25:59+09'))),
  'E: still claimable during 21:25');
SELECT ok(NOT (:'e' = ANY(ARRAY(SELECT list_claimable_daily_fortune_users('notice', 'fields', 20, '2026-12-12 21:26+09')))),
  'E: not claimable from 21:26');
SELECT is(claim_daily_fortune_slot(:'e', 'notice', 'fields', 600, '2026-12-12 21:26+09')->>'reason',
  'start_deadline_passed', 'E: a claim after the start deadline is refused');
SELECT run_daily_fortune_maintenance('notice', 'fields', 500, '2026-12-12 21:26+09');
SELECT is(pg_temp.daily_count(:'e'), 0::bigint, 'E: the slot that missed its start window is discarded');
SELECT is(reserve_daily_fortune_slot(:'e', '2026-12-12 21:27+09', 0)->>'reason', 'already_reserved_today',
  'E: the discarded day is not reserved again');

SELECT ok(publish_daily_fortune_slot(:'b', 'notice', 'fields', '2026-12-12 21:59:59+09')->>'published' = 'true',
  'B: publishing at 21:59:59 succeeds');
SELECT is(publish_daily_fortune_slot(:'d', 'notice', 'fields', '2026-12-12 22:00+09')->>'reason', 'publish_deadline_passed',
  'D: publishing at 22:00 is refused');
SELECT is((run_daily_fortune_maintenance('notice', 'fields', 500, '2026-12-12 22:00+09')->>'published')::int, 0,
  'The batch at 22:00 publishes nothing');
SELECT is(pg_temp.daily_count(:'d'), 0::bigint, 'D: the unpublished slot is discarded at 22:00');
SELECT isnt(pg_temp.latest(:'d', '2026-12-12 22:00+09')->'fortune'->>'publishDate', '2026-12-12',
  'D: no 12/12 daily result is visible');

-- A body confirmed at 22:00 is never published (and not retried).
SELECT pg_temp.completed_user(:'f', '2026-12-11');
SELECT reserve_daily_fortune_slot(:'f', '2026-12-12 00:05+09', :r2155);
SELECT is(pg_temp.run(:'f', '2026-12-12 21:10+09', '2026-12-12 22:00+09')->>'reason', 'publish_deadline_passed',
  'F: a body confirmed at 22:00 is refused');
SELECT is((pg_temp.daily(:'f')).status, 'failed', 'F: the run is failed (no retry)');
SELECT run_daily_fortune_maintenance('notice', 'fields', 500, '2026-12-12 22:01+09');
SELECT is(pg_temp.daily_count(:'f'), 0::bigint, 'F: the failed slot is discarded');

-- ============================================================================
-- 5. JST date crossing
-- ============================================================================

SELECT pg_temp.completed_user(:'g', '2026-12-11');
SELECT reserve_daily_fortune_slot(:'g', '2026-12-12 00:05+09', :r2155);
SELECT claim_daily_fortune_slot(:'g', 'notice', 'fields', 100000, '2026-12-12 21:10+09') AS claim_g \gset
SELECT ok(NOT daily_fortune_can_generate((:'claim_g'::jsonb->>'slot_id')::uuid, :'g', (:'claim_g'::jsonb->>'run_token')::uuid,
  (:'claim_g'::jsonb->>'generation')::bigint, 'notice', 'fields', '2026-12-13 00:01+09'),
  'G: the pre-send check fails after JST midnight');
SELECT is(complete_daily_fortune_slot((:'claim_g'::jsonb->>'slot_id')::uuid, :'g', (:'claim_g'::jsonb->>'run_token')::uuid,
  (:'claim_g'::jsonb->>'generation')::bigint, '本文。', 'llm', NULL, 'notice', 'fields', '2026-12-13 00:01+09')->>'reason',
  'publish_deadline_passed', 'G: a body arriving on the next JST day is not published');
SELECT is(claim_daily_fortune_slot(:'g', 'notice', 'fields', 600, '2026-12-13 00:02+09')->>'reason', 'no_slot',
  'G: the 12/12 slot is never claimed on 12/13');

SELECT run_daily_fortune_maintenance('notice', 'fields', 500, '2026-12-13 00:05+09') AS m13 \gset
SELECT ok((:'m13'::jsonb->>'reserved')::int >= 1, 'The 12/13 batch reserves the new day');
SELECT is((SELECT count(*) FROM fortune_slots WHERE slot_kind = 'daily' AND status <> 'published'
  AND publish_date = '2026-12-12'), 0::bigint, 'No unpublished 12/12 slot survives into 12/13');
SELECT is((pg_temp.daily(:'g')).publish_date, '2026-12-13'::date, 'G: a fresh 12/13 slot is reserved');
SELECT is((SELECT count(*) FROM fortune_slots WHERE user_id = :'a' AND slot_kind = 'daily'), 2::bigint,
  'A: the published 12/12 result is kept and one 12/13 slot is added');

-- ============================================================================
-- 6. Stop during generation, waiting to resume, resume day (D-02)
-- ============================================================================

SELECT pg_temp.completed_user(:'h', '2026-12-11');
SELECT reserve_daily_fortune_slot(:'h', '2026-12-12 00:05+09', :r1800);
SELECT claim_daily_fortune_slot(:'h', 'notice', 'fields', 600, '2026-12-12 17:15+09') AS claim_h \gset
SELECT set_delivery_enabled(:'h', false, '2026-12-12 17:16+09');
SELECT is(pg_temp.daily_count(:'h'), 0::bigint, 'H: the stop discards the generating daily slot');
SELECT ok(NOT daily_fortune_can_generate((:'claim_h'::jsonb->>'slot_id')::uuid, :'h', (:'claim_h'::jsonb->>'run_token')::uuid,
  (:'claim_h'::jsonb->>'generation')::bigint, 'notice', 'fields', '2026-12-12 17:17+09'),
  'H: the pre-send check rejects the run started before the stop');
SELECT is(complete_daily_fortune_slot((:'claim_h'::jsonb->>'slot_id')::uuid, :'h', (:'claim_h'::jsonb->>'run_token')::uuid,
  (:'claim_h'::jsonb->>'generation')::bigint, '本文。', 'llm', NULL, 'notice', 'fields', '2026-12-12 17:20+09')->>'reason',
  'stale_run', 'H: a result of the old generation is never confirmed');
SELECT is(pg_temp.latest(:'h', '2026-12-12 18:00+09'), '{"status": "stopped"}'::jsonb, 'H: stopped');

SELECT set_delivery_enabled(:'h', true, '2026-12-12 19:00+09');
SELECT is(reserve_daily_fortune_slot(:'h', '2026-12-12 19:01+09', 0)->>'reason', 'delivery_suspended',
  'H: nothing is reserved while waiting to resume (stopped day)');
SELECT is(pg_temp.latest(:'h', '2026-12-12 19:01+09'), '{"status": "stopped"}'::jsonb, 'H: waiting to resume shows stopped');

SELECT is(reserve_daily_fortune_slot(:'h', '2026-12-13 00:05+09', :r1800)->>'reserved', 'true',
  'H: the resume day gets a new slot');
SELECT is((pg_temp.daily(:'h')).generation, (SELECT generation FROM user_delivery_states WHERE user_id = :'h'),
  'H: the new slot carries the new generation');
SELECT is(pg_temp.latest(:'h', '2026-12-13 17:59+09'), '{"status": "waiting"}'::jsonb,
  'H: on the resume day the old result stays hidden (waiting)');
SELECT is(pg_temp.run(:'h', '2026-12-13 17:15+09', '2026-12-13 17:30+09')->>'completed', 'true', 'H: 12/13 body confirmed');
SELECT is(pg_temp.latest(:'h', '2026-12-13 17:59+09'), '{"status": "waiting"}'::jsonb,
  'H: still waiting until the new result is published');
SELECT is(publish_daily_fortune_slot(:'h', 'notice', 'fields', '2026-12-13 18:00+09')->>'published', 'true', 'H: published at 18:00 on 12/13');
SELECT is(pg_temp.latest(:'h', '2026-12-13 18:00+09')->>'status', 'published', 'H: the new result is shown');
SELECT is(pg_temp.latest(:'h', '2026-12-13 18:00+09')->'fortune'->>'publishDate', '2026-12-13', 'H: it is the 12/13 result');

-- A stopped user is never reserved by the batch.
SELECT pg_temp.completed_user(:'i', '2026-12-11');
SELECT set_delivery_enabled(:'i', false, '2026-12-11 20:00+09');
SELECT run_daily_fortune_maintenance('notice', 'fields', 500, '2026-12-12 00:05+09');
SELECT is(pg_temp.daily_count(:'i'), 0::bigint, 'I: no slot is reserved while stopped');

-- ============================================================================
-- 7. Expired run lease: never resent, the day is dropped
-- ============================================================================

SELECT pg_temp.completed_user(:'j', '2026-12-12');
SELECT is(reserve_daily_fortune_slot(:'j', '2026-12-12 20:00+09', 0)->>'reason', 'initial_not_before_today',
  'J: initial success day 12/12 has no daily slot');
SELECT reserve_daily_fortune_slot(:'j', '2026-12-13 00:05+09', :r1800);
SELECT claim_daily_fortune_slot(:'j', 'notice', 'fields', 30, '2026-12-13 17:15+09') AS claim_j \gset
SELECT is(complete_daily_fortune_slot((:'claim_j'::jsonb->>'slot_id')::uuid, :'j', (:'claim_j'::jsonb->>'run_token')::uuid,
  (:'claim_j'::jsonb->>'generation')::bigint, '本文。', 'llm', NULL, 'notice', 'fields', '2026-12-13 17:16+09')->>'reason',
  'stale_run', 'J: a result after the lease expired is refused');
SELECT ok(NOT (:'j' = ANY(ARRAY(SELECT list_claimable_daily_fortune_users('notice', 'fields', 20, '2026-12-13 17:16+09')))),
  'J: an expired run is not offered for another claim');
SELECT is(claim_daily_fortune_slot(:'j', 'notice', 'fields', 600, '2026-12-13 17:16+09')->>'reason', 'not_scheduled',
  'J: the same inputs are not claimed (and sent) again');
SELECT run_daily_fortune_maintenance('notice', 'fields', 500, '2026-12-13 17:16+09');
SELECT is(pg_temp.daily_count(:'j'), 0::bigint, 'J: the expired run is discarded');
SELECT is(reserve_daily_fortune_slot(:'j', '2026-12-13 17:17+09', 0)->>'reason', 'already_reserved_today',
  'J: the dropped day is not reserved again');

-- ============================================================================
-- 8. Consent changed before the claim: nothing is fixed or sent
-- ============================================================================

SELECT pg_temp.completed_user(:'k', '2026-12-11');
SELECT reserve_daily_fortune_slot(:'k', '2026-12-13 00:05+09', :r1800);
UPDATE llm_consents SET notice_version = 'old-notice' WHERE user_id = :'k';
SELECT is(claim_daily_fortune_slot(:'k', 'notice', 'fields', 600, '2026-12-13 17:15+09')->>'reason', 'consent_invalid',
  'K: no claim without the current consent');
SELECT is((SELECT count(*) FROM fortune_generation_inputs gi JOIN fortune_slots fs ON fs.id = gi.fortune_slot_id
  WHERE fs.user_id = :'k' AND fs.slot_kind = 'daily'), 0::bigint, 'K: no input is frozen');
SELECT run_daily_fortune_maintenance('notice', 'fields', 500, '2026-12-13 17:31+09');
SELECT is(pg_temp.daily_count(:'k'), 0::bigint, 'K: the slot is discarded after the start deadline');

-- Incomplete profile (no gender / birth date, e.g. registered before 0006): nothing is fixed or sent.
\set l '00000000-0000-0000-0000-000000000616'
SELECT pg_temp.completed_user(:'l', '2026-12-11');
UPDATE profiles SET gender = NULL, birth_date = NULL WHERE user_id = :'l';
SELECT reserve_daily_fortune_slot(:'l', '2026-12-13 00:05+09', :r1800);
SELECT is(claim_daily_fortune_slot(:'l', 'notice', 'fields', 600, '2026-12-13 17:15+09')->>'reason',
  'missing_requirements', 'L: no claim with an incomplete profile');
SELECT is((SELECT count(*) FROM fortune_generation_inputs WHERE user_id = :'l'
  AND fortune_slot_id = (pg_temp.daily(:'l')).id), 0::bigint, 'L: no input is frozen');
SELECT is((pg_temp.daily(:'l')).status, 'scheduled',
  'L: the slot stays scheduled without a run token (discarded after the start deadline)');

-- gender '回答しない': complete profile, but gender is not sent (age is).
\set m '00000000-0000-0000-0000-000000000617'
SELECT pg_temp.completed_user(:'m', '2026-12-11');
SELECT reserve_daily_fortune_slot(:'m', '2026-12-13 00:05+09', :r1800);
SELECT claim_daily_fortune_slot(:'m', 'notice', 'fields', 600, '2026-12-13 17:15+09') AS claim_m \gset
SELECT ok(NOT (:'claim_m'::jsonb->'profile_snapshot' ? 'gender'), 'M: gender 回答しない is not sent');
SELECT is(:'claim_m'::jsonb->'profile_snapshot'->'age', '36'::jsonb, 'M: the age is sent');

-- A consent row saved for the old field list (occupation/about only) freezes only those items.
\set n '00000000-0000-0000-0000-000000000618'
SELECT pg_temp.completed_user(:'n', '2026-12-11');
UPDATE llm_consents SET allowed_fields = ARRAY['occupation', 'about'] WHERE user_id = :'n';
SELECT reserve_daily_fortune_slot(:'n', '2026-12-13 00:05+09', :r1800);
SELECT claim_daily_fortune_slot(:'n', 'notice', 'fields', 600, '2026-12-13 17:15+09') AS claim_n \gset
SELECT is((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(:'claim_n'::jsonb->'profile_snapshot') AS k),
  ARRAY['about', 'occupation'], 'N: only the consented items are frozen');

-- ============================================================================
-- 9. Retention of avatars and uploads
-- ============================================================================

-- A: replace the avatar; the old one is still used by the latest result (12/12 daily) -> kept.
\set a_new '77777777-0000-0000-0000-0000000006a1'
\set a_old_unused '77777777-0000-0000-0000-0000000006a2'
\set a_upload_old '77777777-0000-0000-0000-0000000006a3'
\set a_upload_new '77777777-0000-0000-0000-0000000006a4'
SELECT avatar_version_id AS a_latest_avatar FROM fortune_slots
WHERE id = (SELECT latest_fortune_slot_id FROM user_delivery_states WHERE user_id = :'a') \gset
INSERT INTO avatar_versions (id, user_id, object_key, byte_size, status, registered_at)
VALUES (:'a_new', :'a', :'a' || '/avatar-2.gvrm', 12, 'ready', now()),
       (:'a_old_unused', :'a', :'a' || '/avatar-0.gvrm', 12, 'ready', now());
INSERT INTO avatar_versions (id, user_id, object_key, byte_size, status, created_at)
VALUES (:'a_upload_old', :'a', :'a' || '/upload-old.gvrm', 12, 'uploading', '2026-12-12 12:00+09'),
       (:'a_upload_new', :'a', :'a' || '/upload-new.gvrm', 12, 'uploading', '2026-12-13 12:00+09');
UPDATE profiles SET active_avatar_version_id = :'a_new' WHERE user_id = :'a';

SELECT ok(collect_fortune_garbage(100, '2026-12-13 18:30+09') >= 1, 'The sweep handles A');
SELECT ok(EXISTS (SELECT 1 FROM avatar_versions WHERE id = :'a_new'), 'A: the active avatar is kept');
SELECT ok(EXISTS (SELECT 1 FROM avatar_versions WHERE id = :'a_latest_avatar'),
  'A: the avatar of the latest result is kept');
SELECT ok(NOT EXISTS (SELECT 1 FROM avatar_versions WHERE id = :'a_old_unused'), 'A: an unreferenced avatar is removed');
SELECT ok(NOT EXISTS (SELECT 1 FROM avatar_versions WHERE id = :'a_upload_old'), 'A: an abandoned upload (> 24 h) is removed');
SELECT ok(EXISTS (SELECT 1 FROM avatar_versions WHERE id = :'a_upload_new'), 'A: a recent upload is kept');
SELECT ok(EXISTS (SELECT 1 FROM otuge_storage_deletions WHERE bucket_id = 'avatars' AND object_key = :'a' || '/avatar-0.gvrm'),
  'A: the removed avatar file is queued');
SELECT ok(NOT EXISTS (SELECT 1 FROM otuge_storage_deletions WHERE object_key = :'a' || '/avatar-2.gvrm'),
  'A: the active avatar file is not queued');

-- A slot in progress keeps its avatar: reserve and claim on 12/14 with the new avatar, then switch again.
SELECT reserve_daily_fortune_slot(:'a', '2026-12-14 00:05+09', :r1800);
SELECT claim_daily_fortune_slot(:'a', 'notice', 'fields', 7200, '2026-12-14 17:15+09') AS claim_a14 \gset
\set a_newer '77777777-0000-0000-0000-0000000006a5'
INSERT INTO avatar_versions (id, user_id, object_key, byte_size, status, registered_at)
VALUES (:'a_newer', :'a', :'a' || '/avatar-3.gvrm', 12, 'ready', now());
UPDATE profiles SET active_avatar_version_id = :'a_newer' WHERE user_id = :'a';
SELECT is((pg_temp.daily(:'a')).avatar_version_id::text, :'a_new',
  'A: the avatar switched before the claim is the one used');
SELECT collect_fortune_garbage(100, '2026-12-14 17:16+09');
SELECT is((pg_temp.daily(:'a')).avatar_version_id::text, :'a_new',
  'A: an avatar switch after the claim does not change the run');
SELECT ok(EXISTS (SELECT 1 FROM avatar_versions WHERE id = :'a_new'), 'A: the avatar of a slot in progress is kept');
SELECT ok(EXISTS (SELECT 1 FROM avatar_versions WHERE id = :'a_latest_avatar'),
  'A: the avatar of the latest result is still kept');

-- Publishing the 12/14 result replaces the 12/13 one: its row goes, then its avatar.
SELECT is(complete_daily_fortune_slot((:'claim_a14'::jsonb->>'slot_id')::uuid, :'a', (:'claim_a14'::jsonb->>'run_token')::uuid,
  (:'claim_a14'::jsonb->>'generation')::bigint, '本文。', 'llm', NULL, 'notice', 'fields', '2026-12-14 18:00+09')->>'published',
  'true', 'A: the 12/14 result is published at 18:00');
SELECT is((SELECT count(*) FROM fortune_slots WHERE user_id = :'a' AND status = 'published'), 1::bigint,
  'A: only the latest published result is kept');
SELECT ok(NOT EXISTS (SELECT 1 FROM avatar_versions WHERE id = :'a_latest_avatar'),
  'A: the avatar only the replaced result used is removed');
SELECT ok(EXISTS (SELECT 1 FROM avatar_versions WHERE id = :'a_new'), 'A: the avatar of the new latest result is kept');

-- The queue never hands out a key that a live row still uses.
INSERT INTO otuge_storage_deletions (bucket_id, object_key) VALUES ('avatars', :'a' || '/avatar-3.gvrm');
SELECT ok(NOT EXISTS (SELECT 1 FROM list_safe_storage_deletions(1000) WHERE object_key = :'a' || '/avatar-3.gvrm'),
  'A key still referenced is not listed for removal');
SELECT ok(EXISTS (SELECT 1 FROM list_safe_storage_deletions(1000) WHERE object_key = :'a' || '/avatar-0.gvrm'),
  'An unreferenced key is listed for removal');
SELECT is(ack_storage_deletions(ARRAY(SELECT id FROM otuge_storage_deletions WHERE object_key = :'a' || '/avatar-0.gvrm')), 1,
  'Removed keys are acknowledged');

-- D-02 retention: a stopped user's hidden latest result is kept internally.
SELECT ok(EXISTS (SELECT 1 FROM fortune_slots fs JOIN user_delivery_states d ON d.latest_fortune_slot_id = fs.id
  WHERE d.user_id = :'i'), 'I: the hidden latest result of a stopped user is kept');

-- ============================================================================
-- 9b. Consent withdrawn after the body is ready, before the publish time (review P1)
-- ============================================================================
-- Day 2026-12-14, publish 18:00. 17:15 claim, 17:16 ready, 17:30 consent changes, 18:00 due.
-- P: consent row removed. Q: required version raised (config v3), user still on the old one.
-- R: re-consented to v3 after the body was generated under the old version. S: control.
\set p '00000000-0000-0000-0000-000000000621'
\set q '00000000-0000-0000-0000-000000000622'
\set r '00000000-0000-0000-0000-000000000623'
\set s '00000000-0000-0000-0000-000000000624'
SELECT pg_temp.completed_user(u, '2026-12-11') FROM unnest(ARRAY[:'p', :'q', :'r', :'s']::uuid[]) AS u;
SELECT reserve_daily_fortune_slot(u, '2026-12-14 00:05+09', :r1800)
FROM unnest(ARRAY[:'p', :'q', :'r', :'s']::uuid[]) AS u \g /dev/null
SELECT is((SELECT count(*) FROM unnest(ARRAY[:'p', :'q', :'r', :'s']::uuid[]) AS u
  WHERE pg_temp.run(u, '2026-12-14 17:15+09', '2026-12-14 17:16+09')->>'completed' = 'true'), 4::bigint,
  'P1: four bodies are ready at 17:16');
SELECT latest_fortune_slot_id AS p_prev FROM user_delivery_states WHERE user_id = :'p' \gset
SELECT (pg_temp.daily(:'p')).id AS p_slot, (pg_temp.daily(:'q')).id AS q_slot, (pg_temp.daily(:'r')).id AS r_slot \gset

-- 17:30
DELETE FROM llm_consents WHERE user_id = :'p';
UPDATE llm_consents SET notice_version = 'notice-v3', allowed_fields_version = 'fields-v3' WHERE user_id = :'r';

-- 18:00: Q and R are checked against the raised version, P and S by the batch with the current one.
SELECT is(publish_daily_fortune_slot(:'q', 'notice-v3', 'fields-v3', '2026-12-14 18:00+09')->>'reason',
  'consent_invalid', 'P1 Q: not published when the required consent version was raised');
SELECT is(publish_daily_fortune_slot(:'r', 'notice-v3', 'fields-v3', '2026-12-14 18:00+09')->>'reason',
  'consent_invalid', 'P1 R: a body generated under the old version is not published after re-consent');
SELECT is((pg_temp.daily(:'q')).body, NULL, 'P1 Q: the unpublished body is cleared at once');
SELECT run_daily_fortune_maintenance('notice', 'fields', 500, '2026-12-14 18:00+09') AS m_p1 \gset
SELECT is((:'m_p1'::jsonb->>'published')::int, 1, 'P1: only the control user S is published at 18:00');
SELECT is((pg_temp.daily(:'s')).status, 'published', 'P1 S: consent intact, published on time');
SELECT is((SELECT count(*) FROM fortune_slots WHERE id IN (:'p_slot', :'q_slot', :'r_slot')), 0::bigint,
  'P1: the refused unpublished slots are discarded in the same run');
SELECT is((SELECT count(*) FROM fortune_generation_inputs WHERE fortune_slot_id IN (:'p_slot', :'q_slot', :'r_slot')),
  0::bigint, 'P1: their generation inputs are discarded too');
SELECT is((SELECT latest_fortune_slot_id FROM user_delivery_states WHERE user_id = :'p'), :'p_prev'::uuid,
  'P1 P: latest_fortune_slot_id is not switched');
SELECT ok((SELECT status = 'published' AND body IS NOT NULL FROM fortune_slots WHERE id = :'p_prev'),
  'P1 P: the previously published result is kept');
SELECT is((SELECT count(*) FROM otuge_storage_deletions WHERE object_key = :'p' || '/initial.png'), 0::bigint,
  'P1 P: the previous result''s image is not queued for deletion');
-- No resend: nothing is claimable or reservable for P again that day, and later runs change nothing.
SELECT run_daily_fortune_maintenance('notice', 'fields', 500, '2026-12-14 18:01+09');
SELECT is(pg_temp.daily_count(:'p'), 0::bigint, 'P1 P: no new slot the same day (one per day, no resend)');
SELECT is(reserve_daily_fortune_slot(:'p', '2026-12-14 18:02+09', 0)->>'reason', 'already_reserved_today',
  'P1 P: reservation is refused for the rest of the day');

-- Delivery stopped after ready (17:30): not published, the next generation is used after resume.
\set t '00000000-0000-0000-0000-000000000625'
SELECT pg_temp.completed_user(:'t', '2026-12-11');
SELECT reserve_daily_fortune_slot(:'t', '2026-12-14 00:05+09', :r1800);
SELECT is(pg_temp.run(:'t', '2026-12-14 17:15+09', '2026-12-14 17:16+09')->>'completed', 'true', 'T: ready at 17:16');
SELECT latest_fortune_slot_id AS t_prev, generation AS t_gen0 FROM user_delivery_states WHERE user_id = :'t' \gset
SELECT set_delivery_enabled(:'t', false, '2026-12-14 17:30+09');
SELECT is(publish_daily_fortune_slot(:'t', 'notice', 'fields', '2026-12-14 18:00+09')->>'published', 'false',
  'T: a ready body is not published after the stop');
SELECT is((SELECT latest_fortune_slot_id FROM user_delivery_states WHERE user_id = :'t'), :'t_prev'::uuid,
  'T: latest is unchanged');
-- Stop / resume twice: the generation only moves forward, and only the newest one is reserved.
SELECT set_delivery_enabled(:'t', true, '2026-12-14 19:00+09');
SELECT set_delivery_enabled(:'t', false, '2026-12-14 19:01+09');
SELECT set_delivery_enabled(:'t', true, '2026-12-14 19:02+09');
SELECT ok((SELECT generation > :t_gen0 FROM user_delivery_states WHERE user_id = :'t'), 'T: the generation moved forward');
SELECT is(reserve_daily_fortune_slot(:'t', '2026-12-15 00:05+09', :r1800)->>'reserved', 'true', 'T: resume day reserves');
SELECT is((pg_temp.daily(:'t')).generation, (SELECT generation FROM user_delivery_states WHERE user_id = :'t'),
  'T: the new slot carries the newest generation');
SELECT is(pg_temp.latest(:'t', '2026-12-15 17:59+09'), '{"status": "waiting"}'::jsonb,
  'T: waiting until the new result is published');

-- ============================================================================
-- 9c. Ineligible users do not occupy the generation batch (review P2)
-- ============================================================================
-- 25 users, same publish time 2026-12-16 18:00 (start window 17:15-17:30). Users 01-10 old consent,
-- 11-20 incomplete profile, 21-25 fully eligible. The ineligible slots get the smallest ids, so they
-- come first in the list order. Cron is simulated each minute with the production limit (20).
CREATE FUNCTION pg_temp.u25(i integer) RETURNS uuid LANGUAGE sql AS
  $$ SELECT ('00000000-0000-0000-0000-0000000025' || lpad(i::text, 2, '0'))::uuid $$;
CREATE FUNCTION pg_temp.cron_claims(p_now timestamptz, p_limit integer DEFAULT 20) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE v uuid; n integer := 0;
BEGIN
  FOR v IN SELECT list_claimable_daily_fortune_users('notice', 'fields', p_limit, p_now) LOOP
    IF (claim_daily_fortune_slot(v, 'notice', 'fields', 7200, p_now)->>'claimed')::boolean THEN n := n + 1; END IF;
  END LOOP;
  RETURN n;
END $$;
SELECT pg_temp.completed_user(pg_temp.u25(i), '2026-12-11') FROM generate_series(1, 25) AS i;
UPDATE llm_consents SET notice_version = 'old-notice' WHERE user_id IN (SELECT pg_temp.u25(i) FROM generate_series(1, 10) i);
UPDATE profiles SET gender = NULL, birth_date = NULL WHERE user_id IN (SELECT pg_temp.u25(i) FROM generate_series(11, 20) i);
SELECT reserve_daily_fortune_slot(pg_temp.u25(i), '2026-12-16 00:05+09', :r1800) FROM generate_series(1, 25) AS i \g /dev/null
UPDATE fortune_slots SET id = ('00000000-0000-4000-8000-0000000000' || lpad(right(user_id::text, 2), 2, '0'))::uuid
WHERE slot_kind = 'daily' AND publish_date = '2026-12-16' AND user_id IN (SELECT pg_temp.u25(i) FROM generate_series(1, 20) i);

SELECT is(ARRAY(SELECT list_claimable_daily_fortune_users('notice', 'fields', 20, '2026-12-16 17:15+09') ORDER BY 1),
  ARRAY(SELECT pg_temp.u25(i) FROM generate_series(21, 25) i ORDER BY 1),
  'P2: the batch lists the five eligible users, not the ineligible head');
SELECT is(pg_temp.cron_claims('2026-12-16 17:15+09'), 5, 'P2: all five are claimed on the first run (17:15)');
SELECT is(pg_temp.cron_claims('2026-12-16 17:16+09'), 0, 'P2: a second run claims nothing (no double generation)');
SELECT is((SELECT count(*) FROM fortune_slots WHERE slot_kind = 'daily' AND publish_date = '2026-12-16'
  AND status = 'generating'), 5::bigint, 'P2: exactly the five eligible users are generating');
SELECT is((SELECT count(*) FROM fortune_generation_inputs gi JOIN fortune_slots fs ON fs.id = gi.fortune_slot_id
  WHERE fs.publish_date = '2026-12-16' AND fs.user_id IN (SELECT pg_temp.u25(i) FROM generate_series(1, 20) i)),
  0::bigint, 'P2: nothing is frozen for the ineligible users');
-- The claim still re-checks: an ineligible user handed over directly is refused.
SELECT is(claim_daily_fortune_slot(pg_temp.u25(1), 'notice', 'fields', 600, '2026-12-16 17:16+09')->>'reason',
  'consent_invalid', 'P2: the claim still refuses old consent');
SELECT is(claim_daily_fortune_slot(pg_temp.u25(11), 'notice', 'fields', 600, '2026-12-16 17:16+09')->>'reason',
  'missing_requirements', 'P2: the claim still refuses an incomplete profile');
-- Re-consent within the window: the user is listed and generated at the next run.
UPDATE llm_consents SET notice_version = 'notice' WHERE user_id = pg_temp.u25(1);
SELECT is(pg_temp.cron_claims('2026-12-16 17:20+09'), 1, 'P2: a user who re-consents in time is claimed');
-- After the start deadline the re-consented user is too late; still one slot per day.
UPDATE llm_consents SET notice_version = 'notice' WHERE user_id = pg_temp.u25(2);
SELECT is(pg_temp.cron_claims('2026-12-16 17:31+09'), 0, 'P2: nothing starts after the start deadline');
SELECT is(reserve_daily_fortune_slot(pg_temp.u25(21), '2026-12-16 17:32+09', 0)->>'reason', 'already_reserved_today',
  'P2: still one slot per user per day');
-- The batch size still bounds the work: with limit 2 the backlog is served across runs, in order.
\set v '00000000-0000-0000-0000-000000002600'
SELECT pg_temp.completed_user(('00000000-0000-0000-0000-00000000260' || i)::uuid, '2026-12-11') FROM generate_series(1, 5) AS i;
SELECT reserve_daily_fortune_slot(('00000000-0000-0000-0000-00000000260' || i)::uuid, '2026-12-17 00:05+09', :r1800)
FROM generate_series(1, 5) AS i \g /dev/null
SELECT is((SELECT count(*) FROM list_claimable_daily_fortune_users('notice', 'fields', 2, '2026-12-17 17:15+09')),
  2::bigint, 'P2: the list never exceeds the batch size');
SELECT is(pg_temp.cron_claims('2026-12-17 17:15+09', 2) + pg_temp.cron_claims('2026-12-17 17:16+09', 2)
  + pg_temp.cron_claims('2026-12-17 17:17+09', 2), 5, 'P2: with a small batch, all five start within three runs');

-- ============================================================================
-- 10. Privileges
-- ============================================================================

SELECT ok(NOT has_function_privilege('anon', 'public.run_daily_fortune_maintenance(text,text,integer,timestamptz)', 'EXECUTE'),
  'anon cannot run the maintenance');
SELECT ok(NOT has_function_privilege('authenticated', 'public.run_daily_fortune_maintenance(text,text,integer,timestamptz)', 'EXECUTE'),
  'authenticated cannot run the maintenance');
SELECT ok(NOT has_function_privilege('authenticated', 'public.claim_daily_fortune_slot(uuid,text,text,integer,timestamptz)', 'EXECUTE'),
  'authenticated cannot claim');
SELECT ok(NOT has_function_privilege('authenticated', 'public.complete_daily_fortune_slot(uuid,uuid,uuid,bigint,text,text,text,text,text,timestamptz)', 'EXECUTE'),
  'authenticated cannot confirm');
SELECT ok(NOT has_function_privilege('authenticated', 'public.collect_fortune_garbage(integer,timestamptz)', 'EXECUTE'),
  'authenticated cannot collect');
SELECT ok(NOT has_function_privilege('service_role', 'public.otuge_collect_user_garbage(uuid,timestamptz)', 'EXECUTE'),
  'The lock-dependent collector is not callable directly');
SELECT ok(NOT has_function_privilege('service_role', 'public.otuge_daily_user_is_generatable(uuid,text,text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.otuge_daily_user_is_generatable(uuid,text,text)', 'EXECUTE'),
  'The batch eligibility helper is internal');
SELECT ok(NOT has_function_privilege('authenticated', 'public.publish_daily_fortune_slot(uuid,text,text,timestamptz)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.list_claimable_daily_fortune_users(text,text,integer,timestamptz)', 'EXECUTE'),
  'authenticated cannot publish or list claimable users');
SELECT ok(has_function_privilege('service_role', 'public.run_daily_fortune_maintenance(text,text,integer,timestamptz)', 'EXECUTE'),
  'service_role can run the maintenance');
SELECT ok(has_function_privilege('service_role', 'public.list_safe_storage_deletions(integer)', 'EXECUTE'),
  'service_role can list queued files');
SELECT ok(NOT has_table_privilege('authenticated', 'public.otuge_storage_deletions', 'SELECT'),
  'authenticated cannot read the deletion queue');

SELECT set_config('request.jwt.claim.sub', :'a', true);
SELECT set_config('request.jwt.claims', json_build_object('sub', :'a', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*) FROM fortune_slots), 0::bigint, 'Owner JWT still cannot read fortune slots directly');
SELECT throws_ok($$SELECT run_daily_fortune_maintenance('notice', 'fields')$$, '42501', NULL, 'Owner JWT cannot call the maintenance');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
