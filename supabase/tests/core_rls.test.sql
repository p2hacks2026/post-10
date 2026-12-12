BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;
SET LOCAL search_path TO public, extensions;

SELECT plan(46);

-- ============================================================================
-- Seed two test users in auth.users
-- ============================================================================

INSERT INTO auth.users (
  instance_id,
  id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at
)
VALUES
  (
    '00000000-0000-0000-0000-000000000000',
    '11111111-1111-1111-1111-111111111111',
    'authenticated',
    'authenticated',
    'otuge-user-a@example.test',
    '$2a$10$examplehashplaceholder0000000000000000000000000000000',
    now(),
    '{"provider":"google","providers":["google"]}',
    '{}',
    now(),
    now()
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '22222222-2222-2222-2222-222222222222',
    'authenticated',
    'authenticated',
    'otuge-user-b@example.test',
    '$2a$10$examplehashplaceholder0000000000000000000000000000000',
    now(),
    '{"provider":"google","providers":["google"]}',
    '{}',
    now(),
    now()
  );

-- ============================================================================
-- 1. Default initialization & schema/state invariant constraints
-- ============================================================================

SELECT is(
  (SELECT count(*)::int FROM public.profiles WHERE user_id = '11111111-1111-1111-1111-111111111111' AND occupation IS NULL AND about IS NULL),
  1,
  'User A gets default null profile row on auth.users insert'
);

SELECT is(
  (SELECT count(*)::int FROM public.user_delivery_states WHERE user_id = '11111111-1111-1111-1111-111111111111' AND delivery_enabled = true AND generation = 1),
  1,
  'User A gets default delivery state row on auth.users insert'
);

SELECT throws_ok(
  $$UPDATE public.profiles SET occupation = '   ', about = 'bio' WHERE user_id = '11111111-1111-1111-1111-111111111111'$$,
  '23514',
  NULL,
  'Blank occupation violates profiles check constraint'
);

SELECT throws_ok(
  $$UPDATE public.profiles SET occupation = 'Engineer', about = NULL WHERE user_id = '11111111-1111-1111-1111-111111111111'$$,
  '23514',
  NULL,
  'Partial required profile (about IS NULL) violates check constraint'
);

SELECT throws_ok(
  $$INSERT INTO public.avatar_versions (user_id, object_key, byte_size, status) VALUES ('11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111/raw.ply', 1024, 'uploading')$$,
  '23514',
  NULL,
  'PLY object keys are forbidden in avatar_versions'
);

-- Create uploading avatar for User A & ready avatar for User B
INSERT INTO public.avatar_versions (id, user_id, object_key, byte_size, media_type, request_key, status)
VALUES
  (
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1',
    '11111111-1111-1111-1111-111111111111',
    '11111111-1111-1111-1111-111111111111/avatar-v1.gvrm',
    2048,
    'application/octet-stream',
    'req-a-1',
    'uploading'
  ),
  (
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2',
    '11111111-1111-1111-1111-111111111111',
    '11111111-1111-1111-1111-111111111111/avatar-v2-uploading.gvrm',
    4096,
    'application/octet-stream',
    'req-a-2',
    'uploading'
  );

INSERT INTO public.avatar_versions (id, user_id, object_key, byte_size, media_type, request_key, status, registered_at)
VALUES (
  'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb1',
  '22222222-2222-2222-2222-222222222222',
  '22222222-2222-2222-2222-222222222222/avatar-b1.gvrm',
  2048,
  'application/octet-stream',
  'req-b-1',
  'ready',
  now()
);

SELECT throws_ok(
  $$UPDATE public.profiles SET active_avatar_version_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1' WHERE user_id = '11111111-1111-1111-1111-111111111111'$$,
  '23514',
  NULL,
  'Profile cannot activate an uploading avatar version'
);

SELECT throws_ok(
  $$UPDATE public.profiles SET active_avatar_version_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb1' WHERE user_id = '11111111-1111-1111-1111-111111111111'$$,
  '23503',
  NULL,
  'Profile cannot activate another user avatar version'
);

-- Confirm User A avatar v1 as ready and activate it
UPDATE public.avatar_versions
SET status = 'ready', registered_at = now()
WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1';

UPDATE public.profiles
SET
  occupation = 'Software Engineer',
  about = 'Likes late night debugging and coffee.',
  active_avatar_version_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1'
WHERE user_id = '11111111-1111-1111-1111-111111111111';

INSERT INTO public.llm_consents (user_id, notice_version, allowed_fields_version)
VALUES ('11111111-1111-1111-1111-111111111111', '2026-12-08.v1', '2026-12-08.v1');

SELECT throws_ok(
  $$UPDATE public.avatar_versions SET status = 'uploading', registered_at = NULL WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1'$$,
  '23514',
  NULL,
  'Confirmed avatar version cannot revert to uploading'
);

SELECT throws_ok(
  $$UPDATE public.avatar_versions SET object_key = '11111111-1111-1111-1111-111111111111/reused.gvrm' WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1'$$,
  '23514',
  NULL,
  'Confirmed avatar version object_key cannot be mutated'
);

-- Seed immutable pose version
INSERT INTO public.pose_versions (
  id, pose_id, revision, asset_url, frame_seconds, description, draft_body, license_note, credit_text
)
VALUES (
  'cccccccc-cccc-cccc-cccc-ccccccccccc1',
  'core_rls_fixture',
  1,
  '/examples/pose.fbx',
  0.350,
  'Looking up with surprise',
  '明日は思わぬ場所で面白い発見がありそう。',
  'Internal test license',
  'OTUGE Test Pose'
);

SELECT throws_ok(
  $$UPDATE public.pose_versions SET draft_body = 'rewritten draft' WHERE id = 'cccccccc-cccc-cccc-cccc-ccccccccccc1'$$,
  '23514',
  NULL,
  'Pose version draft_body is immutable once created'
);

-- Seed published latest initial fortune & unpublished ready daily fortune for User A
INSERT INTO public.fortune_slots (
  id,
  user_id,
  slot_kind,
  avatar_version_id,
  pose_version_id,
  generation,
  scheduled_generate_at,
  scheduled_publish_at,
  publish_date,
  target_date,
  body,
  body_source,
  status,
  published_at,
  prerendered_image_key
)
VALUES
  (
    'dddddddd-dddd-dddd-dddd-ddddddddddd1',
    '11111111-1111-1111-1111-111111111111',
    'initial',
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1',
    'cccccccc-cccc-cccc-cccc-ccccccccccc1',
    1,
    NULL,
    NULL,
    DATE '2026-12-09',
    DATE '2026-12-10',
    '明日は少し遠回りの帰り道で嬉しい偶然に出会いそう。',
    'llm',
    'published',
    now() - interval '5 minutes',
    '11111111-1111-1111-1111-111111111111/published-latest.png'
  ),
  (
    'dddddddd-dddd-dddd-dddd-ddddddddddd2',
    '11111111-1111-1111-1111-111111111111',
    'daily',
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1',
    'cccccccc-cccc-cccc-cccc-ccccccccccc1',
    1,
    TIMESTAMPTZ '2026-12-10 11:15:00+09',
    TIMESTAMPTZ '2026-12-10 12:00:00+09',
    DATE '2026-12-10',
    DATE '2026-12-11',
    'まだ非公開のオツゲ本文です。',
    'llm',
    'ready',
    NULL,
    '11111111-1111-1111-1111-111111111111/unpublished-daily.png'
  ),
  (
    'dddddddd-dddd-dddd-dddd-ddddddddddd3',
    '11111111-1111-1111-1111-111111111111',
    'daily',
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1',
    'cccccccc-cccc-cccc-cccc-ccccccccccc1',
    1,
    TIMESTAMPTZ '2026-12-08 11:15:00+09',
    TIMESTAMPTZ '2026-12-08 12:00:00+09',
    DATE '2026-12-08',
    DATE '2026-12-09',
    '過去に置き換えられたオツゲです。',
    'llm',
    'published',
    now() - interval '1 day',
    '11111111-1111-1111-1111-111111111111/older-published.png'
  );

-- Link User A latest_fortune_slot_id
UPDATE public.user_delivery_states
SET
  initial_completed_date = DATE '2026-12-09',
  latest_fortune_slot_id = 'dddddddd-dddd-dddd-dddd-ddddddddddd1'
WHERE user_id = '11111111-1111-1111-1111-111111111111';

-- Internal generation input row
INSERT INTO public.fortune_generation_inputs (
  fortune_slot_id,
  user_id,
  run_token,
  consent_notice_version,
  consent_fields_version,
  profile_snapshot,
  avatar_version_id,
  pose_version_id,
  pose_description_snapshot,
  draft_body_snapshot
)
VALUES (
  'dddddddd-dddd-dddd-dddd-ddddddddddd2',
  '11111111-1111-1111-1111-111111111111',
  'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeee1',
  '2026-12-08.v1',
  '2026-12-08.v1',
  '{"occupation":"Software Engineer","about":"Likes late night debugging and coffee."}'::jsonb,
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1',
  'cccccccc-cccc-cccc-cccc-ccccccccccc1',
  'Looking up with surprise',
  '明日は思わぬ場所で面白い発見がありそう。'
);

SELECT throws_ok(
  $$INSERT INTO public.fortune_slots (user_id, slot_kind) VALUES ('11111111-1111-1111-1111-111111111111', 'initial')$$,
  '23505',
  NULL,
  'Only one initial fortune slot is allowed per user'
);

SELECT throws_ok(
  $$INSERT INTO public.fortune_slots (user_id, slot_kind, publish_date, target_date, scheduled_generate_at, scheduled_publish_at)
    VALUES ('11111111-1111-1111-1111-111111111111', 'daily', DATE '2026-12-10', DATE '2026-12-11', TIMESTAMPTZ '2026-12-10 13:15:00+09', TIMESTAMPTZ '2026-12-10 14:00:00+09')$$,
  '23505',
  NULL,
  'Only one daily fortune slot is allowed per user and JST publish_date'
);

SELECT throws_ok(
  $$INSERT INTO public.fortune_slots (user_id, slot_kind, publish_date, target_date, scheduled_generate_at, scheduled_publish_at)
    VALUES ('11111111-1111-1111-1111-111111111111', 'daily', DATE '2026-12-12', DATE '2026-12-13', TIMESTAMPTZ '2026-12-12 13:45:00+09', TIMESTAMPTZ '2026-12-12 14:00:00+09')$$,
  '23514',
  NULL,
  'Daily fortune slot outside 30-60 minute generation lead window is rejected'
);

SELECT throws_ok(
  $$INSERT INTO public.fortune_slots (user_id, slot_kind, avatar_version_id, pose_version_id, body, body_source, llm_error_code, status)
    VALUES ('22222222-2222-2222-2222-222222222222', 'initial', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb1', 'cccccccc-cccc-cccc-cccc-ccccccccccc1', 'test body', 'llm', 'timeout', 'ready')$$,
  '23514',
  NULL,
  'llm body_source cannot carry an llm_error_code'
);

SELECT throws_ok(
  $$UPDATE public.user_delivery_states SET delivery_enabled = false, resume_on = DATE '2026-12-12' WHERE user_id = '11111111-1111-1111-1111-111111111111'$$,
  '23514',
  NULL,
  'Disabled delivery state cannot carry a resume_on date'
);

-- Seed private Storage objects as postgres
INSERT INTO storage.objects (bucket_id, name, owner)
VALUES
  ('avatars', '11111111-1111-1111-1111-111111111111/avatar-v1.gvrm', '11111111-1111-1111-1111-111111111111'),
  ('fortune-images', '11111111-1111-1111-1111-111111111111/published-latest.png', '11111111-1111-1111-1111-111111111111'),
  ('fortune-images', '11111111-1111-1111-1111-111111111111/unpublished-daily.png', '11111111-1111-1111-1111-111111111111'),
  ('fortune-images', '11111111-1111-1111-1111-111111111111/older-published.png', '11111111-1111-1111-1111-111111111111');

-- ============================================================================
-- 2. Anonymous role (anon) denial
-- ============================================================================

SELECT throws_ok(
  $$SET LOCAL ROLE anon; SELECT count(*) FROM public.profiles;$$,
  '42501',
  NULL,
  'anon role is denied SELECT on public.profiles'
);
RESET ROLE;

SELECT throws_ok(
  $$SET LOCAL ROLE anon; SELECT count(*) FROM public.fortune_slots;$$,
  '42501',
  NULL,
  'anon role is denied SELECT on public.fortune_slots'
);
RESET ROLE;

SELECT throws_ok(
  $$SET LOCAL ROLE anon; SELECT count(*) FROM public.fortune_generation_inputs;$$,
  '42501',
  NULL,
  'anon role is denied SELECT on public.fortune_generation_inputs'
);
RESET ROLE;

SET LOCAL ROLE anon;
SELECT set_config('otuge.anon_storage_count', (
  SELECT count(*)::text FROM storage.objects WHERE bucket_id IN ('avatars', 'fortune-images')
), true);
RESET ROLE;
SELECT is(current_setting('otuge.anon_storage_count')::int, 0, 'anon sees 0 objects in private Storage buckets');

-- ============================================================================
-- 3. Cross-account rejection (User B accessing User A's data & Storage)
-- ============================================================================

SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);
SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

SELECT set_config('otuge.b_profiles', (SELECT count(*)::text FROM public.profiles WHERE user_id = '11111111-1111-1111-1111-111111111111'), true);
SELECT set_config('otuge.b_consents', (SELECT count(*)::text FROM public.llm_consents WHERE user_id = '11111111-1111-1111-1111-111111111111'), true);
SELECT set_config('otuge.b_avatars', (SELECT count(*)::text FROM public.avatar_versions WHERE user_id = '11111111-1111-1111-1111-111111111111'), true);
SELECT set_config('otuge.b_delivery', (SELECT count(*)::text FROM public.user_delivery_states WHERE user_id = '11111111-1111-1111-1111-111111111111'), true);
SELECT set_config('otuge.b_storage_avatars', (SELECT count(*)::text FROM storage.objects WHERE bucket_id = 'avatars' AND name LIKE '11111111-1111-1111-1111-111111111111/%'), true);
SELECT set_config('otuge.b_storage_images', (SELECT count(*)::text FROM storage.objects WHERE bucket_id = 'fortune-images' AND name LIKE '11111111-1111-1111-1111-111111111111/%'), true);
RESET ROLE;

SELECT is(current_setting('otuge.b_profiles')::int, 0, 'User B cannot read User A profile');
SELECT is(current_setting('otuge.b_consents')::int, 0, 'User B cannot read User A llm_consent');
SELECT is(current_setting('otuge.b_avatars')::int, 0, 'User B cannot read User A avatar_versions');
SELECT is(current_setting('otuge.b_delivery')::int, 0, 'User B cannot read User A user_delivery_states');
SELECT is(current_setting('otuge.b_storage_avatars')::int, 0, 'User B cannot list/read User A private avatar objects');
SELECT is(current_setting('otuge.b_storage_images')::int, 0, 'User B cannot list/read User A private fortune image objects');

SELECT throws_ok(
  $$
    SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);
    SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}', true);
    SET LOCAL ROLE authenticated;
    UPDATE public.profiles SET occupation = 'Hacked' WHERE user_id = '11111111-1111-1111-1111-111111111111';
  $$,
  '42501',
  NULL,
  'User B cannot update User A profile directly'
);
RESET ROLE;

SELECT throws_ok(
  $$
    SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);
    SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}', true);
    SET LOCAL ROLE authenticated;
    INSERT INTO storage.objects (bucket_id, name, owner)
    VALUES ('avatars', '11111111-1111-1111-1111-111111111111/hijack.gvrm', '22222222-2222-2222-2222-222222222222');
  $$,
  '42501',
  NULL,
  'User B cannot upload into User A Storage prefix'
);
RESET ROLE;

-- ============================================================================
-- 4. Owner direct-access denial for fortune_slots, generation_inputs, poses, and unpublished Storage
-- ============================================================================

SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

SELECT set_config('otuge.a_own_profile', (SELECT count(*)::text FROM public.profiles), true);
SELECT set_config('otuge.a_slots', (SELECT count(*)::text FROM public.fortune_slots), true);
SELECT set_config('otuge.a_inputs', (SELECT count(*)::text FROM public.fortune_generation_inputs), true);
SELECT set_config('otuge.a_poses', (SELECT count(*)::text FROM public.pose_versions), true);
SELECT set_config('otuge.a_img_unpub', (SELECT count(*)::text FROM storage.objects WHERE bucket_id = 'fortune-images' AND name = '11111111-1111-1111-1111-111111111111/unpublished-daily.png'), true);
SELECT set_config('otuge.a_img_older', (SELECT count(*)::text FROM storage.objects WHERE bucket_id = 'fortune-images' AND name = '11111111-1111-1111-1111-111111111111/older-published.png'), true);
SELECT set_config('otuge.a_img_latest', (SELECT count(*)::text FROM storage.objects WHERE bucket_id = 'fortune-images' AND name = '11111111-1111-1111-1111-111111111111/published-latest.png'), true);
RESET ROLE;

SELECT is(current_setting('otuge.a_own_profile')::int, 1, 'User A can read own profile row');
SELECT is(current_setting('otuge.a_slots')::int, 0, 'User A JWT cannot directly read public.fortune_slots');
SELECT is(current_setting('otuge.a_inputs')::int, 0, 'User A JWT cannot directly read public.fortune_generation_inputs');
SELECT is(current_setting('otuge.a_poses')::int, 0, 'User A JWT cannot directly read public.pose_versions');
SELECT is(current_setting('otuge.a_img_unpub')::int, 0, 'User A cannot list/access unpublished fortune image');
SELECT is(current_setting('otuge.a_img_older')::int, 0, 'User A cannot list/access replaced older fortune image');
SELECT is(current_setting('otuge.a_img_latest')::int, 1, 'User A can access currently published latest fortune image');

-- Verify future-dated published_at blocks Storage read even for latest_fortune_slot_id
UPDATE public.fortune_slots
SET published_at = now() + interval '15 minutes'
WHERE id = 'dddddddd-dddd-dddd-dddd-ddddddddddd1';

SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
SELECT set_config('otuge.a_img_future', (SELECT count(*)::text FROM storage.objects WHERE bucket_id = 'fortune-images' AND name = '11111111-1111-1111-1111-111111111111/published-latest.png'), true);
RESET ROLE;

SELECT is(current_setting('otuge.a_img_future')::int, 0, 'User A cannot access fortune image before published_at arrives');

SELECT throws_ok(
  $$
    SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
    SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
    SET LOCAL ROLE authenticated;
    INSERT INTO public.fortune_slots (user_id, slot_kind) VALUES ('11111111-1111-1111-1111-111111111111', 'daily');
  $$,
  '42501',
  NULL,
  'User A JWT cannot insert directly into public.fortune_slots'
);
RESET ROLE;

SELECT throws_ok(
  $$
    SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
    SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
    SET LOCAL ROLE authenticated;
    INSERT INTO public.fortune_generation_inputs (
      fortune_slot_id, user_id, run_token, consent_notice_version, consent_fields_version,
      avatar_version_id, pose_version_id, pose_description_snapshot, draft_body_snapshot
    )
    VALUES (
      'dddddddd-dddd-dddd-dddd-ddddddddddd1', '11111111-1111-1111-1111-111111111111',
      'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeee2', 'v1', 'v1',
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1', 'cccccccc-cccc-cccc-cccc-ccccccccccc1', 'desc', 'draft'
    );
  $$,
  '42501',
  NULL,
  'User A JWT cannot insert directly into public.fortune_generation_inputs'
);
RESET ROLE;

-- ============================================================================
-- 5. Avatar Storage upload session & immutability rules (User A)
-- ============================================================================

SELECT throws_ok(
  $$
    SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
    SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
    SET LOCAL ROLE authenticated;
    INSERT INTO storage.objects (bucket_id, name, owner)
    VALUES ('avatars', '11111111-1111-1111-1111-111111111111/scan.ply', '11111111-1111-1111-1111-111111111111');
  $$,
  '42501',
  NULL,
  'User A cannot upload a .ply file to avatars bucket'
);
RESET ROLE;

SELECT throws_ok(
  $$
    SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
    SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
    SET LOCAL ROLE authenticated;
    INSERT INTO storage.objects (bucket_id, name, owner)
    VALUES ('avatars', '11111111-1111-1111-1111-111111111111/unreserved.gvrm', '11111111-1111-1111-1111-111111111111');
  $$,
  '42501',
  NULL,
  'User A cannot upload to avatars bucket without an active uploading session'
);
RESET ROLE;

SELECT throws_ok(
  $$
    SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
    SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
    SET LOCAL ROLE authenticated;
    INSERT INTO storage.objects (bucket_id, name, owner)
    VALUES ('fortune-images', '11111111-1111-1111-1111-111111111111/self-upload.png', '11111111-1111-1111-1111-111111111111');
  $$,
  '42501',
  NULL,
  'User A cannot upload directly into fortune-images bucket'
);
RESET ROLE;

-- User A CAN upload for active uploading avatar_v2 session, CANNOT read it until ready/activated, and CANNOT overwrite/delete ready avatar_v1
SELECT lives_ok(
  $$
    SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
    SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
    SET LOCAL ROLE authenticated;
    INSERT INTO storage.objects (bucket_id, name, owner)
    VALUES ('avatars', '11111111-1111-1111-1111-111111111111/avatar-v2-uploading.gvrm', '11111111-1111-1111-1111-111111111111');
  $$,
  'User A can upload to avatars bucket for active uploading session'
);
RESET ROLE;

SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

SELECT set_config('otuge.a_avatar_v1_read', (SELECT count(*)::text FROM storage.objects WHERE bucket_id = 'avatars' AND name = '11111111-1111-1111-1111-111111111111/avatar-v1.gvrm'), true);
SELECT set_config('otuge.a_avatar_v2_read', (SELECT count(*)::text FROM storage.objects WHERE bucket_id = 'avatars' AND name = '11111111-1111-1111-1111-111111111111/avatar-v2-uploading.gvrm'), true);

WITH updated AS (
  UPDATE storage.objects
  SET metadata = '{"tampered":true}'::jsonb
  WHERE bucket_id = 'avatars' AND name = '11111111-1111-1111-1111-111111111111/avatar-v1.gvrm'
  RETURNING id
)
SELECT set_config('otuge.a_avatar_v1_updated', (SELECT count(*)::text FROM updated), true);
RESET ROLE;

SELECT is(current_setting('otuge.a_avatar_v1_read')::int, 1, 'User A can read own active ready avatar GVRM');
SELECT is(current_setting('otuge.a_avatar_v2_read')::int, 0, 'User A cannot read unconfirmed uploading avatar GVRM');
SELECT is(current_setting('otuge.a_avatar_v1_updated')::int, 0, 'User A cannot overwrite confirmed avatar object');

SELECT throws_ok(
  $$
    SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
    SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
    SET LOCAL ROLE authenticated;
    DELETE FROM storage.objects
    WHERE bucket_id = 'avatars' AND name = '11111111-1111-1111-1111-111111111111/avatar-v1.gvrm';
  $$,
  '42501',
  NULL,
  'Direct SQL deletion of storage.objects is blocked'
);
RESET ROLE;

SELECT is(
  (SELECT count(*)::int FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND cmd IN ('UPDATE', 'DELETE') AND policyname LIKE 'otuge_%'),
  0,
  'No UPDATE or DELETE RLS policies exist on storage.objects for OTUGE buckets'
);

SELECT * FROM finish();
ROLLBACK;
