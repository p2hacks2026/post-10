-- 0011: the daily draw avoids the material (skeleton) of the fortune published the previous JST day.
-- Simulated clock in JST (+09). Publish day D = 2026-12-12, previous day D-1 = 2026-12-11.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET LOCAL search_path TO public, extensions;
SET LOCAL timezone TO 'UTC';
SELECT plan(32);

-- 8 materials m1..m8. m1 has two scenarios (a, b); m2 has three (a, b, c), the others one each.
UPDATE pose_versions SET is_active = false;
CREATE FUNCTION pg_temp.pose_uuid(p_material int, p_scenario int) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$ SELECT ('99110000-0000-0000-' || lpad(p_material::text, 4, '0') || '-' || lpad(p_scenario::text, 12, '0'))::uuid $$;
INSERT INTO pose_versions (id, pose_id, revision, asset_url, frame_seconds, description, draft_body,
  display_settings, license_note, credit_text, is_active)
SELECT pg_temp.pose_uuid(m, s), 'scn_m' || m || '_' || s, 1, 'synthetic-test', 0, 'テスト用', '立っている。',
  jsonb_build_object('renderFormat', 'otuge-pose-render-v1', 'poseId', 'pose_m' || m, 'backgroundId', 'bg_cheki_random',
    'camera', '{"width":672,"height":928,"fov":34,"near":0.01,"far":100,"position":[1,1,3],"lookAt":[0,1,0],"scaleWithAvatar":false}'::jsonb,
    'staticPose', '{"format":"otuge-static-pose-v1","coordinateSystem":"vrm1-normalized-humanoid","hipsPosition":null,"bones":{"hips":[0,0,0,1]}}'::jsonb),
  'synthetic-test', 'synthetic-test', true
FROM generate_series(1, 8) m
CROSS JOIN LATERAL generate_series(1, CASE m WHEN 1 THEN 2 WHEN 2 THEN 3 ELSE 1 END) s;

CREATE FUNCTION pg_temp.slot_uuid(n int) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$ SELECT md5('slot:' || n)::uuid $$;

-- ============================================================================
-- 1. Picker: otuge_pick_pose_version(slot, excluded_material)
-- ============================================================================

CREATE TEMP TABLE draws AS
SELECT n,
  (public.otuge_pick_pose_version(pg_temp.slot_uuid(n))).display_settings->>'poseId' AS normal_material,
  (public.otuge_pick_pose_version(pg_temp.slot_uuid(n))).id AS normal_id,
  (public.otuge_pick_pose_version(pg_temp.slot_uuid(n), 'pose_m1')).display_settings->>'poseId' AS excl_material,
  (public.otuge_pick_pose_version(pg_temp.slot_uuid(n), 'pose_m1')).id AS excl_id,
  (public.otuge_pick_pose_version(pg_temp.slot_uuid(n), NULL)).id AS null_id
FROM generate_series(1, 1400) n;

SELECT ok(NOT EXISTS (SELECT 1 FROM draws WHERE null_id IS DISTINCT FROM normal_id),
  'Without an excluded material the draw is the same as 0008');
SELECT ok(EXISTS (SELECT 1 FROM draws WHERE normal_material = 'pose_m1'),
  'Sanity: the normal draw does pick pose_m1 for some slots');
SELECT ok(NOT EXISTS (SELECT 1 FROM draws WHERE excl_material = 'pose_m1'),
  'Yesterday''s material (8 materials) is never drawn');
SELECT ok(NOT EXISTS (SELECT 1 FROM draws WHERE excl_id IN (pg_temp.pose_uuid(1, 1), pg_temp.pose_uuid(1, 2))),
  'Every scenario of yesterday''s material is excluded, not only the one shown');
SELECT ok(NOT EXISTS (SELECT 1 FROM draws WHERE normal_material <> 'pose_m1' AND excl_id <> normal_id),
  'Slots whose normal draw is another material keep exactly the same pose');
SELECT is((SELECT count(DISTINCT excl_material) FROM draws), 7::bigint, 'All other 7 materials can still be drawn');
-- Expected 200 per material (1400 / 7). Material-level ranking: m2 (3 scenarios) is not weighted up.
SELECT ok((SELECT min(c) >= 150 AND max(c) <= 250 FROM (SELECT count(*) c FROM draws GROUP BY excl_material) t),
  'After the exclusion each remaining material is drawn about equally (150..250 of 1400)');
SELECT ok((SELECT count(*) FROM draws WHERE excl_material = 'pose_m2') BETWEEN 150 AND 250,
  'A material with three scenarios is not drawn more often than the others');
SELECT is((SELECT count(DISTINCT excl_id) FROM draws WHERE excl_material = 'pose_m2'), 3::bigint,
  'Every scenario of a remaining material can still be drawn');
SELECT ok(NOT EXISTS (SELECT 1 FROM draws d WHERE d.excl_id IS DISTINCT FROM
    (public.otuge_pick_pose_version(pg_temp.slot_uuid(d.n), 'pose_m1')).id),
  'The excluded draw is deterministic for the same slot');
SELECT ok(NOT EXISTS (SELECT 1 FROM generate_series(1, 200) n
    WHERE (public.otuge_pick_pose_version(pg_temp.slot_uuid(n), 'pose_unknown')).id
          IS DISTINCT FROM (public.otuge_pick_pose_version(pg_temp.slot_uuid(n))).id),
  'An excluded material that is not active changes nothing');

-- Two materials: always the other one.
UPDATE pose_versions SET is_active = COALESCE(display_settings->>'poseId' IN ('pose_m1', 'pose_m3'), false);
SELECT ok(NOT EXISTS (SELECT 1 FROM generate_series(1, 300) n
    WHERE (public.otuge_pick_pose_version(pg_temp.slot_uuid(n), 'pose_m1')).display_settings->>'poseId' <> 'pose_m3'),
  'With two materials the other material is always drawn');

-- One material: the exclusion is dropped and the normal draw is used.
UPDATE pose_versions SET is_active = COALESCE(display_settings->>'poseId' = 'pose_m1', false);
SELECT ok(NOT EXISTS (SELECT 1 FROM generate_series(1, 300) n
    WHERE (public.otuge_pick_pose_version(pg_temp.slot_uuid(n), 'pose_m1')).id
          IS DISTINCT FROM (public.otuge_pick_pose_version(pg_temp.slot_uuid(n))).id),
  'With only one material the exclusion is dropped (normal draw, both scenarios possible)');
SELECT is((SELECT count(DISTINCT (public.otuge_pick_pose_version(pg_temp.slot_uuid(n), 'pose_m1')).id)
    FROM generate_series(1, 300) n), 2::bigint, 'With one material both of its scenarios can be drawn');

UPDATE pose_versions SET is_active = false;
SELECT is((public.otuge_pick_pose_version(pg_temp.slot_uuid(1), 'pose_m1')).id, NULL::uuid,
  'No active scenario returns no row');

-- ============================================================================
-- 2. Daily claim
-- ============================================================================

UPDATE pose_versions SET is_active = (pose_id LIKE 'scn_m%');

-- A registered user whose latest published fortune used p_pose on p_date (JST).
CREATE FUNCTION pg_temp.user_with_published(p_id uuid, p_pose uuid, p_date date, p_kind text DEFAULT 'initial')
RETURNS void LANGUAGE plpgsql AS $$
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
  VALUES (p_id, 'notice', 'fields', ARRAY['occupation'], now());
  INSERT INTO fortune_slots (id, user_id, slot_kind, status, avatar_version_id, pose_version_id, generation,
    publish_date, target_date, body, body_source, published_at, prerendered_image_key)
  VALUES (v_slot, p_id, 'initial', 'published', v_avatar, p_pose, 1,
    p_date, p_date + 1, '公開済みの予言', 'llm', (p_date + time '10:00') AT TIME ZONE 'Asia/Tokyo', p_id || '/initial.png');
  UPDATE user_delivery_states
  SET initial_completed_date = p_date, latest_fortune_slot_id = v_slot
  WHERE user_id = p_id;
END;
$$;

-- Reserve the D daily slot (publish 08:00, generation from 07:15) and claim it.
CREATE FUNCTION pg_temp.claim_d(p_user uuid) RETURNS jsonb
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM reserve_daily_fortune_slot(p_user, '2026-12-12 00:05+09', 0);
  RETURN claim_daily_fortune_slot(p_user, 'notice', 'fields', 600, '2026-12-12 07:20+09');
END;
$$;
CREATE FUNCTION pg_temp.material_of(p_slot uuid) RETURNS text
LANGUAGE sql AS $$
  SELECT p.display_settings->>'poseId' FROM fortune_slots f JOIN pose_versions p ON p.id = f.pose_version_id WHERE f.id = p_slot
$$;
CREATE FUNCTION pg_temp.u(n int) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$ SELECT ('00000000-0000-0000-0000-0000000011' || lpad(n::text, 2, '0'))::uuid $$;

-- Users 1..40: yesterday's fortune used material m1 (scenario a).
SELECT pg_temp.user_with_published(pg_temp.u(n), pg_temp.pose_uuid(1, 1), '2026-12-11') FROM generate_series(1, 40) n;
-- User 41: yesterday's fortune used m5. User 42: last fortune was two days ago (m1). User 43: same day (m1).
SELECT pg_temp.user_with_published(pg_temp.u(41), pg_temp.pose_uuid(5, 1), '2026-12-11');
SELECT pg_temp.user_with_published(pg_temp.u(42), pg_temp.pose_uuid(1, 1), '2026-12-10');

CREATE TEMP TABLE published_before AS SELECT * FROM fortune_slots WHERE status = 'published';

CREATE TEMP TABLE claims AS SELECT n, pg_temp.claim_d(pg_temp.u(n)) AS c FROM generate_series(1, 42) n;

SELECT is((SELECT count(*) FROM claims WHERE c->>'claimed' = 'true'), 42::bigint, 'All 42 daily claims succeed');
SELECT ok(NOT EXISTS (SELECT 1 FROM claims WHERE n <= 40 AND pg_temp.material_of((c->>'slot_id')::uuid) = 'pose_m1'),
  'Daily claims never reuse yesterday''s material (40 users)');
SELECT ok(NOT EXISTS (SELECT 1 FROM claims WHERE n <= 40 AND
    (SELECT pose_version_id FROM fortune_slots WHERE id = (c->>'slot_id')::uuid)
    IS DISTINCT FROM (public.otuge_pick_pose_version((c->>'slot_id')::uuid, 'pose_m1')).id),
  'The daily claim uses the excluding two-stage draw for the slot');
SELECT is((SELECT pose_version_id FROM fortune_slots WHERE id = (SELECT (c->>'slot_id')::uuid FROM claims WHERE n = 41)),
  (public.otuge_pick_pose_version((SELECT (c->>'slot_id')::uuid FROM claims WHERE n = 41), 'pose_m5')).id,
  'Each user excludes only their own previous material (another user, m5)');
SELECT is((SELECT pose_version_id FROM fortune_slots WHERE id = (SELECT (c->>'slot_id')::uuid FROM claims WHERE n = 42)),
  (public.otuge_pick_pose_version((SELECT (c->>'slot_id')::uuid FROM claims WHERE n = 42))).id,
  'No fortune published yesterday (last one two days ago): normal draw');
SELECT results_eq('SELECT * FROM fortune_slots WHERE id IN (SELECT id FROM published_before) ORDER BY id',
  'SELECT * FROM published_before ORDER BY id', 'Published fortunes are not changed by the claims');

-- Generation inputs keep 0006 rules: only consented items are sent.
SELECT is((SELECT c->'profile_snapshot' FROM claims WHERE n = 1), '{"occupation": "研究者"}'::jsonb,
  'The generation input still contains only the consented items');

-- Retry: a slot whose pose is already fixed keeps it, even if it is yesterday's material.
SELECT pg_temp.user_with_published(pg_temp.u(50), pg_temp.pose_uuid(1, 1), '2026-12-11');
SELECT reserve_daily_fortune_slot(pg_temp.u(50), '2026-12-12 00:05+09', 0);
UPDATE fortune_slots SET pose_version_id = pg_temp.pose_uuid(1, 2)
WHERE user_id = pg_temp.u(50) AND slot_kind = 'daily';
SELECT is(claim_daily_fortune_slot(pg_temp.u(50), 'notice', 'fields', 600, '2026-12-12 07:20+09')->>'claimed', 'true',
  'Retry claim succeeds');
SELECT is((SELECT pose_version_id FROM fortune_slots WHERE user_id = pg_temp.u(50) AND slot_kind = 'daily'),
  pg_temp.pose_uuid(1, 2), 'A retry keeps the pose already fixed for the slot (no new draw)');

-- Consent and profile requirements are unchanged.
SELECT pg_temp.user_with_published(pg_temp.u(51), pg_temp.pose_uuid(1, 1), '2026-12-11');
SELECT pg_temp.user_with_published(pg_temp.u(52), pg_temp.pose_uuid(1, 1), '2026-12-11');
UPDATE profiles SET gender = NULL WHERE user_id = pg_temp.u(52);
SELECT is(pg_temp.claim_d(pg_temp.u(51))->>'claimed', 'true', 'Sanity: user 51 can claim');
SELECT is(claim_daily_fortune_slot(pg_temp.u(52), 'v2-notice', 'fields', 600, '2026-12-12 07:20+09')->>'reason',
  'no_slot', 'Sanity: user 52 has no slot yet');
SELECT reserve_daily_fortune_slot(pg_temp.u(52), '2026-12-12 00:05+09', 0);
SELECT is(claim_daily_fortune_slot(pg_temp.u(52), 'v2-notice', 'fields', 600, '2026-12-12 07:20+09')->>'reason',
  'consent_invalid', 'A consent for an older notice version is still refused');
SELECT is(claim_daily_fortune_slot(pg_temp.u(52), 'notice', 'fields', 600, '2026-12-12 07:20+09')->>'reason',
  'missing_requirements', 'An incomplete profile is still refused');

-- ============================================================================
-- 3. Previous-day lookup: date crossing and delivery stop/resume
-- ============================================================================

SELECT is(otuge_previous_day_material((SELECT d FROM user_delivery_states d WHERE user_id = pg_temp.u(41)), '2026-12-12'),
  'pose_m5', 'A fortune published on D-1 is yesterday''s for D');
SELECT is(otuge_previous_day_material((SELECT d FROM user_delivery_states d WHERE user_id = pg_temp.u(41)), '2026-12-11'),
  NULL, 'A fortune published today is not "yesterday''s"');
SELECT is(otuge_previous_day_material((SELECT d FROM user_delivery_states d WHERE user_id = pg_temp.u(41)), '2026-12-13'),
  NULL, 'Two days later the D-1 fortune no longer counts');
-- Stop and resume increase the generation but keep latest_fortune_slot_id (0004).
UPDATE user_delivery_states SET generation = generation + 1 WHERE user_id = pg_temp.u(41);
SELECT is(otuge_previous_day_material((SELECT d FROM user_delivery_states d WHERE user_id = pg_temp.u(41)), '2026-12-12'),
  'pose_m5', 'After stop and resume on the next day, yesterday''s fortune still counts');

SELECT * FROM finish();
ROLLBACK;
