-- 0006: required gender/birth date, age instead of the birth date, and the consent version gate.
-- All data is fictional. 'v1' plays the consent from before 0006 (occupation, about),
-- 'v2' the current one (occupation, about, gender, age).
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap;
SET LOCAL search_path TO public, extensions;
SET LOCAL timezone TO 'UTC';
SELECT no_plan();

-- 2026-12-10 10:00 JST: the target day of a claim is 2026-12-11 (JST).
\set now '''2026-12-10 01:00+00'''
\set v2_fields '''{occupation,about,gender,age}'''

CREATE FUNCTION pg_temp.user_with_avatar(p_id uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_avatar uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id) VALUES (p_id);
  INSERT INTO avatar_versions (id, user_id, object_key, byte_size, status, registered_at)
  VALUES (v_avatar, p_id, p_id || '/avatar.gvrm', 12, 'ready', now());
  UPDATE profiles SET active_avatar_version_id = v_avatar WHERE user_id = p_id;
END;
$$;

CREATE FUNCTION pg_temp.consent(p_id uuid, p_version text, p_fields text[]) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO llm_consents (user_id, notice_version, allowed_fields_version, allowed_fields, consented_at)
  VALUES (p_id, p_version, p_version, p_fields, now())
  ON CONFLICT (user_id) DO UPDATE
  SET notice_version = EXCLUDED.notice_version,
      allowed_fields_version = EXCLUDED.allowed_fields_version,
      allowed_fields = EXCLUDED.allowed_fields;
$$;

CREATE FUNCTION pg_temp.slot(p_id uuid) RETURNS fortune_slots
LANGUAGE sql AS $$ SELECT * FROM fortune_slots WHERE user_id = p_id AND slot_kind = 'initial' $$;

UPDATE pose_versions SET is_active = false;
INSERT INTO pose_versions (id, pose_id, revision, asset_url, frame_seconds, description, draft_body,
  license_note, credit_text, is_active, window_start, window_end)
VALUES ('99999999-0000-0000-0000-000000000006', 'test_profile', 1, '/examples/pose.fbx', 0.1,
  '片手を上げるポーズ', '駅の改札で、誰かに手を振っている。', 'test', 'test', true, '12:00', '12:00');

-- ============================================================================
-- 1. Age (満年齢) helper
-- ============================================================================

SELECT is(otuge_age_on('1990-12-11', '2026-12-10'), 35, 'The day before the birthday');
SELECT is(otuge_age_on('1990-12-11', '2026-12-11'), 36, 'On the birthday');
SELECT is(otuge_age_on('1990-12-11', '2026-12-12'), 36, 'The day after the birthday');
SELECT is(otuge_age_on('2000-02-29', '2027-02-28'), 26, '29 Feb birthday, common year, 28 Feb');
SELECT is(otuge_age_on('2000-02-29', '2027-03-01'), 27, '29 Feb birthday, common year, 1 Mar');
SELECT is(otuge_age_on('2000-02-29', '2028-02-29'), 28, '29 Feb birthday, leap year');
SELECT is(otuge_age_on('2026-12-11', '2026-12-11'), 0, 'Born on the day: 0');
SELECT ok(otuge_age_on('2026-12-12', '2026-12-11') IS NULL, 'Birth date after the day: no age');
SELECT ok(otuge_age_on(NULL, '2026-12-11') IS NULL, 'No birth date: no age');

-- ============================================================================
-- 2. Required items: gender and birth date
-- ============================================================================

\set a '00000000-0000-0000-0000-00000000000a'
SELECT pg_temp.user_with_avatar(:'a');
SELECT pg_temp.consent(:'a', 'v2', :v2_fields);

SELECT is(save_profile_and_reserve_initial(:'a', '架空の研究職', '散歩が好き', NULL, NULL, 'v2', 'v2', :now)
  ->>'outcome', 'missing_requirements', 'No slot without gender and birth date');
SELECT is(save_profile_and_reserve_initial(:'a', '架空の研究職', '散歩が好き', '女性', NULL, 'v2', 'v2', :now)
  ->>'outcome', 'missing_requirements', 'No slot without birth date');
SELECT is(save_profile_and_reserve_initial(:'a', '架空の研究職', '散歩が好き', NULL, '1990-12-11', 'v2', 'v2', :now)
  ->>'outcome', 'missing_requirements', 'No slot without gender');
SELECT is((SELECT count(*) FROM fortune_slots WHERE user_id = :'a'), 0::bigint, 'No slot was created');
SELECT is(save_profile_and_reserve_initial(:'a', '架空の研究職', '散歩が好き', '女性', '1990-12-11', 'v2', 'v2', :now)
  ->>'outcome', 'reserved', 'All four items reserve the initial slot');

-- ============================================================================
-- 3. Snapshot: consented items only, age on the target day, never the birth date
-- ============================================================================

SELECT claim_initial_fortune_slot(:'a', 'v2', 'v2', 600, :now) AS claim_a \gset
SELECT is(:'claim_a'::jsonb->>'target_date', '2026-12-11', 'Target day is the next JST day');
SELECT is(:'claim_a'::jsonb->'profile_snapshot',
  '{"occupation":"架空の研究職","about":"散歩が好き","gender":"女性","age":36}'::jsonb,
  'Birthday on the target day: the snapshot has the new age');
SELECT ok(position('1990' IN (:'claim_a'::jsonb)::text) = 0, 'The birth date is nowhere in the claim');
SELECT ok(NOT (:'claim_a'::jsonb->'profile_snapshot') ?| ARRAY['birthDate', 'birth_date', 'email'],
  'No birth date or email key');
SELECT ok(position('1990' IN (SELECT profile_snapshot::text FROM fortune_generation_inputs
  WHERE user_id = :'a')) = 0, 'The stored generation input has no birth date');

\set b '00000000-0000-0000-0000-00000000000b'
SELECT pg_temp.user_with_avatar(:'b');
SELECT pg_temp.consent(:'b', 'v2', :v2_fields);
SELECT save_profile_and_reserve_initial(:'b', '架空の店員', '料理が好き', '回答しない', '1990-12-12', 'v2', 'v2', :now);
SELECT claim_initial_fortune_slot(:'b', 'v2', 'v2', 600, :now) AS claim_b \gset
SELECT is(:'claim_b'::jsonb->'profile_snapshot',
  '{"occupation":"架空の店員","about":"料理が好き","age":35}'::jsonb,
  'Birthday the day after the target day: previous age; 回答しない is not sent');

-- ============================================================================
-- 4. Old consent: zero sends until the user agrees again
-- ============================================================================

\set c '00000000-0000-0000-0000-00000000000c'
SELECT pg_temp.user_with_avatar(:'c');
UPDATE profiles SET occupation = '架空の学生', about = '本が好き', gender = '男性', birth_date = '2001-01-01'
WHERE user_id = :'c';
SELECT pg_temp.consent(:'c', 'v1', ARRAY['occupation', 'about']);

SELECT is(reserve_initial_fortune_slot(:'c', 'v2', 'v2', :now)->>'outcome', 'missing_requirements',
  'Old consent: no reservation');
-- A slot reserved before the deploy (scheduled under the old version) cannot be claimed.
INSERT INTO fortune_slots (user_id, slot_kind, status, generation, scheduled_generate_at)
VALUES (:'c', 'initial', 'scheduled', 1, :now);
SELECT is(claim_initial_fortune_slot(:'c', 'v2', 'v2', 600, :now)->>'reason', 'consent_invalid',
  'Old consent: the claim is refused, so nothing is sent');
SELECT is((SELECT count(*) FROM fortune_generation_inputs WHERE user_id = :'c'), 0::bigint,
  'Old consent: no generation input exists');
SELECT is((pg_temp.slot(:'c')).status, 'scheduled', 'Old consent: the slot waits');
SELECT is((SELECT count(*) FROM list_scheduled_initial_fortune_users(50) u WHERE u = :'c'), 1::bigint,
  'The waiting slot is listed, but every claim attempt is refused');

-- Even if the Edge Function were (wrongly) told the old version is current, the stored old field
-- list keeps gender and age out of the snapshot.
SELECT claim_initial_fortune_slot(:'c', 'v1', 'v1', 600, :now) AS claim_c_old \gset
SELECT is(:'claim_c_old'::jsonb->'profile_snapshot', '{"occupation":"架空の学生","about":"本が好き"}'::jsonb,
  'A consent for the old field list never releases gender or age');
SELECT fail_initial_fortune_slot((:'claim_c_old'::jsonb->>'slot_id')::uuid, :'c',
  (:'claim_c_old'::jsonb->>'run_token')::uuid, (:'claim_c_old'::jsonb->>'generation')::bigint);
SELECT is(retry_failed_initial_fortune_slot(:'c', 'v2', 'v2', :now)->>'reason', 'missing_requirements',
  'Old consent: retry is refused');

-- Re-consent: the same slot is used and the new items are sent.
SELECT is(save_llm_consent_and_reserve_initial(:'c', 'v2', 'v2', :v2_fields, :now)->>'outcome',
  'existing_failed', 'Re-consent keeps the failed slot (retry is explicit)');
SELECT is(retry_failed_initial_fortune_slot(:'c', 'v2', 'v2', :now)->>'outcome', 'retried',
  'After re-consent the retry is accepted');
SELECT claim_initial_fortune_slot(:'c', 'v2', 'v2', 600, :now) AS claim_c \gset
SELECT is(:'claim_c'::jsonb->'profile_snapshot',
  '{"occupation":"架空の学生","about":"本が好き","gender":"男性","age":25}'::jsonb,
  'After re-consent: occupation, about, gender and age');

-- ============================================================================
-- 5. Existing profile without gender/birth date: back to registration, then generation
-- ============================================================================

\set d '00000000-0000-0000-0000-00000000000d'
SELECT pg_temp.user_with_avatar(:'d');
UPDATE profiles SET occupation = '架空の会社員', about = '朝が弱い' WHERE user_id = :'d';
SELECT is(save_llm_consent_and_reserve_initial(:'d', 'v2', 'v2', :v2_fields, :now)->>'outcome',
  'missing_requirements', 'Legacy profile + new consent: still missing requirements');
INSERT INTO fortune_slots (user_id, slot_kind, status, generation, scheduled_generate_at)
VALUES (:'d', 'initial', 'scheduled', 1, :now);
SELECT is(claim_initial_fortune_slot(:'d', 'v2', 'v2', 600, :now)->>'reason', 'missing_requirements',
  'Legacy profile: a pre-existing slot is not claimed');
SELECT is(save_profile_and_reserve_initial(:'d', '架空の会社員', '朝が弱い', 'その他', '1985-06-15', 'v2', 'v2', :now)
  ->>'outcome', 'already_scheduled', 'Completing the profile dispatches the waiting slot');
SELECT is(claim_initial_fortune_slot(:'d', 'v2', 'v2', 600, :now)->'profile_snapshot'->>'age', '41',
  'Completed profile: age is sent');

-- Paused while stopped: the resume sweep skips an incomplete profile.
\set e '00000000-0000-0000-0000-00000000000e'
SELECT pg_temp.user_with_avatar(:'e');
UPDATE profiles SET occupation = '架空の自営業', about = '猫が好き' WHERE user_id = :'e';
SELECT pg_temp.consent(:'e', 'v2', :v2_fields);
INSERT INTO fortune_slots (user_id, slot_kind, status, generation, scheduled_generate_at)
VALUES (:'e', 'initial', 'paused', 1, :now);
SELECT is((SELECT count(*) FROM resume_due_initial_fortune_slots('v2', 'v2', 50, :now) u WHERE u = :'e'),
  0::bigint, 'Resume sweep: an incomplete profile stays paused');
UPDATE profiles SET gender = '女性', birth_date = '1970-01-01' WHERE user_id = :'e';
SELECT is((SELECT count(*) FROM resume_due_initial_fortune_slots('v2', 'v2', 50, :now) u WHERE u = :'e'),
  1::bigint, 'Resume sweep: the completed profile resumes');

-- ============================================================================
-- 6. A published fortune is never regenerated by profile or consent changes
-- ============================================================================

SELECT is(complete_initial_fortune_slot((:'claim_a'::jsonb->>'slot_id')::uuid, :'a',
  (:'claim_a'::jsonb->>'run_token')::uuid, (:'claim_a'::jsonb->>'generation')::bigint,
  '改札の前で、手を振る相手を探している。', 'llm', NULL, 'v2', 'v2', :now)->>'completed', 'true',
  'A publishes its initial fortune');
SELECT (pg_temp.slot(:'a')).body AS body_a, (pg_temp.slot(:'a')).target_at AS target_a \gset
SELECT is((pg_temp.slot(:'a')).status, 'published', 'Published');

SELECT is(save_profile_and_reserve_initial(:'a', '架空の講師', '山が好き', '男性', '1980-01-01', 'v2', 'v2',
  '2026-12-10 02:00+00')->>'should_dispatch', 'false', 'Profile change after publication: no dispatch');
SELECT pg_temp.consent(:'a', 'v1', ARRAY['occupation', 'about']);
SELECT is(save_llm_consent_and_reserve_initial(:'a', 'v2', 'v2', :v2_fields, '2026-12-10 02:00+00')
  ->>'outcome', 'initial_completed', 'Re-consent after publication: no new initial run');
SELECT is((pg_temp.slot(:'a')).body, :'body_a', 'The published body is unchanged');
SELECT is((pg_temp.slot(:'a')).target_at, :'target_a'::timestamptz, 'The published moment is unchanged');
SELECT is((SELECT count(*) FROM fortune_slots WHERE user_id = :'a'), 1::bigint, 'No new slot was created');
SELECT is(claim_initial_fortune_slot(:'a', 'v2', 'v2', 600, '2026-12-10 02:00+00')->>'reason',
  'initial_completed', 'The published slot cannot be claimed again');

SELECT * FROM finish();
ROLLBACK;
