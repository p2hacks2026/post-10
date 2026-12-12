BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap;
SET LOCAL search_path TO public, extensions;
SELECT no_plan();

\set owner '11111111-1111-1111-1111-111111111111'
\set other '22222222-2222-2222-2222-222222222222'
\set avatar 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
\set image '11111111-1111-1111-1111-111111111111/initial.png'

INSERT INTO auth.users (id) VALUES (:'owner'), (:'other');
INSERT INTO avatar_versions (id, user_id, object_key, byte_size, status, registered_at)
VALUES (:'avatar', :'owner', :'owner' || '/avatar.gvrm', 12, 'ready', now());
UPDATE profiles
SET occupation = '研究者', about = '散歩が好き', gender = '回答しない',
    birth_date = '1990-01-01', active_avatar_version_id = :'avatar'
WHERE user_id = :'owner';

SELECT is(reserve_initial_fortune_slot(:'owner', 'notice', 'fields')->>'outcome',
  'missing_requirements', 'No reservation without current consent');
INSERT INTO llm_consents (user_id, notice_version, allowed_fields_version, allowed_fields, consented_at)
VALUES (:'owner', 'notice', 'fields', ARRAY['occupation', 'about'], now());

SELECT is(reserve_initial_fortune_slot(:'owner', 'notice', 'fields')->>'outcome',
  'reserved', 'The final prerequisite reserves a slot');
SELECT is(reserve_initial_fortune_slot(:'owner', 'notice', 'fields')->>'outcome',
  'already_scheduled', 'Replayed registration reuses the slot');
SELECT is((SELECT count(*) FROM fortune_slots WHERE user_id = :'owner'), 1::bigint,
  'Exactly one initial slot exists');
SELECT throws_ok(
  $$INSERT INTO fortune_slots (user_id, slot_kind)
    VALUES ('11111111-1111-1111-1111-111111111111', 'initial')$$,
  '23505', NULL, 'The unique index also rejects a duplicate');
SELECT is(retry_failed_initial_fortune_slot(:'owner', 'notice', 'fields')->>'outcome',
  'already_processing', 'Retry while scheduled is idempotent');

SELECT claim_initial_fortune_slot(:'owner', 'notice', 'fields') AS claim \gset
SELECT :'claim'::jsonb->>'slot_id' AS slot, :'claim'::jsonb->>'run_token' AS token \gset
SELECT is(:'claim'::jsonb->'profile_snapshot', '{"occupation":"研究者","about":"散歩が好き"}'::jsonb,
  'Only allowed fields are frozen');
SELECT is(claim_initial_fortune_slot(:'owner', 'notice', 'fields')->>'claimed',
  'false', 'A second worker cannot claim the same run');
SELECT ok(initial_fortune_can_generate(:'slot', :'owner', :'token', 1, 'notice', 'fields'),
  'The current run and consent allow generation');
SELECT ok(NOT initial_fortune_can_generate(:'slot', :'owner', :'token', 1, 'next', 'fields'),
  'A different consent version cannot send the frozen input');

INSERT INTO storage.objects (bucket_id, name, owner_id)
VALUES ('fortune-images', :'image', :'owner');
UPDATE fortune_slots SET prerendered_image_key = :'image' WHERE id = :'slot';

SELECT is(get_latest_fortune(:'owner'), '{"status":"waiting"}'::jsonb,
  'Latest API projection hides the run while generating');
SELECT set_config('request.jwt.claim.sub', :'owner', true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*) FROM fortune_slots), 0::bigint,
  'Owner JWT cannot read the in-flight slot');
SELECT is((SELECT count(*) FROM fortune_generation_inputs), 0::bigint,
  'Owner JWT cannot read the profile snapshot');
SELECT is((SELECT count(*) FROM storage.objects WHERE bucket_id = 'fortune-images'), 0::bigint,
  'Owner JWT cannot see the unpublished image');
SELECT ok(NOT has_function_privilege('authenticated',
  'public.claim_initial_fortune_slot(uuid,text,text,integer,timestamptz)', 'EXECUTE'),
  'Authenticated clients cannot call the claim RPC');
SELECT ok(NOT has_function_privilege('anon',
  'public.reserve_initial_fortune_slot(uuid,text,text,timestamptz)', 'EXECUTE'),
  'Anonymous clients cannot call the reservation RPC');
RESET ROLE;

SELECT is(complete_initial_fortune_slot(:'slot', :'owner', gen_random_uuid(), 1,
  '予言', 'llm', NULL, 'notice', 'fields')->>'reason', 'stale_run',
  'A different token cannot publish');
SELECT is(complete_initial_fortune_slot(:'slot', :'other', :'token', 1,
  '予言', 'llm', NULL, 'notice', 'fields')->>'reason', 'stale_run',
  'Another user cannot publish the slot');
DELETE FROM llm_consents WHERE user_id = :'owner';
SELECT ok(NOT initial_fortune_can_generate(:'slot', :'owner', :'token', 1, 'notice', 'fields'),
  'Revocation stops a claimed run before sending');
SELECT is(complete_initial_fortune_slot(:'slot', :'owner', :'token', 1,
  '原案', 'fallback_draft', 'timeout', 'notice', 'fields')->>'reason', 'consent_invalid',
  'Revocation also blocks fallback publication');
SELECT ok((SELECT profile_snapshot IS NULL FROM fortune_generation_inputs WHERE fortune_slot_id = :'slot'),
  'Revocation clears the snapshot');

INSERT INTO llm_consents (user_id, notice_version, allowed_fields_version, allowed_fields, consented_at)
VALUES (:'owner', 'notice', 'fields', ARRAY['occupation', 'about'], now());
UPDATE user_delivery_states SET resume_on = (now() AT TIME ZONE 'Asia/Tokyo')::date + 1
WHERE user_id = :'owner';
SELECT is(retry_failed_initial_fortune_slot(:'owner', 'notice', 'fields')->>'reason',
  'delivery_suspended', 'Retry is blocked before the resume date');
UPDATE user_delivery_states SET resume_on = NULL WHERE user_id = :'owner';
SELECT is(retry_failed_initial_fortune_slot(:'owner', 'notice', 'fields')->>'slot_id',
  :'slot', 'Explicit retry reuses the failed initial slot');

SELECT claim_initial_fortune_slot(:'owner', 'notice', 'fields') AS retry_claim \gset
SELECT :'retry_claim'::jsonb->>'run_token' AS retry_token \gset
SELECT isnt(:'retry_token'::text, :'token'::text, 'Retry takes a fresh run token');
SELECT is(complete_initial_fortune_slot(:'slot', :'owner', :'retry_token', 1,
  '  原案  ', 'fallback_draft', 'timeout', 'notice', 'fields')->>'completed', 'true',
  'A current run can publish fallback immediately');
SELECT is((SELECT body FROM fortune_slots WHERE id = :'slot'), '  原案  ',
  'Fallback is stored unmodified');
SELECT ok((SELECT profile_snapshot IS NULL FROM fortune_generation_inputs WHERE fortune_slot_id = :'slot'),
  'Publication clears the profile snapshot');
SELECT ok((SELECT latest_fortune_slot_id = :'slot' AND initial_completed_date = (now() AT TIME ZONE 'Asia/Tokyo')::date
  FROM user_delivery_states WHERE user_id = :'owner'), 'Publication sets the latest ID and JST success date');
SELECT ok((SELECT status = 'published' AND target_date = publish_date + 1 FROM fortune_slots WHERE id = :'slot'),
  'Published initial result targets the next JST day');
SELECT is(retry_failed_initial_fortune_slot(:'owner', 'notice', 'fields')->>'reason',
  'initial_completed', 'A published initial slot cannot be retried');

SELECT is(get_latest_fortune(:'owner')->'fortune'->'render'->'pose'->>'poseId', 'pose_001',
  'Published result uses the fixed pose and exposes its public ID');
SELECT is(get_latest_fortune(:'owner')->'fortune'->'render'->'image'->>'objectKey', :'image',
  'The latest result returns the private image reference after publication');
SELECT ok(NOT (get_latest_fortune(:'owner')->'fortune' ? 'llm_error_code'),
  'Internal error codes are omitted from public results');
SELECT is(get_latest_fortune(:'other'), '{"status":"waiting"}'::jsonb,
  'Another user only sees their own waiting state');
UPDATE fortune_slots SET published_at = now() + interval '1 minute' WHERE id = :'slot';
SELECT is(get_latest_fortune(:'owner'), '{"status":"waiting"}'::jsonb,
  'A future-dated publication stays hidden even if the latest ID points to it');
UPDATE fortune_slots SET published_at = now() WHERE id = :'slot';
UPDATE user_delivery_states SET delivery_enabled = false WHERE user_id = :'owner';
SELECT is(get_latest_fortune(:'owner'), '{"status":"stopped"}'::jsonb,
  'Stopping hides the latest result in the API');

SELECT set_config('request.jwt.claim.sub', :'other', true);
SET LOCAL ROLE authenticated;
SELECT ok(NOT has_function_privilege('authenticated', 'public.get_latest_fortune(uuid,timestamptz)', 'EXECUTE'),
  'Users cannot invoke latest RPC with an arbitrary owner ID');
SELECT is((SELECT count(*) FROM fortune_slots), 0::bigint,
  'Another JWT cannot read the published slot directly');
SELECT is((SELECT count(*) FROM storage.objects WHERE bucket_id = 'fortune-images'), 0::bigint,
  'Another JWT cannot see the published image');
SELECT ok(NOT has_function_privilege('authenticated',
  'public.save_profile_and_reserve_initial(uuid,text,text,text,date,text,text,timestamptz)', 'EXECUTE'),
  'Authenticated clients cannot call atomic profile RPC');
SELECT ok(NOT has_function_privilege('authenticated',
  'public.save_llm_consent_and_reserve_initial(uuid,text,text,text[],timestamptz)', 'EXECUTE'),
  'Authenticated clients cannot call atomic consent RPC');
SELECT ok(NOT has_function_privilege('authenticated',
  'public.finish_avatar_upload(uuid,uuid,text,text,timestamptz)', 'EXECUTE'),
  'Authenticated clients cannot call atomic avatar finish RPC');
RESET ROLE;

-- P0-1: Explicit service_role table privileges exist independent of default grants
SELECT ok(has_table_privilege('service_role', 'public.profiles', 'SELECT, INSERT, UPDATE'),
  'service_role has explicit SELECT/INSERT/UPDATE on profiles');
SELECT ok(has_table_privilege('service_role', 'public.llm_consents', 'SELECT, INSERT, UPDATE'),
  'service_role has explicit SELECT/INSERT/UPDATE on llm_consents');
SELECT ok(has_table_privilege('service_role', 'public.avatar_versions', 'SELECT, INSERT, UPDATE'),
  'service_role has explicit SELECT/INSERT/UPDATE on avatar_versions');
SELECT ok(has_table_privilege('service_role', 'public.user_delivery_states', 'SELECT, INSERT, UPDATE'),
  'service_role has explicit SELECT/INSERT/UPDATE on user_delivery_states');
SELECT ok(has_table_privilege('service_role', 'public.fortune_slots', 'SELECT'),
  'service_role has explicit SELECT on fortune_slots');

-- P0-2: Atomic write + initial reservation RPCs reserve in the same transaction
SELECT save_profile_and_reserve_initial(
  :'other', 'デザイナー', '猫が好き', '女性', '1995-05-05', 'notice', 'fields'
) AS other_prof_res \gset
SELECT is(:'other_prof_res'::jsonb->>'outcome', 'missing_requirements',
  'Atomic profile save alone does not reserve before consent and avatar');

SELECT save_llm_consent_and_reserve_initial(
  :'other', 'notice', 'fields', ARRAY['occupation', 'about']
) AS other_consent_res \gset
SELECT is(:'other_consent_res'::jsonb->>'outcome', 'missing_requirements',
  'Atomic consent save alone does not reserve before avatar');

\set other_avatar 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
INSERT INTO avatar_versions (id, user_id, object_key, byte_size, status)
VALUES (:'other_avatar', :'other', :'other' || '/avatar.gvrm', 128, 'uploading');
INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
VALUES ('avatars', :'other' || '/avatar.gvrm', :'other', '{"size": 128}'::jsonb);

SELECT finish_avatar_upload(:'other', :'other_avatar', 'notice', 'fields') AS other_finish_res \gset
SELECT is(:'other_finish_res'::jsonb->>'status', 'ready',
  'Atomic finish_avatar_upload activates the avatar');
SELECT is(:'other_finish_res'::jsonb->>'should_dispatch', 'true',
  'Atomic finish_avatar_upload reserves the initial slot in the same transaction');
SELECT is((SELECT count(*) FROM fortune_slots WHERE user_id = :'other' AND slot_kind = 'initial'), 1::bigint,
  'Initial slot is created atomically with the final prerequisite');

SELECT * FROM finish();
ROLLBACK;
