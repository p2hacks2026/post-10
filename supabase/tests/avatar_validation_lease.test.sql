-- One GVRM validation at a time per upload (0013_avatar_validation_lease.sql).
-- Simulated clock: every call passes p_now. Lease 150 seconds (the value otuge-api passes).
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET LOCAL search_path TO public, extensions;
SET LOCAL timezone TO 'UTC';
SELECT plan(46);

\set a '00000000-0000-0000-0000-0000000013a1'
\set b '00000000-0000-0000-0000-0000000013b1'
\set c '00000000-0000-0000-0000-0000000013c1'
\set t0 '2026-12-12 12:00+09'

INSERT INTO auth.users (id) VALUES (:'a'), (:'b'), (:'c');

-- A registered avatar with a published fortune for A (both must survive everything below).
INSERT INTO avatar_versions (id, user_id, object_key, byte_size, status, registered_at, request_key)
VALUES ('00000000-0000-0000-0000-0000000013aa', :'a', :'a' || '/registered.gvrm', 12, 'ready', now(), 'registered');
UPDATE profiles SET active_avatar_version_id = '00000000-0000-0000-0000-0000000013aa' WHERE user_id = :'a';
INSERT INTO fortune_slots (id, user_id, slot_kind, status, avatar_version_id, pose_version_id, generation,
  publish_date, target_date, body, body_source, published_at)
SELECT '00000000-0000-0000-0000-0000000013fa', :'a', 'initial', 'published',
  '00000000-0000-0000-0000-0000000013aa', id, 1, '2026-12-12', '2026-12-13', '初回の予言', 'llm', '2026-12-12 10:00+09'
FROM pose_versions WHERE is_active ORDER BY id LIMIT 1;
UPDATE user_delivery_states SET initial_completed_date = '2026-12-12',
  latest_fortune_slot_id = '00000000-0000-0000-0000-0000000013fa' WHERE user_id = :'a';
CREATE TEMP TABLE latest_before AS SELECT get_latest_fortune(:'a', '2026-12-12 12:00+09') AS v;

CREATE FUNCTION pg_temp.reserve(p_user uuid, p_key text, p_now timestamptz) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT reserve_avatar_upload(p_user, p_key, 1024, 'application/octet-stream', 2, interval '30 minutes', p_now,
    20, interval '1 hour')
$$;
CREATE FUNCTION pg_temp.uploaded(p_user uuid, p_reservation jsonb) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO storage.objects (bucket_id, name, owner, metadata)
  VALUES ('avatars', p_reservation->>'object_key', p_user, '{"size": 1024}')
$$;
CREATE FUNCTION pg_temp.claim(p_user uuid, p_upload text, p_now timestamptz) RETURNS jsonb
LANGUAGE sql AS $$ SELECT claim_avatar_validation(p_user, p_upload::uuid, interval '150 seconds', p_now) $$;
CREATE FUNCTION pg_temp.finish(p_user uuid, p_upload text, p_token text, p_now timestamptz) RETURNS text
LANGUAGE sql AS $$
  SELECT finish_avatar_upload_leased(p_user, p_upload::uuid, p_token::uuid, 'notice', 'fields', p_now)->>'status'
$$;

-- 1. Normal finish: one claim, a second request sees in_progress, the holder registers.
SELECT pg_temp.reserve(:'a', 'a1', :'t0') AS a1 \gset
SELECT pg_temp.uploaded(:'a', :'a1');
SELECT :'a1'::jsonb->>'upload_id' AS a1id \gset
SELECT pg_temp.claim(:'a', :'a1id', :'t0') AS c1 \gset
SELECT is(:'c1'::jsonb->>'status', 'claimed', 'First finish claims the validation');
SELECT is(:'c1'::jsonb->>'object_key', :'a1'::jsonb->>'object_key', 'The claim returns the object to validate');
SELECT is((:'c1'::jsonb->>'byte_size')::int, 1024, 'The claim returns the reserved size');
SELECT pg_temp.claim(:'a', :'a1id', :'t0'::timestamptz + interval '1 second') AS c1b \gset
SELECT is(:'c1b'::jsonb->>'status', 'in_progress', 'A simultaneous finish sees in_progress (no second validation)');
SELECT is(:'c1b'::jsonb->>'retry_after_seconds', '149', 'in_progress says when the lease ends');
SELECT is((SELECT count(*) FROM avatar_validation_leases WHERE upload_id = :'a1id'::uuid), 1::bigint,
  'One lease per upload');
SELECT is(pg_temp.finish(:'a', :'a1id', gen_random_uuid()::text, :'t0'::timestamptz + interval '2 seconds'), 'lease_lost',
  'A request without the current token cannot register');
SELECT is((SELECT status FROM avatar_versions WHERE id = :'a1id'::uuid), 'uploading', '... and nothing changed');
SELECT is(pg_temp.finish(:'a', :'a1id', :'c1'::jsonb->>'token', :'t0'::timestamptz + interval '2 seconds'), 'ready',
  'The token holder registers the avatar');
SELECT ok(NOT EXISTS (SELECT 1 FROM avatar_validation_leases WHERE upload_id = :'a1id'::uuid), 'The lease is gone');
SELECT is((SELECT active_avatar_version_id FROM profiles WHERE user_id = :'a'), :'a1id'::uuid, 'The new avatar is active');

-- 2. Re-sent finish after success: no validation, same answer (idempotent).
SELECT is(pg_temp.claim(:'a', :'a1id', :'t0'::timestamptz + interval '3 seconds')->>'status', 'ready',
  'A re-sent finish needs no validation');
SELECT is(finish_avatar_upload(:'a', :'a1id'::uuid, 'notice', 'fields', :'t0'::timestamptz + interval '3 seconds')->>'status',
  'ready', 'finish_avatar_upload still answers ready');

-- 3. Refused file (422): the holder releases the reservation; others cannot.
SELECT pg_temp.reserve(:'a', 'a2', :'t0'::timestamptz + interval '1 minute') AS a2 \gset
SELECT :'a2'::jsonb->>'upload_id' AS a2id \gset
SELECT pg_temp.claim(:'a', :'a2id', :'t0'::timestamptz + interval '1 minute') AS c2 \gset
SELECT ok(NOT release_avatar_upload_leased(:'a', :'a2id'::uuid, gen_random_uuid()), 'A stale token cannot release');
SELECT ok(release_avatar_upload_leased(:'a', :'a2id'::uuid, (:'c2'::jsonb->>'token')::uuid), 'The holder releases (422)');
SELECT ok(NOT EXISTS (SELECT 1 FROM avatar_versions WHERE id = :'a2id'::uuid), 'The refused reservation is gone');
SELECT ok(NOT EXISTS (SELECT 1 FROM avatar_validation_leases WHERE upload_id = :'a2id'::uuid), 'Its lease went with it');
SELECT ok(EXISTS (SELECT 1 FROM otuge_storage_deletions WHERE object_key = :'a2'::jsonb->>'object_key'),
  'Its object is queued for deletion');
SELECT is(pg_temp.claim(:'a', :'a2id', :'t0'::timestamptz + interval '2 minutes')->>'status', 'not_found',
  'A later finish of the refused upload is not_found (404)');

-- 4. Storage error or missing file: the holder gives the lease back; the next finish validates at once.
SELECT pg_temp.reserve(:'a', 'a3', :'t0'::timestamptz + interval '3 minutes') AS a3 \gset
SELECT :'a3'::jsonb->>'upload_id' AS a3id \gset
SELECT pg_temp.claim(:'a', :'a3id', :'t0'::timestamptz + interval '3 minutes') AS c3 \gset
SELECT ok(NOT drop_avatar_validation_lease(:'a', :'a3id'::uuid, gen_random_uuid()), 'A stale token cannot drop the lease');
SELECT ok(drop_avatar_validation_lease(:'a', :'a3id'::uuid, (:'c3'::jsonb->>'token')::uuid), 'The holder drops it');
SELECT is(pg_temp.claim(:'a', :'a3id', :'t0'::timestamptz + interval '3 minutes 1 second')->>'status', 'claimed',
  'The next finish claims at once');

-- 5. A killed worker: the lease expires after 150 seconds; the stale holder cannot touch the new one.
SELECT pg_temp.uploaded(:'a', :'a3');
SELECT token AS stale FROM avatar_validation_leases WHERE upload_id = :'a3id'::uuid \gset
SELECT is(pg_temp.claim(:'a', :'a3id', :'t0'::timestamptz + interval '3 minutes 150 seconds')->>'status', 'in_progress',
  '1 second before the lease ends: still in_progress');
SELECT pg_temp.claim(:'a', :'a3id', :'t0'::timestamptz + interval '3 minutes 151 seconds') AS c4 \gset
SELECT is(:'c4'::jsonb->>'status', 'claimed', 'After 150 seconds a new finish takes over');
SELECT isnt(:'c4'::jsonb->>'token', :'stale', 'The new holder gets a new token');
SELECT is(pg_temp.finish(:'a', :'a3id', :'stale', :'t0'::timestamptz + interval '6 minutes'), 'lease_lost',
  'The stale holder cannot register');
SELECT ok(NOT release_avatar_upload_leased(:'a', :'a3id'::uuid, :'stale'::uuid), 'The stale holder cannot release');
SELECT ok(NOT drop_avatar_validation_lease(:'a', :'a3id'::uuid, :'stale'::uuid), 'The stale holder cannot drop the new lease');
SELECT is((SELECT token FROM avatar_validation_leases WHERE upload_id = :'a3id'::uuid)::text, :'c4'::jsonb->>'token',
  'The new lease is intact');
SELECT is(pg_temp.finish(:'a', :'a3id', :'c4'::jsonb->>'token', :'t0'::timestamptz + interval '6 minutes'), 'ready',
  'The new holder registers');

-- An expired lease that nobody took over is still honoured (the file cannot change after upload).
SELECT pg_temp.reserve(:'a', 'a4', :'t0'::timestamptz + interval '7 minutes') AS a4 \gset
SELECT :'a4'::jsonb->>'upload_id' AS a4id \gset
SELECT pg_temp.uploaded(:'a', :'a4');
SELECT pg_temp.claim(:'a', :'a4id', :'t0'::timestamptz + interval '7 minutes') AS c5 \gset
SELECT is(pg_temp.finish(:'a', :'a4id', :'c5'::jsonb->>'token', :'t0'::timestamptz + interval '12 minutes'), 'ready',
  'A slow holder whose lease was not taken over still registers');

-- 6. Expiry release vs validation: an expired reservation under an active lease is not released.
SELECT pg_temp.reserve(:'c', 'c1', :'t0') AS r1 \gset
SELECT :'r1'::jsonb->>'upload_id' AS r1id \gset
SELECT pg_temp.claim(:'c', :'r1id', :'t0'::timestamptz + interval '29 minutes') AS cl \gset
SELECT is(pg_temp.reserve(:'c', 'c2', :'t0'::timestamptz + interval '31 minutes')->>'released', '0',
  'A 31-minute-old reservation being validated is not released');
SELECT ok(EXISTS (SELECT 1 FROM avatar_versions WHERE id = :'r1id'::uuid), '... it is still there');
SELECT is(pg_temp.reserve(:'c', 'c3', :'t0'::timestamptz + interval '31 minutes')->>'status', 'limit_reached',
  'It still counts as unfinished');
SELECT pg_temp.reserve(:'c', 'c3', :'t0'::timestamptz + interval '32 minutes') AS r3 \gset
SELECT is(:'r3'::jsonb->>'released', '1', 'Once its lease has expired (31.5 min), the next reservation releases it');
SELECT ok(NOT EXISTS (SELECT 1 FROM avatar_validation_leases WHERE upload_id = :'r1id'::uuid), 'The lease went with it');
SELECT is(pg_temp.finish(:'c', :'r1id', :'cl'::jsonb->>'token', :'t0'::timestamptz + interval '33 minutes'), 'not_found',
  'The late holder of a released reservation gets not_found (404)');

-- 7. Users are independent.
SELECT pg_temp.reserve(:'b', 'b1', :'t0') AS b1 \gset
SELECT is(pg_temp.claim(:'b', :'b1'::jsonb->>'upload_id', :'t0')->>'status', 'claimed', 'B claims its own upload');
SELECT is(pg_temp.claim(:'b', :'a3id', :'t0')->>'status', 'not_found', 'B cannot claim A''s upload');
SELECT ok(NOT drop_avatar_validation_lease(:'b', (:'b1'::jsonb->>'upload_id')::uuid, gen_random_uuid()),
  'B''s lease needs B''s token');

-- 8. Account deletion removes leases; registered avatar and published fortune are untouched.
DELETE FROM auth.users WHERE id = :'b';
SELECT is((SELECT count(*) FROM avatar_validation_leases WHERE user_id = :'b'), 0::bigint, 'Account deletion removes leases');
SELECT is((SELECT status FROM avatar_versions WHERE id = '00000000-0000-0000-0000-0000000013aa'), 'ready',
  'Previously registered avatar is kept');
SELECT is((SELECT v FROM latest_before), get_latest_fortune(:'a', '2026-12-12 12:00+09'), 'Published fortune is unchanged');

-- 9. Privileges.
SELECT ok(NOT has_table_privilege('authenticated', 'public.avatar_validation_leases', 'SELECT'),
  'authenticated cannot read leases');
SELECT ok(NOT has_function_privilege('authenticated', 'public.claim_avatar_validation(uuid, uuid, interval, timestamptz)',
  'EXECUTE'), 'authenticated cannot claim directly');
SELECT ok(has_function_privilege('service_role', 'public.claim_avatar_validation(uuid, uuid, interval, timestamptz)',
  'EXECUTE'), 'service_role can claim');

SELECT * FROM finish();
ROLLBACK;
