-- Avatar upload reservation limit (0009_avatar_upload_limit.sql).
-- Simulated clock: every call passes p_now. Limit 2, expiry 30 minutes (the values otuge-api passes).
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET LOCAL search_path TO public, extensions;
SET LOCAL timezone TO 'UTC';
SELECT plan(62);

\set a '00000000-0000-0000-0000-0000000009a1'
\set b '00000000-0000-0000-0000-0000000009b1'
\set t0 '2026-12-12 12:00+09'

-- A registered user: ready avatar (active) and a published initial fortune that uses it.
INSERT INTO auth.users (id) VALUES (:'a'), (:'b');
INSERT INTO avatar_versions (id, user_id, object_key, byte_size, status, registered_at, request_key)
VALUES ('00000000-0000-0000-0000-0000000009aa', :'a', :'a' || '/registered.gvrm', 12, 'ready', now(), 'registered');
UPDATE profiles SET occupation = '研究者', about = '散歩が好き', gender = '回答しない',
  birth_date = '1990-01-01', active_avatar_version_id = '00000000-0000-0000-0000-0000000009aa'
WHERE user_id = :'a';
INSERT INTO fortune_slots (id, user_id, slot_kind, status, avatar_version_id, pose_version_id, generation,
  publish_date, target_date, body, body_source, published_at)
SELECT '00000000-0000-0000-0000-0000000009fa', :'a', 'initial', 'published',
  '00000000-0000-0000-0000-0000000009aa', id, 1, '2026-12-12', '2026-12-13', '初回の予言', 'llm',
  '2026-12-12 10:00+09'
FROM pose_versions WHERE is_active ORDER BY id LIMIT 1;
UPDATE user_delivery_states SET initial_completed_date = '2026-12-12',
  latest_fortune_slot_id = '00000000-0000-0000-0000-0000000009fa'
WHERE user_id = :'a';
CREATE TEMP TABLE latest_before AS SELECT get_latest_fortune(:'a', '2026-12-12 12:00+09') AS v;

CREATE FUNCTION pg_temp.reserve(p_user uuid, p_key text, p_now timestamptz) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT reserve_avatar_upload(p_user, p_key, 1024, 'application/octet-stream', 2, interval '30 minutes', p_now)
$$;
CREATE FUNCTION pg_temp.pending(p_user uuid) RETURNS bigint
LANGUAGE sql AS $$ SELECT count(*) FROM avatar_versions WHERE user_id = p_user AND status = 'uploading' $$;

-- 0 → 1 → 2, then refused.
SELECT is(pg_temp.pending(:'a'), 0::bigint, 'A starts with no unfinished reservation (ready avatar only)');
SELECT pg_temp.reserve(:'a', 'k1', :'t0') AS r1 \gset
SELECT is(:'r1'::jsonb->>'status', 'reserved', '1st reservation is accepted (ready avatar is not counted)');
SELECT is(:'r1'::jsonb->>'object_key', :'a' || '/' || (:'r1'::jsonb->>'upload_id') || '.gvrm',
  'Object key keeps the owner path and .gvrm form');
SELECT is((SELECT status FROM avatar_versions WHERE id = (:'r1'::jsonb->>'upload_id')::uuid), 'uploading',
  'Reservation is stored as uploading');
SELECT pg_temp.reserve(:'a', 'k2', :'t0'::timestamptz + interval '1 minute') AS r2 \gset
SELECT is(:'r2'::jsonb->>'status', 'reserved', '2nd reservation is accepted');
SELECT is(pg_temp.pending(:'a'), 2::bigint, 'Two unfinished reservations');
SELECT pg_temp.reserve(:'a', 'k3', :'t0'::timestamptz + interval '2 minutes') AS r3 \gset
SELECT is(:'r3'::jsonb->>'status', 'limit_reached', '3rd reservation is refused');
SELECT is(:'r3'::jsonb->>'pending', '2', 'Refusal reports the unfinished count');
SELECT is(:'r3'::jsonb->>'retry_after_seconds', '1680',
  'Refusal says when the oldest reservation expires (28 minutes)');
SELECT is(pg_temp.pending(:'a'), 2::bigint, 'A refused request inserts nothing');
SELECT ok(NOT EXISTS (SELECT 1 FROM avatar_versions WHERE request_key = 'k3'), 'Refused key is not stored');

-- Retries with the same key are never counted twice, even at the limit.
SELECT is(pg_temp.reserve(:'a', 'k1', :'t0'::timestamptz + interval '3 minutes'),
  jsonb_build_object('status', 'existing', 'upload_id', :'r1'::jsonb->>'upload_id', 'object_key', :'r1'::jsonb->>'object_key'),
  'Same key at the limit returns the same reservation');
SELECT is(pg_temp.pending(:'a'), 2::bigint, 'Same-key retry adds nothing');
SELECT is(pg_temp.reserve(:'a', 'registered', :'t0')->>'upload_id', '00000000-0000-0000-0000-0000000009aa',
  'The key of a registered avatar still returns it (unchanged behaviour)');

-- Other users are independent.
SELECT is(pg_temp.reserve(:'b', 'k1', :'t0')->>'status', 'reserved', 'B can reserve while A is at the limit');
SELECT is(pg_temp.reserve(:'b', 'k2', :'t0')->>'status', 'reserved', 'B 2nd reservation');
SELECT is(pg_temp.reserve(:'b', 'k3', :'t0')->>'status', 'limit_reached', 'B is limited on its own count');
SELECT is(pg_temp.pending(:'a'), 2::bigint, 'B does not change A');

-- A refused file frees its place at once (finish → 422 → release_avatar_upload).
SELECT ok(release_avatar_upload(:'a', (:'r2'::jsonb->>'upload_id')::uuid), 'Release drops the refused reservation');
SELECT ok(EXISTS (SELECT 1 FROM otuge_storage_deletions WHERE object_key = :'r2'::jsonb->>'object_key'),
  'Released object is queued for deletion');
SELECT ok(NOT release_avatar_upload(:'a', (:'r2'::jsonb->>'upload_id')::uuid), 'Second release is a no-op');
SELECT ok(NOT release_avatar_upload(:'b', (:'r1'::jsonb->>'upload_id')::uuid), 'Another user cannot release it');
SELECT ok(NOT release_avatar_upload(:'a', '00000000-0000-0000-0000-0000000009aa'),
  'A registered avatar is never released');
SELECT is(pg_temp.reserve(:'a', 'k3', :'t0'::timestamptz + interval '4 minutes')->>'status', 'reserved',
  'After a release, a new reservation fits');

-- A successful finish frees the place (ready is not counted).
INSERT INTO storage.objects (bucket_id, name, owner, metadata)
VALUES ('avatars', :'r1'::jsonb->>'object_key', :'a', '{"size": 1024}');
SELECT is(finish_avatar_upload(:'a', (:'r1'::jsonb->>'upload_id')::uuid, 'notice', 'fields',
  :'t0'::timestamptz + interval '5 minutes')->>'status', 'ready', 'k1 is registered');
SELECT is(pg_temp.pending(:'a'), 1::bigint, 'Registered avatar leaves the unfinished count');
SELECT is(pg_temp.reserve(:'a', 'k4', :'t0'::timestamptz + interval '6 minutes')->>'status', 'reserved',
  'New reservation after a successful finish');
SELECT is(pg_temp.reserve(:'a', 'k5', :'t0'::timestamptz + interval '6 minutes')->>'status', 'limit_reached',
  'Limit applies again with k3 and k4 unfinished');

-- Expiry: unfinished reservations older than 30 minutes are released by the next reservation, with or
-- without an uploaded file, and their objects are queued (never a file without a queue entry).
SELECT id AS k3_id, object_key AS k3_key FROM avatar_versions WHERE user_id = :'a' AND request_key = 'k3' \gset
SELECT object_key AS k4_key FROM avatar_versions WHERE user_id = :'a' AND request_key = 'k4' \gset
INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES ('avatars', :'k3_key', :'a', '{"size": 1024}');
SELECT is(pg_temp.reserve(:'a', 'k6', :'t0'::timestamptz + interval '33 minutes')->>'status', 'limit_reached',
  'One minute before k3 expires: still refused');
SELECT pg_temp.reserve(:'a', 'k6', :'t0'::timestamptz + interval '34 minutes') AS r6 \gset
SELECT is(:'r6'::jsonb->>'status', 'reserved', 'k3 expired (30 min): the next reservation fits');
SELECT is(:'r6'::jsonb->>'released', '1', 'Exactly the expired reservation was released');
SELECT ok(NOT EXISTS (SELECT 1 FROM avatar_versions WHERE id = :'k3_id'), 'Expired row is gone');
SELECT ok(EXISTS (SELECT 1 FROM otuge_storage_deletions WHERE object_key = :'k3_key'),
  'Expired uploaded file is queued for deletion');
SELECT ok(EXISTS (SELECT 1 FROM list_safe_storage_deletions(1000) WHERE object_key = :'k3_key'),
  'Queued key is safe to delete (no row refers to it)');
SELECT ok(EXISTS (SELECT 1 FROM avatar_versions WHERE object_key = :'k4_key'), 'Unexpired k4 is kept');
SELECT pg_temp.reserve(:'a', 'k7', :'t0'::timestamptz + interval '37 minutes') AS r7 \gset
SELECT is(:'r7'::jsonb->>'status', 'reserved', 'k4 (never uploaded) expired: next reservation fits');
SELECT ok(EXISTS (SELECT 1 FROM otuge_storage_deletions WHERE object_key = :'k4_key'),
  'Key of an expired reservation with no file is queued as well (removal of a missing object is harmless)');

-- Existing avatar and published fortune are untouched throughout.
SELECT is((SELECT status FROM avatar_versions WHERE id = '00000000-0000-0000-0000-0000000009aa'), 'ready',
  'Previously registered avatar is kept');
SELECT is((SELECT v FROM latest_before), get_latest_fortune(:'a', '2026-12-12 12:00+09'),
  'Published fortune is unchanged');
SELECT is((SELECT status FROM fortune_slots WHERE id = '00000000-0000-0000-0000-0000000009fa'), 'published',
  'Published slot is kept');

-- P2: expiry and same-key retries. A same-key retry is answered before expiry is applied, so the user
-- resumes the same reservation (its file may already be uploaded); a different key releases it.
\set c '00000000-0000-0000-0000-0000000009c1'
INSERT INTO auth.users (id) VALUES (:'c');
SELECT pg_temp.reserve(:'c', 'c1', :'t0') AS c1 \gset
SELECT is(pg_temp.reserve(:'c', 'c1', :'t0'::timestamptz + interval '31 minutes'),
  jsonb_build_object('status', 'existing', 'upload_id', :'c1'::jsonb->>'upload_id', 'object_key', :'c1'::jsonb->>'object_key'),
  'Same key after 30 minutes returns the same (expired) reservation');
SELECT is(pg_temp.pending(:'c'), 1::bigint, 'Same-key retry after expiry neither releases nor adds');
SELECT ok(NOT EXISTS (SELECT 1 FROM otuge_storage_deletions WHERE object_key = :'c1'::jsonb->>'object_key'),
  'Same-key retry after expiry queues nothing');
-- Its file was uploaded in time: finishing still works after 30 minutes if no other key released it.
INSERT INTO storage.objects (bucket_id, name, owner, metadata)
VALUES ('avatars', :'c1'::jsonb->>'object_key', :'c', '{"size": 1024}');
SELECT is(finish_avatar_upload(:'c', (:'c1'::jsonb->>'upload_id')::uuid, 'notice', 'fields',
  :'t0'::timestamptz + interval '32 minutes')->>'status', 'ready', 'Expired but unreleased reservation can be finished');
SELECT is(pg_temp.reserve(:'c', 'c2', :'t0'::timestamptz + interval '40 minutes')->>'released', '0',
  'A registered avatar is never released as expired');
SELECT is((SELECT status FROM avatar_versions WHERE id = (:'c1'::jsonb->>'upload_id')::uuid), 'ready',
  'Registered avatar stays after a later reservation');
SELECT id AS c2_id, object_key AS c2_key FROM avatar_versions WHERE user_id = :'c' AND request_key = 'c2' \gset

-- Different key after expiry: the old reservation is released; finishing it is not_found (API 404).
SELECT pg_temp.reserve(:'c', 'c3', :'t0'::timestamptz + interval '80 minutes') AS c3 \gset
SELECT is(:'c3'::jsonb->>'released', '1', 'Different key after expiry releases the old reservation');
SELECT is(finish_avatar_upload(:'c', :'c2_id'::uuid, 'notice', 'fields', :'t0'::timestamptz + interval '81 minutes')->>'status',
  'not_found', 'Finishing a released reservation is not_found');
SELECT ok(NOT EXISTS (SELECT 1 FROM avatar_versions WHERE request_key = 'c2' AND user_id = :'c'), 'Released key is free');
SELECT is(pg_temp.reserve(:'c', 'c2', :'t0'::timestamptz + interval '82 minutes')->>'status', 'reserved',
  'The released key can be reserved again (new reservation)');
SELECT isnt((SELECT id FROM avatar_versions WHERE request_key = 'c2' AND user_id = :'c'), :'c2_id'::uuid,
  'The new reservation has a new id');

-- Finish and expiry in either order (both take the same user lock, so they never interleave).
-- Finish first: the avatar is ready and a later reservation does not release it (checked above).
-- Expiry first: covered by the not_found case above. The real concurrent case is in the smoke test.

-- A queued key that a registered avatar uses is never handed to the Storage removal.
INSERT INTO otuge_storage_deletions (bucket_id, object_key) VALUES ('avatars', :'c1'::jsonb->>'object_key');
SELECT ok(NOT EXISTS (SELECT 1 FROM list_safe_storage_deletions(1000) WHERE object_key = :'c1'::jsonb->>'object_key'),
  'A registered avatar''s key is never listed for deletion, even if queued');
DELETE FROM otuge_storage_deletions WHERE object_key = :'c1'::jsonb->>'object_key';

-- P1 safety net: an avatars object that no row refers to is queued by the collection run after 1 hour.
\set orphan '00000000-0000-0000-0000-0000000009c1/orphan-after-release.gvrm'
INSERT INTO storage.objects (bucket_id, name, owner, metadata, created_at)
VALUES ('avatars', :'orphan', :'c', '{"size": 1024}', :'t0'::timestamptz + interval '90 minutes');
SELECT collect_fortune_garbage(100, :'t0'::timestamptz + interval '149 minutes');
SELECT ok(NOT EXISTS (SELECT 1 FROM otuge_storage_deletions WHERE object_key = :'orphan'),
  'An unreferenced object younger than 1 hour is left alone');
SELECT collect_fortune_garbage(100, :'t0'::timestamptz + interval '151 minutes');
SELECT ok(EXISTS (SELECT 1 FROM otuge_storage_deletions WHERE object_key = :'orphan'),
  'An unreferenced object older than 1 hour is queued by the collection run');
SELECT ok(EXISTS (SELECT 1 FROM list_safe_storage_deletions(1000) WHERE object_key = :'orphan'),
  'The orphan is handed to the Storage removal');
SELECT ok(NOT EXISTS (SELECT 1 FROM otuge_storage_deletions q JOIN avatar_versions av
    ON av.object_key = q.object_key WHERE q.bucket_id = 'avatars' AND av.status = 'ready'),
  'The safety net never queues a registered avatar''s object');
SELECT ok(NOT EXISTS (SELECT 1 FROM otuge_storage_deletions WHERE object_key = :'c1'::jsonb->>'object_key'),
  'The registered avatar''s object (older than 1 hour) is not queued');
SELECT ok(NOT EXISTS (SELECT 1 FROM otuge_storage_deletions WHERE object_key = :'a' || '/registered.gvrm'),
  'An avatar referenced by a published fortune is not queued');
SELECT ok(NOT has_function_privilege('service_role',
  'public.otuge_queue_orphan_avatar_objects(integer, timestamptz)', 'EXECUTE'),
  'The safety net runs only inside the collection run');

-- Only the service role may call the functions.
SELECT ok(NOT has_function_privilege('authenticated',
  (SELECT oid FROM pg_proc WHERE proname = 'reserve_avatar_upload' AND pronamespace = 'public'::regnamespace), 'EXECUTE'),
  'authenticated cannot reserve directly');
SELECT ok(NOT has_function_privilege('anon', 'public.release_avatar_upload(uuid, uuid)', 'EXECUTE'),
  'anon cannot release');
SELECT ok(has_function_privilege('service_role',
  (SELECT oid FROM pg_proc WHERE proname = 'reserve_avatar_upload' AND pronamespace = 'public'::regnamespace), 'EXECUTE'),
  'service_role can reserve');

SELECT * FROM finish();
ROLLBACK;
