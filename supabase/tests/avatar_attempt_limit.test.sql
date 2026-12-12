-- New avatar upload reservations per hour (0011_avatar_upload_attempts.sql).
-- Simulated clock: every call passes p_now. Values as otuge-api passes them: 2 unfinished, 30-minute
-- expiry, 20 new reservations per hour.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET LOCAL search_path TO public, extensions;
SET LOCAL timezone TO 'UTC';
SELECT plan(48);

\set a '00000000-0000-0000-0000-0000000011a1'
\set b '00000000-0000-0000-0000-0000000011b1'
\set c '00000000-0000-0000-0000-0000000011c1'
\set t0 '2026-12-12 12:00+09'

-- A registered user with a published fortune (both must survive everything below).
INSERT INTO auth.users (id) VALUES (:'a'), (:'b'), (:'c');
INSERT INTO avatar_versions (id, user_id, object_key, byte_size, status, registered_at, request_key)
VALUES ('00000000-0000-0000-0000-0000000011aa', :'a', :'a' || '/registered.gvrm', 12, 'ready', now(), 'registered');
UPDATE profiles SET active_avatar_version_id = '00000000-0000-0000-0000-0000000011aa' WHERE user_id = :'a';
INSERT INTO fortune_slots (id, user_id, slot_kind, status, avatar_version_id, pose_version_id, generation,
  publish_date, target_date, body, body_source, published_at)
SELECT '00000000-0000-0000-0000-0000000011fa', :'a', 'initial', 'published',
  '00000000-0000-0000-0000-0000000011aa', id, 1, '2026-12-12', '2026-12-13', '初回の予言', 'llm', '2026-12-12 10:00+09'
FROM pose_versions WHERE is_active ORDER BY id LIMIT 1;
UPDATE user_delivery_states SET initial_completed_date = '2026-12-12',
  latest_fortune_slot_id = '00000000-0000-0000-0000-0000000011fa' WHERE user_id = :'a';
CREATE TEMP TABLE latest_before AS SELECT get_latest_fortune(:'a', '2026-12-12 12:00+09') AS v;

CREATE FUNCTION pg_temp.reserve(p_user uuid, p_key text, p_now timestamptz) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT reserve_avatar_upload(p_user, p_key, 1024, 'application/octet-stream', 2, interval '30 minutes', p_now,
    20, interval '1 hour')
$$;
-- Reserve and immediately release (what a 422 at finish does), so the 2-unfinished limit stays clear.
CREATE FUNCTION pg_temp.attempt(p_user uuid, p_key text, p_now timestamptz) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  r := pg_temp.reserve(p_user, p_key, p_now);
  IF r->>'status' = 'reserved' THEN
    PERFORM release_avatar_upload(p_user, (r->>'upload_id')::uuid);
  END IF;
  RETURN r->>'status';
END $$;
CREATE FUNCTION pg_temp.attempts(p_user uuid) RETURNS bigint
LANGUAGE sql AS $$ SELECT count(*) FROM avatar_upload_attempts WHERE user_id = p_user $$;

-- 19 / 20 / 21. Attempts n = 1..19 at t0 + n minutes, each released as after a 422.
SELECT is((SELECT count(*) FROM (SELECT pg_temp.attempt(:'a', 'k' || n, :'t0'::timestamptz + n * interval '1 minute') s
  FROM generate_series(1, 19) n) x WHERE s = 'reserved'), 19::bigint, '19 new reservations are accepted');
SELECT is(pg_temp.attempts(:'a'), 19::bigint, 'Each accepted reservation is recorded, even after its release (422)');
SELECT is((SELECT count(*) FROM avatar_versions WHERE user_id = :'a' AND status = 'uploading'), 0::bigint,
  'Released reservations leave no unfinished row');
SELECT pg_temp.reserve(:'a', 'k20', :'t0'::timestamptz + interval '20 minutes') AS r20 \gset
SELECT is(:'r20'::jsonb->>'status', 'reserved', '20th new reservation is accepted');
SELECT is(:'r20'::jsonb->>'attempts', '20', 'The 20th reservation reports 20 attempts');
SELECT pg_temp.reserve(:'a', 'k21', :'t0'::timestamptz + interval '21 minutes') AS r21 \gset
SELECT is(:'r21'::jsonb->>'status', 'attempt_limit', '21st new reservation is refused');
SELECT is(:'r21'::jsonb->>'attempts', '20', 'Refusal reports the counted attempts');
SELECT is(:'r21'::jsonb->>'retry_after_seconds', '2400', 'Refusal says when the oldest attempt leaves the hour (40 min)');
SELECT is(pg_temp.attempts(:'a'), 20::bigint, 'A refused request is not recorded');
SELECT ok(NOT EXISTS (SELECT 1 FROM avatar_versions WHERE user_id = :'a' AND request_key = 'k21'),
  'A refused request creates no reservation');

-- Same-key retries are answered before both limits and never counted.
SELECT is(pg_temp.reserve(:'a', 'k20', :'t0'::timestamptz + interval '22 minutes'),
  jsonb_build_object('status', 'existing', 'upload_id', :'r20'::jsonb->>'upload_id', 'object_key', :'r20'::jsonb->>'object_key'),
  'Same key at the attempt limit returns the same reservation');
SELECT is(pg_temp.reserve(:'a', 'registered', :'t0'::timestamptz + interval '22 minutes')->>'upload_id',
  '00000000-0000-0000-0000-0000000011aa', 'The key of a registered avatar still returns it');
SELECT is(pg_temp.attempts(:'a'), 20::bigint, 'Same-key retries add no attempt');
SELECT is(pg_temp.reserve(:'a', 'k22', :'t0'::timestamptz + interval '23 minutes')->>'status', 'attempt_limit',
  'Repeated refusals stay refused');
SELECT is(pg_temp.attempts(:'a'), 20::bigint, 'Repeated refusals add no attempt');

-- The window: an attempt exactly 1 hour old no longer counts.
SELECT is(pg_temp.reserve(:'a', 'k23', :'t0'::timestamptz + interval '60 minutes 59 seconds')->>'status',
  'attempt_limit', '1 second before the 1st attempt leaves the hour: refused');
SELECT is(pg_temp.reserve(:'a', 'k23', :'t0'::timestamptz + interval '61 minutes')->>'status', 'reserved',
  'Exactly 1 hour after the 1st attempt: one more fits');
-- (k20 was 41 minutes old at that point, so the k23 reservation also released it as expired.)
SELECT ok(NOT EXISTS (SELECT 1 FROM avatar_versions WHERE id = (:'r20'::jsonb->>'upload_id')::uuid),
  'The expired k20 reservation was released by the k23 reservation');

-- The two limits together (user D, 18 earlier attempts in the window).
\set d '00000000-0000-0000-0000-0000000011d1'
\set d0 '2026-12-12 17:00+09'
INSERT INTO auth.users (id) VALUES (:'d');
INSERT INTO avatar_upload_attempts (user_id, created_at)
SELECT :'d', :'d0'::timestamptz - interval '10 minutes' FROM generate_series(1, 18);
SELECT is(pg_temp.reserve(:'d', 'd1', :'d0')->>'attempts', '19', 'D: 19th attempt reserved (1 unfinished)');
SELECT pg_temp.reserve(:'d', 'd2', :'d0') AS d2 \gset
SELECT is(:'d2'::jsonb->>'attempts', '20', 'D: 20th attempt reserved (2 unfinished)');
SELECT is(pg_temp.reserve(:'d', 'd3', :'d0')->>'status', 'limit_reached',
  'D: with 2 unfinished and 20 attempts, the 2-unfinished limit answers first');
SELECT ok(release_avatar_upload(:'d', (:'d2'::jsonb->>'upload_id')::uuid), 'D: d2 released (422)');
SELECT is(pg_temp.reserve(:'d', 'd3', :'d0')->>'status', 'attempt_limit',
  'D: with 1 unfinished, the 20-per-hour limit refuses');
SELECT is(pg_temp.attempts(:'d'), 20::bigint, 'D: neither refusal was recorded');

-- A request that waited for the lock can carry an older p_now (transaction start) than the attempt
-- the previous lock holder just recorded: that attempt must still count (no upper time bound).
\set e '00000000-0000-0000-0000-0000000011e1'
\set e0 '2026-12-12 18:00+09'
INSERT INTO auth.users (id) VALUES (:'e');
INSERT INTO avatar_upload_attempts (user_id, created_at)
SELECT :'e'::uuid, :'e0'::timestamptz - interval '10 minutes' FROM generate_series(1, 19)
UNION ALL SELECT :'e', :'e0'::timestamptz + interval '200 milliseconds';
SELECT is(pg_temp.reserve(:'e', 'e1', :'e0')->>'status', 'attempt_limit',
  'An attempt recorded just after this request''s p_now still counts');

-- After a 422 a new reservation is a new attempt; after a success the place is free but counted.
\set b0 '2026-12-12 15:00+09'
SELECT pg_temp.reserve(:'b', 'b1', :'b0') AS b1 \gset
INSERT INTO storage.objects (bucket_id, name, owner, metadata)
VALUES ('avatars', :'b1'::jsonb->>'object_key', :'b', '{"size": 1024}');
SELECT is(finish_avatar_upload(:'b', (:'b1'::jsonb->>'upload_id')::uuid, 'notice', 'fields', :'b0')->>'status', 'ready',
  'B registers an avatar');
SELECT is(pg_temp.attempt(:'b', 'b2', :'b0'::timestamptz + interval '1 minute'), 'reserved', 'B: a refused file (422)');
SELECT is(pg_temp.reserve(:'b', 'b3', :'b0'::timestamptz + interval '2 minutes')->>'attempts', '3',
  'B: the new reservation after the 422 is the 3rd attempt');
SELECT is(pg_temp.attempts(:'b'), 3::bigint, 'B: registered, released and unfinished reservations all count');

-- Users are independent.
SELECT is(pg_temp.attempts(:'c'), 0::bigint, 'C has no attempts while A is at the limit');
SELECT is(pg_temp.reserve(:'c', 'c1', :'t0'::timestamptz + interval '21 minutes')->>'status', 'reserved',
  'C can reserve while A is refused');

-- Records hold only the user and the time.
SELECT is((SELECT array_agg(column_name::text ORDER BY ordinal_position) FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'avatar_upload_attempts'),
  ARRAY['id', 'user_id', 'created_at'], 'Attempt records hold no request key, file name or size');

-- Cleanup by the collection run: rows older than 24 hours go, newer rows stay.
SELECT is(pg_temp.attempts(:'a'), 21::bigint, 'A has 21 attempts before the collection run');
SELECT collect_fortune_garbage(100, :'t0'::timestamptz + interval '24 hours 1 minute 30 seconds');
SELECT is((SELECT count(*) FROM avatar_upload_attempts WHERE user_id = :'a'
  AND created_at < :'t0'::timestamptz + interval '1 minute 30 seconds'), 0::bigint,
  'Attempts older than 24 hours are purged');
SELECT is((SELECT count(*) FROM avatar_upload_attempts WHERE user_id = :'a'), 20::bigint,
  'Attempts within 24 hours are kept');
SELECT collect_fortune_garbage(100, :'t0'::timestamptz + interval '26 hours');
SELECT is((SELECT count(*) FROM avatar_upload_attempts WHERE user_id IN (:'a', :'c')), 0::bigint,
  'All of A''s and C''s attempts are purged after 24 hours');
SELECT is(pg_temp.attempts(:'b'), 3::bigint, 'B''s newer attempts are kept');

-- Account deletion removes the records.
DELETE FROM auth.users WHERE id = :'b';
SELECT is((SELECT count(*) FROM avatar_upload_attempts WHERE user_id = :'b'), 0::bigint,
  'Deleting the account deletes its attempt records');

-- Registered avatar and published fortune are untouched.
SELECT is((SELECT status FROM avatar_versions WHERE id = '00000000-0000-0000-0000-0000000011aa'), 'ready',
  'Registered avatar is kept');
SELECT is((SELECT v FROM latest_before), get_latest_fortune(:'a', '2026-12-12 12:00+09'), 'Published fortune is unchanged');
SELECT is((SELECT status FROM fortune_slots WHERE id = '00000000-0000-0000-0000-0000000011fa'), 'published',
  'Published slot is kept');

-- Callers written for 0009 (without the new arguments) still reserve, with the default limit.
SELECT is(reserve_avatar_upload(:'c', 'old-caller', 1024, 'application/octet-stream', 2, interval '30 minutes',
  :'t0'::timestamptz + interval '30 hours')->>'status', 'reserved', 'The 0009 argument list still works');
SELECT is((SELECT count(*) FROM pg_proc WHERE proname = 'reserve_avatar_upload'), 1::bigint,
  'Only one reserve_avatar_upload exists (no ambiguous overload)');

-- Privileges.
SELECT ok(NOT has_table_privilege('authenticated', 'public.avatar_upload_attempts', 'SELECT'),
  'authenticated cannot read attempt records');
SELECT ok(NOT has_table_privilege('anon', 'public.avatar_upload_attempts', 'SELECT'), 'anon cannot read attempt records');
SELECT ok(NOT has_function_privilege('authenticated',
  'public.reserve_avatar_upload(uuid, text, bigint, text, integer, interval, timestamptz, integer, interval)', 'EXECUTE'),
  'authenticated cannot reserve directly');
SELECT ok(has_function_privilege('service_role',
  'public.reserve_avatar_upload(uuid, text, bigint, text, integer, interval, timestamptz, integer, interval)', 'EXECUTE'),
  'service_role can reserve');
SELECT ok(NOT has_function_privilege('service_role', 'public.otuge_purge_avatar_upload_attempts(timestamptz)', 'EXECUTE'),
  'The purge runs only inside the collection run');

SELECT * FROM finish();
ROLLBACK;
