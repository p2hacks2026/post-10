-- T022: delivery stop / next-day resume (0004_delivery_control.sql)
-- Simulated clock: every RPC receives p_now. JST = UTC+9.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap;
SET LOCAL search_path TO public, extensions;
SET LOCAL timezone TO 'UTC';
SELECT plan(121);

\set a '00000000-0000-0000-0000-0000000000d1'
\set b '00000000-0000-0000-0000-0000000000d2'
\set c '00000000-0000-0000-0000-0000000000d3'
\set e '00000000-0000-0000-0000-0000000000d4'
\set pose '99999999-0000-0000-0000-0000000000d1'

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

CREATE FUNCTION pg_temp.slot(p_user uuid) RETURNS fortune_slots
LANGUAGE sql AS $$ SELECT * FROM fortune_slots WHERE user_id = p_user AND slot_kind = 'initial' $$;

CREATE FUNCTION pg_temp.gen(p_user uuid) RETURNS bigint
LANGUAGE sql AS $$ SELECT generation FROM user_delivery_states WHERE user_id = p_user $$;

-- One active test pose (whole-day window) so claims are predictable.
UPDATE pose_versions SET is_active = false;
INSERT INTO pose_versions (id, pose_id, revision, asset_url, frame_seconds, description, draft_body,
  license_note, credit_text, is_active, window_start, window_end)
VALUES (:'pose', 'test_delivery', 1, '/examples/pose.fbx', 0.1, '配信テストのポーズ',
  '駅の階段で、ふと足元を見つめている。', 'test', 'test', true, NULL, NULL);

SELECT pg_temp.ready_user(:'a');
SELECT pg_temp.ready_user(:'b');

-- ============================================================================
-- 1. Stop while the initial run is generating: pause, invalidate, reject the old run
-- ============================================================================

SELECT is(reserve_initial_fortune_slot(:'a', 'notice', 'fields', '2026-12-10 01:00+00')->>'outcome',
  'reserved', 'A: initial slot reserved (12/10 10:00 JST)');
SELECT reserve_initial_fortune_slot(:'b', 'notice', 'fields', '2026-12-10 01:00+00');
SELECT claim_initial_fortune_slot(:'a', 'notice', 'fields', 600, '2026-12-10 01:00+00') AS claim \gset
SELECT :'claim'::jsonb->>'slot_id' AS slot_a, :'claim'::jsonb->>'run_token' AS token_a,
       (:'claim'::jsonb->>'generation')::bigint AS gen_a \gset
SELECT claim_initial_fortune_slot(:'b', 'notice', 'fields', 600, '2026-12-10 01:00+00') AS claim_b \gset
SELECT (pg_temp.slot(:'a')).target_at AS old_target_a \gset

SELECT set_delivery_enabled(:'a', false, '2026-12-10 01:01+00') AS stop1 \gset
SELECT is(:'stop1'::jsonb->>'outcome', 'stopped', 'Stop is applied immediately');
SELECT is(:'stop1'::jsonb->'enabled', 'false'::jsonb, 'Stop reports enabled=false');
SELECT is(:'stop1'::jsonb->'resumeOn', 'null'::jsonb, 'Stop has no resume date');
SELECT is((:'stop1'::jsonb->>'paused_initial')::int, 1, 'The generating initial slot is paused');
SELECT is((pg_temp.slot(:'a')).status, 'paused', 'Initial slot status is paused');
SELECT is((pg_temp.slot(:'a')).id::text, :'slot_a', 'The same initial slot ID is kept');
SELECT ok((pg_temp.slot(:'a')).run_token IS NULL AND (pg_temp.slot(:'a')).run_token_expires_at IS NULL,
  'The run token is invalidated');
SELECT is((pg_temp.slot(:'a')).pose_version_id::text, :'pose', 'The selected pose is kept for the resumed run');
SELECT is(pg_temp.gen(:'a'), (:gen_a + 1)::bigint, 'The delivery generation advances');
SELECT is((pg_temp.slot(:'a')).generation, (:gen_a + 1)::bigint, 'The paused slot carries the new generation');
SELECT is((SELECT count(*) FROM fortune_generation_inputs WHERE fortune_slot_id = :'slot_a'), 0::bigint,
  'Frozen inputs (profile copy) are discarded');

SELECT ok(NOT initial_fortune_can_generate(:'slot_a', :'a', :'token_a', :gen_a, 'notice', 'fields',
  '2026-12-10 01:02+00'), 'The pre-send check rejects the run started before the stop');
SELECT is(complete_initial_fortune_slot(:'slot_a', :'a', :'token_a', :gen_a, '予言', 'llm', NULL,
  'notice', 'fields', '2026-12-10 01:02+00')->>'reason', 'stale_run',
  'A result that arrives after the stop cannot be confirmed');
SELECT is(complete_initial_fortune_slot(:'slot_a', :'a', :'token_a', :gen_a + 1, '予言', 'llm', NULL,
  'notice', 'fields', '2026-12-10 01:02+00')->>'reason', 'stale_run',
  'Guessing the new generation with the old token is also rejected');
SELECT is(fail_initial_fortune_slot(:'slot_a', :'a', :'token_a', :gen_a)->>'reason', 'stale_run',
  'The old worker cannot overwrite the paused state with failed');
SELECT ok((pg_temp.slot(:'a')).status = 'paused' AND (pg_temp.slot(:'a')).body IS NULL
  AND (pg_temp.slot(:'a')).published_at IS NULL, 'Nothing was published or stored');
SELECT is(get_latest_fortune(:'a', '2026-12-10 01:02+00'), '{"status":"stopped"}'::jsonb,
  'Latest API reports stopped');

-- Other users are untouched.
SELECT is((pg_temp.slot(:'b')).status, 'generating', 'B: in-flight run continues');
SELECT is(pg_temp.gen(:'b'), 1::bigint, 'B: generation unchanged');
SELECT is(complete_initial_fortune_slot((:'claim_b'::jsonb->>'slot_id')::uuid, :'b',
  (:'claim_b'::jsonb->>'run_token')::uuid, 1, '予言', 'llm', NULL, 'notice', 'fields',
  '2026-12-10 01:02+00')->>'completed', 'true', 'B: can still publish');

-- ============================================================================
-- 2. While stopped: repeat, no generation paths open
-- ============================================================================

SELECT set_delivery_enabled(:'a', false, '2026-12-10 02:00+00') AS stop2 \gset
SELECT is(:'stop2'::jsonb->>'outcome', 'unchanged', 'Repeated stop is idempotent');
SELECT is(pg_temp.gen(:'a'), (:gen_a + 1)::bigint, 'Repeated stop does not advance the generation again');
SELECT is(reserve_initial_fortune_slot(:'a', 'notice', 'fields', '2026-12-10 02:00+00')->>'should_dispatch',
  'false', 'Saving registration while stopped starts nothing');
SELECT is(claim_initial_fortune_slot(:'a', 'notice', 'fields', 60, '2026-12-10 02:00+00')->>'reason',
  'delivery_suspended', 'No claim while stopped');
SELECT is(retry_failed_initial_fortune_slot(:'a', 'notice', 'fields', '2026-12-10 02:00+00')->>'reason',
  'delivery_suspended', 'No manual retry while stopped');
SELECT is((SELECT count(*) FROM resume_due_initial_fortune_slots('notice', 'fields', 50, '2026-12-10 02:00+00')
  WHERE resume_due_initial_fortune_slots = :'a'), 0::bigint, 'The sweep does not resume a stopped user');

-- ============================================================================
-- 3. Resume: register tomorrow (JST) only; repeats never postpone it
-- ============================================================================

-- 12/10 23:59 JST = 12/10 14:59 UTC
SELECT set_delivery_enabled(:'a', true, '2026-12-10 14:59+00') AS resume1 \gset
SELECT is(:'resume1'::jsonb->>'outcome', 'resumed', 'Resume is accepted');
SELECT is(:'resume1'::jsonb->>'resumeOn', '2026-12-11', 'Resume at 23:59 JST starts the next JST day');
SELECT is(:'resume1'::jsonb->'enabled', 'true'::jsonb, 'Resume reports enabled=true');
SELECT is((pg_temp.slot(:'a')).status, 'paused', 'Resume itself does not schedule generation');
SELECT is(set_delivery_enabled(:'a', true, '2026-12-10 14:59:30+00')->>'resumeOn', '2026-12-11',
  'Repeated resume on the same day keeps the date');
-- 12/11 00:01 JST: the old request replayed after midnight must not push the date to 12/12.
SELECT is(set_delivery_enabled(:'a', true, '2026-12-10 15:01+00')->>'outcome', 'unchanged',
  'Resume replayed after JST midnight is a no-op');
SELECT is((SELECT resume_on FROM user_delivery_states WHERE user_id = :'a'), '2026-12-11'::date,
  'The stored resume date is not postponed');

-- JST boundary: 12/10 23:59:59 JST is still before the resume day.
SELECT is(get_latest_fortune(:'a', '2026-12-10 14:59:59+00'), '{"status":"stopped"}'::jsonb,
  'Waiting for resume hides the latest fortune (D-02)');
SELECT is(claim_initial_fortune_slot(:'a', 'notice', 'fields', 60, '2026-12-10 14:59:59+00')->>'reason',
  'delivery_suspended', 'No claim on the resume-request day');
SELECT is(retry_failed_initial_fortune_slot(:'a', 'notice', 'fields', '2026-12-10 14:59:59+00')->>'reason',
  'delivery_suspended', 'No retry on the resume-request day');
SELECT is((SELECT count(*) FROM resume_due_initial_fortune_slots('notice', 'fields', 50, '2026-12-10 14:59:59+00')),
  0::bigint, 'The sweep resumes nothing before 00:00 JST');
SELECT is(otuge_delivery_view((SELECT d FROM user_delivery_states d WHERE user_id = :'a'), '2026-12-10'),
  '{"enabled": true, "resumeOn": "2026-12-11", "active": false}'::jsonb, 'View: waiting for resume');
SELECT is(otuge_delivery_view((SELECT d FROM user_delivery_states d WHERE user_id = :'a'), '2026-12-11'),
  '{"enabled": true, "resumeOn": null, "active": true}'::jsonb, 'View: active from the resume day');

-- ============================================================================
-- 4. Resume day (12/11 00:00 JST): same initial slot, PR #37 date rule
-- ============================================================================

SELECT is(get_latest_fortune(:'a', '2026-12-10 15:00+00'), '{"status":"waiting"}'::jsonb,
  'From 00:00 JST the latest API is no longer stopped (nothing published yet)');
SELECT is(array_agg(u)::text, ARRAY[:'a']::uuid[]::text,
  'The sweep resumes the paused slot at 00:00 JST')
FROM resume_due_initial_fortune_slots('notice', 'fields', 50, '2026-12-10 15:00+00') AS u;
SELECT ok((pg_temp.slot(:'a')).status = 'scheduled' AND (pg_temp.slot(:'a')).id = :'slot_a'::uuid,
  'The same initial slot is scheduled again');
SELECT is((pg_temp.slot(:'a')).generation, pg_temp.gen(:'a'), 'Scheduled with the current generation');
SELECT is((SELECT count(*) FROM resume_due_initial_fortune_slots('notice', 'fields', 50, '2026-12-10 15:01+00')),
  0::bigint, 'A second sweep does nothing');

SELECT claim_initial_fortune_slot(:'a', 'notice', 'fields', 600, '2026-12-10 15:05+00') AS claim2 \gset
SELECT is(:'claim2'::jsonb->>'claimed', 'true', 'The resumed slot can be claimed');
SELECT is(:'claim2'::jsonb->>'slot_id', :'slot_a', 'Same slot');
SELECT is((pg_temp.slot(:'a')).pose_version_id::text, :'pose', 'Same pose');
SELECT is(:'claim2'::jsonb->>'target_date', '2026-12-12', 'New target day = the day after the resumed run');
SELECT isnt((pg_temp.slot(:'a')).target_at, :'old_target_a'::timestamptz,
  'The old moment (12/11) is not reused after crossing the date');
SELECT is(complete_initial_fortune_slot(:'slot_a', :'a', (:'claim2'::jsonb->>'run_token')::uuid,
  (:'claim2'::jsonb->>'generation')::bigint, '予言', 'llm', NULL, 'notice', 'fields',
  '2026-12-10 15:06+00')->>'completed', 'true', 'The resumed run publishes');
SELECT ok((pg_temp.slot(:'a')).publish_date = '2026-12-11' AND (pg_temp.slot(:'a')).target_date = '2026-12-12',
  'Published on the resume day, targeting the next day');
SELECT is(get_latest_fortune(:'a', '2026-12-10 15:07+00')->>'status', 'published', 'Latest is visible');
SELECT (pg_temp.slot(:'a')).body AS body_a, get_latest_fortune(:'a', '2026-12-10 15:07+00') AS latest_a \gset

-- ============================================================================
-- 5. Stop after publication: hide but keep; never show it again after resuming (D-02)
-- ============================================================================

INSERT INTO fortune_slots (user_id, slot_kind, status, publish_date, target_date,
  scheduled_generate_at, scheduled_publish_at)
VALUES (:'a', 'daily', 'scheduled', '2026-12-12', '2026-12-13', '2026-12-12 00:00+00', '2026-12-12 00:30+00');
INSERT INTO fortune_slots (user_id, slot_kind, status, publish_date, target_date,
  scheduled_generate_at, scheduled_publish_at, avatar_version_id, pose_version_id, body, body_source)
SELECT :'a', 'daily', 'ready', '2026-12-13', '2026-12-14', '2026-12-13 00:00+00', '2026-12-13 00:30+00',
  avatar_version_id, pose_version_id, '通常分', 'llm'
FROM fortune_slots WHERE id = :'slot_a';
UPDATE user_delivery_states SET last_daily_scheduled_date = '2026-12-13' WHERE user_id = :'a';

-- 12/11 12:00 JST
SELECT set_delivery_enabled(:'a', false, '2026-12-11 03:00+00') AS stop3 \gset
SELECT is((:'stop3'::jsonb->>'paused_initial')::int, 0, 'A published initial slot is not paused');
SELECT is((:'stop3'::jsonb->>'discarded_daily')::int, 2, 'Unpublished daily slots are discarded');
SELECT is((SELECT count(*) FROM fortune_slots WHERE user_id = :'a' AND slot_kind = 'daily'), 0::bigint,
  'No unpublished daily slot remains');
SELECT is((SELECT last_daily_scheduled_date FROM user_delivery_states WHERE user_id = :'a'), '2026-12-13'::date,
  'The last reserved daily date is kept (no re-reservation of discarded days)');
SELECT ok((pg_temp.slot(:'a')).status = 'published' AND (pg_temp.slot(:'a')).body = :'body_a',
  'The published result is kept unchanged');
SELECT is((SELECT latest_fortune_slot_id FROM user_delivery_states WHERE user_id = :'a')::text, :'slot_a',
  'The latest ID is kept');
SELECT is(get_latest_fortune(:'a', '2026-12-11 03:01+00'), '{"status":"stopped"}'::jsonb,
  'Stopped hides the published latest fortune');
SELECT throws_ok($$UPDATE fortune_slots SET body = 'x' WHERE user_id = '00000000-0000-0000-0000-0000000000d1'
  AND slot_kind = 'initial'$$, '23514', NULL, 'Published content stays immutable');
SELECT throws_ok($$UPDATE fortune_slots SET generation = generation + 1
  WHERE user_id = '00000000-0000-0000-0000-0000000000d1' AND slot_kind = 'initial'$$, '23514', NULL,
  'The generation of a published slot is immutable (it decides visibility)');
SELECT ok((pg_temp.slot(:'a')).generation < pg_temp.gen(:'a'),
  'The stop leaves the published slot in an older generation');

SELECT is(set_delivery_enabled(:'a', true, '2026-12-11 03:05+00')->>'resumeOn', '2026-12-12',
  'Resume after publication starts 12/12');
SELECT is(get_latest_fortune(:'a', '2026-12-11 14:59:59+00'), '{"status":"stopped"}'::jsonb,
  'Still hidden at 12/11 23:59:59 JST (waiting for resume)');
SELECT is(get_latest_fortune(:'a', '2026-12-11 15:00+00'), '{"status":"waiting"}'::jsonb,
  'From 12/12 00:00 JST: waiting for a new result, the pre-stop fortune is not shown again');
SELECT is(get_latest_fortune(:'a', '2026-12-12 14:59:59+00'), '{"status":"waiting"}'::jsonb,
  'The pre-stop fortune stays hidden for the whole resume day');
SELECT ok((pg_temp.slot(:'a')).status = 'published' AND (pg_temp.slot(:'a')).body = :'body_a'
  AND (SELECT latest_fortune_slot_id FROM user_delivery_states WHERE user_id = :'a') = :'slot_a'::uuid,
  'The pre-stop result and the latest ID are still kept internally');

-- Stop while waiting for resume, then resume again on the same day: still the next day only.
SELECT is(set_delivery_enabled(:'a', false, '2026-12-11 04:00+00')->>'outcome', 'stopped',
  'Stop while waiting for resume');
SELECT is((SELECT resume_on FROM user_delivery_states WHERE user_id = :'a'), NULL::date,
  'Stop clears the pending resume date');
SELECT is(set_delivery_enabled(:'a', true, '2026-12-11 04:01+00')->>'resumeOn', '2026-12-12',
  'Resume again on the same day keeps the next day');
SELECT is(get_latest_fortune(:'a', '2026-12-11 15:00+00'), '{"status":"waiting"}'::jsonb,
  'After a second stop/resume the pre-stop fortune is still not shown');

-- A new result of the current generation is published after resuming (stands in for the future
-- daily run, which publishes with the current generation like complete_initial_fortune_slot).
INSERT INTO fortune_slots (user_id, slot_kind, status, generation, publish_date, target_date,
  scheduled_generate_at, scheduled_publish_at, avatar_version_id, pose_version_id, body, body_source,
  published_at)
SELECT :'a', 'daily', 'published', pg_temp.gen(:'a'), '2026-12-12', '2026-12-13',
  '2026-12-11 23:00+00', '2026-12-11 23:30+00', avatar_version_id, pose_version_id, '再開後の予言', 'llm',
  '2026-12-11 23:30+00'
FROM fortune_slots WHERE id = :'slot_a'
RETURNING id AS slot_new \gset
UPDATE user_delivery_states SET latest_fortune_slot_id = :'slot_new' WHERE user_id = :'a';
SELECT is(get_latest_fortune(:'a', '2026-12-11 23:29+00'), '{"status":"waiting"}'::jsonb,
  'Before the new publication time: still waiting');
SELECT is(get_latest_fortune(:'a', '2026-12-11 23:30+00')->'fortune'->>'id', :'slot_new',
  'The new result published after resuming is shown');
SELECT is(get_latest_fortune(:'a', '2026-12-11 23:30+00')->'fortune'->>'body', '再開後の予言',
  'It carries the new body');

-- Third cycle: stop and resume again; the post-resume result is hidden too and never comes back.
SELECT is(set_delivery_enabled(:'a', false, '2026-12-12 01:00+00')->>'outcome', 'stopped', 'Third stop');
SELECT is(get_latest_fortune(:'a', '2026-12-12 01:01+00'), '{"status":"stopped"}'::jsonb,
  'Third stop hides the post-resume result');
SELECT is(set_delivery_enabled(:'a', true, '2026-12-12 01:05+00')->>'resumeOn', '2026-12-13',
  'Third resume starts 12/13');
SELECT is(get_latest_fortune(:'a', '2026-12-12 14:59:59+00'), '{"status":"stopped"}'::jsonb,
  'Third cycle: still stopped at 12/12 23:59:59 JST');
SELECT is(get_latest_fortune(:'a', '2026-12-12 15:00+00'), '{"status":"waiting"}'::jsonb,
  'Third cycle: from 12/13 00:00 JST neither older result is shown');
SELECT is((SELECT count(*) FROM fortune_slots WHERE user_id = :'a' AND status = 'published'), 2::bigint,
  'Both published results are kept internally');

-- ============================================================================
-- 6. Stop after the body was confirmed but before publication (ready), and from failed
-- ============================================================================

SELECT pg_temp.ready_user(:'c');
SELECT reserve_initial_fortune_slot(:'c', 'notice', 'fields', '2026-12-10 01:00+00');
SELECT claim_initial_fortune_slot(:'c', 'notice', 'fields', 600, '2026-12-10 01:00+00') AS claim_c \gset
UPDATE fortune_slots SET status = 'ready', body = '確定済みの本文', body_source = 'llm'
WHERE user_id = :'c' AND slot_kind = 'initial';
SELECT is((set_delivery_enabled(:'c', false, '2026-12-10 01:01+00')->>'paused_initial')::int, 1,
  'C: a ready (unpublished) initial slot is paused');
SELECT ok((pg_temp.slot(:'c')).status = 'paused' AND (pg_temp.slot(:'c')).body IS NULL
  AND (pg_temp.slot(:'c')).body_source IS NULL, 'C: the unpublished body is discarded');
SELECT is((SELECT latest_fortune_slot_id FROM user_delivery_states WHERE user_id = :'c'), NULL::uuid,
  'C: nothing became the latest result');

SELECT pg_temp.ready_user(:'e');
SELECT reserve_initial_fortune_slot(:'e', 'notice', 'fields', '2026-12-10 01:00+00');
SELECT claim_initial_fortune_slot(:'e', 'notice', 'fields', 600, '2026-12-10 01:00+00') AS claim_e \gset
SELECT fail_initial_fortune_slot((:'claim_e'::jsonb->>'slot_id')::uuid, :'e',
  (:'claim_e'::jsonb->>'run_token')::uuid, 1);
SELECT is((set_delivery_enabled(:'e', false, '2026-12-10 01:01+00')->>'paused_initial')::int, 1,
  'E: a failed initial slot is paused');
SELECT set_delivery_enabled(:'e', true, '2026-12-10 01:02+00');

-- Consent became outdated while stopped: the sweep keeps the slot paused until consent is renewed.
SELECT set_delivery_enabled(:'c', true, '2026-12-10 01:02+00');
SELECT is((SELECT count(*) FROM resume_due_initial_fortune_slots('notice-v2', 'fields', 50, '2026-12-10 15:00+00')
  WHERE resume_due_initial_fortune_slots IN (:'c', :'e')), 0::bigint,
  'Without valid consent the paused slots stay paused');
SELECT is((pg_temp.slot(:'c')).status, 'paused', 'C: still paused');
SELECT is(save_llm_consent_and_reserve_initial(:'c', 'notice-v2', 'fields', ARRAY['occupation', 'about'],
  '2026-12-10 15:10+00')->>'outcome', 'resumed_scheduled', 'C: renewed consent resumes the same slot');
SELECT is((pg_temp.slot(:'c')).status, 'scheduled', 'C: scheduled again');
SELECT is(array_agg(u)::text, ARRAY[:'e']::uuid[]::text, 'E: the sweep resumes the failed-then-paused slot')
FROM resume_due_initial_fortune_slots('notice', 'fields', 50, '2026-12-10 15:00+00') AS u;

-- Registration completed while stopped: no slot then; the sweep reserves it from the resume day.
\set f '00000000-0000-0000-0000-0000000000d5'
SELECT pg_temp.ready_user(:'f');
SELECT set_delivery_enabled(:'f', false, '2026-12-10 01:00+00');
SELECT is(reserve_initial_fortune_slot(:'f', 'notice', 'fields', '2026-12-10 01:01+00')->>'outcome',
  'delivery_suspended', 'F: last requirement while stopped reserves nothing');
SELECT set_delivery_enabled(:'f', true, '2026-12-10 01:02+00');
SELECT is((SELECT count(*) FROM resume_due_initial_fortune_slots('notice', 'fields', 50, '2026-12-10 14:59+00')
  WHERE resume_due_initial_fortune_slots = :'f'), 0::bigint, 'F: nothing before the resume day');
SELECT is((SELECT count(*) FROM resume_due_initial_fortune_slots('notice', 'fields', 50, '2026-12-10 15:00+00')
  WHERE resume_due_initial_fortune_slots = :'f'), 1::bigint, 'F: the sweep reserves the initial slot on the resume day');
SELECT is((pg_temp.slot(:'f')).status, 'scheduled', 'F: initial slot scheduled');

-- ============================================================================
-- 7. Storage follows the delivery state and the generation rule (D-02); active avatar stays readable
-- ============================================================================
-- Storage policies use the real clock (now()), so the published times are moved just before now().

\set av2 'aaaaaaaa-0000-0000-0000-0000000000d1'
\set av3 'aaaaaaaa-0000-0000-0000-0000000000d2'
INSERT INTO avatar_versions (id, user_id, object_key, byte_size, status, registered_at)
VALUES (:'av2', :'a', :'a' || '/avatar-2.gvrm', 12, 'ready', now()),
       (:'av3', :'a', :'a' || '/avatar-3.gvrm', 12, 'ready', now());
-- The active avatar is avatar-3, so the other avatars are readable only through a latest result.
UPDATE profiles SET active_avatar_version_id = :'av3' WHERE user_id = :'a';
SELECT (SELECT object_key FROM avatar_versions WHERE id = (pg_temp.slot(:'a')).avatar_version_id) AS old_avatar_key \gset
UPDATE user_delivery_states SET delivery_enabled = true, resume_on = NULL WHERE user_id = :'a';
UPDATE fortune_slots SET published_at = now() - interval '1 minute', prerendered_image_key = :'a' || '/initial.png'
WHERE id = :'slot_a';

-- 7a. Delivery is active again, but the latest ID still points to a pre-stop result.
UPDATE user_delivery_states SET latest_fortune_slot_id = :'slot_a' WHERE user_id = :'a';
SELECT is(get_latest_fortune(:'a')->>'status', 'waiting', 'Active again with only a pre-stop result: waiting');
SELECT set_config('request.jwt.claim.sub', :'a', true);
SELECT set_config('request.jwt.claims', json_build_object('sub', :'a', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
SELECT ok(NOT can_read_fortune_image_object('fortune-images', :'a' || '/initial.png'),
  'Active again: the pre-stop image is not readable');
SELECT ok(NOT can_read_avatar_object('avatars', :'old_avatar_key'),
  'Active again: an avatar reachable only through the pre-stop result is not readable');
SELECT ok(can_read_avatar_object('avatars', :'a' || '/avatar-3.gvrm'), 'The active avatar is readable');
RESET ROLE;

-- 7b. A result of the current generation (with avatar-2) becomes the latest.
INSERT INTO fortune_slots (user_id, slot_kind, status, generation, publish_date, target_date,
  scheduled_generate_at, scheduled_publish_at, avatar_version_id, pose_version_id, body, body_source,
  published_at, prerendered_image_key)
VALUES (:'a', 'daily', 'published', pg_temp.gen(:'a'), '2026-12-14', '2026-12-15',
  '2026-12-13 23:00+00', '2026-12-13 23:30+00', :'av2', :'pose', '現在の世代', 'llm',
  now() - interval '1 minute', :'a' || '/current.png')
RETURNING id AS slot_cur \gset
UPDATE user_delivery_states SET latest_fortune_slot_id = :'slot_cur' WHERE user_id = :'a';
SELECT is(get_latest_fortune(:'a')->'fortune'->>'id', :'slot_cur', 'The current-generation result is shown');
SET LOCAL ROLE authenticated;
SELECT ok(can_read_fortune_image_object('fortune-images', :'a' || '/current.png'),
  'Active: the current latest image is readable');
SELECT ok(can_read_avatar_object('avatars', :'a' || '/avatar-2.gvrm'),
  'Active: the avatar of the current latest is readable');
SELECT ok(NOT can_read_fortune_image_object('fortune-images', :'a' || '/initial.png'),
  'Active: the pre-stop image stays unreadable');
SELECT ok(NOT can_read_avatar_object('avatars', :'old_avatar_key'),
  'Active: the pre-stop avatar stays unreadable');
RESET ROLE;

-- 7c. Stop: everything reachable through the latest is closed; the active avatar stays readable.
SELECT set_delivery_enabled(:'a', false);
SET LOCAL ROLE authenticated;
SELECT ok(NOT can_read_fortune_image_object('fortune-images', :'a' || '/current.png'),
  'Stopped: latest image not readable');
SELECT ok(NOT can_read_avatar_object('avatars', :'a' || '/avatar-2.gvrm'),
  'Stopped: avatar reachable only through the latest is not readable');
SELECT ok(can_read_avatar_object('avatars', :'a' || '/avatar-3.gvrm'),
  'Stopped: the active avatar stays readable for editing');
RESET ROLE;

-- 7d. Resume: waiting for the resume day, then the resume day itself.
SELECT set_delivery_enabled(:'a', true);
SET LOCAL ROLE authenticated;
SELECT ok(NOT can_read_fortune_image_object('fortune-images', :'a' || '/current.png'),
  'Waiting for resume: latest image not readable');
RESET ROLE;
-- Simulate reaching the resume day (resume_on = today JST).
UPDATE user_delivery_states SET resume_on = (now() AT TIME ZONE 'Asia/Tokyo')::date WHERE user_id = :'a';
SELECT is(get_latest_fortune(:'a')->>'status', 'waiting', 'Resume day: the pre-stop result is not shown');
SET LOCAL ROLE authenticated;
SELECT ok(NOT can_read_fortune_image_object('fortune-images', :'a' || '/current.png'),
  'Resume day: the pre-stop image does not become readable again');
SELECT ok(NOT can_read_avatar_object('avatars', :'a' || '/avatar-2.gvrm'),
  'Resume day: the pre-stop avatar does not become readable again');
SELECT ok(can_read_avatar_object('avatars', :'a' || '/avatar-3.gvrm'),
  'Resume day: the active avatar is readable');

-- ============================================================================
-- 8. Access control: clients cannot call the delivery RPCs
-- ============================================================================

SELECT ok(NOT has_function_privilege('authenticated', 'public.set_delivery_enabled(uuid,boolean,timestamptz)', 'EXECUTE'),
  'Authenticated clients cannot change delivery for an arbitrary user');
SELECT ok(NOT has_function_privilege('authenticated',
  'public.resume_due_initial_fortune_slots(text,text,integer,timestamptz)', 'EXECUTE'),
  'Authenticated clients cannot run the resume sweep');
SELECT is((SELECT count(*) FROM user_delivery_states), 1::bigint, 'Owner JWT sees only its own delivery row');
SELECT throws_ok($$UPDATE user_delivery_states SET delivery_enabled = true$$, '42501', NULL,
  'Owner JWT cannot update the delivery row directly');
RESET ROLE;
SELECT ok(NOT has_function_privilege('anon', 'public.set_delivery_enabled(uuid,boolean,timestamptz)', 'EXECUTE'),
  'Anonymous clients cannot change delivery');
SELECT ok(NOT has_function_privilege('anon', 'public.otuge_delivery_view(public.user_delivery_states,date)', 'EXECUTE'),
  'Anonymous clients cannot call the view helper');
SELECT ok(has_function_privilege('service_role', 'public.set_delivery_enabled(uuid,boolean,timestamptz)', 'EXECUTE'),
  'service_role can change delivery');
SELECT ok(has_function_privilege('service_role',
  'public.resume_due_initial_fortune_slots(text,text,integer,timestamptz)', 'EXECUTE'),
  'service_role can run the resume sweep');
SELECT throws_ok($$SELECT set_delivery_enabled(NULL, true)$$, '22004', NULL, 'User is required');
SELECT throws_ok($$SELECT set_delivery_enabled('00000000-0000-0000-0000-0000000000d1', NULL)$$, '22004', NULL,
  'enabled is required');

SELECT * FROM finish();
ROLLBACK;
