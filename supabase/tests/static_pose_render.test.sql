-- Static pose render settings (0005_static_pose_render.sql)
-- display_settings validation, GET /fortunes/latest render.pose shape, legacy compatibility,
-- non-exposure of internal pose data, revisions, and the 0004 delivery/generation rules.
-- Simulated clock: every RPC receives p_now. JST = UTC+9. All poses here are fictional test data.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap;
SET LOCAL search_path TO public, extensions;
SET LOCAL timezone TO 'UTC';
SELECT plan(128);

\set a '00000000-0000-0000-0000-0000000005a1'
\set b '00000000-0000-0000-0000-0000000005a2'
\set c '00000000-0000-0000-0000-0000000005a3'
\set pose_r1 '99999999-0000-0000-0000-0000000005a1'
\set pose_r2 '99999999-0000-0000-0000-0000000005a2'
\set pose_legacy '99999999-0000-0000-0000-0000000005a3'
\set pose_eve '99999999-0000-0000-0000-0000000005a4'
\set d '00000000-0000-0000-0000-0000000005a4'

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

-- Reserve + claim + complete the initial slot (published immediately) and return the slot id.
CREATE FUNCTION pg_temp.publish_initial(p_user uuid, p_body text, p_now timestamptz) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_claim jsonb;
BEGIN
  PERFORM reserve_initial_fortune_slot(p_user, 'notice', 'fields', p_now);
  v_claim := claim_initial_fortune_slot(p_user, 'notice', 'fields', 600, p_now);
  PERFORM complete_initial_fortune_slot((v_claim->>'slot_id')::uuid, p_user,
    (v_claim->>'run_token')::uuid, (v_claim->>'generation')::bigint, p_body, 'llm', NULL,
    'notice', 'fields', p_now);
  RETURN (v_claim->>'slot_id')::uuid;
END;
$$;

CREATE FUNCTION pg_temp.v(p jsonb) RETURNS boolean
LANGUAGE sql AS $$ SELECT otuge_pose_render_settings_is_valid(p) $$;

CREATE FUNCTION pg_temp.keys(p jsonb) RETURNS text[]
LANGUAGE sql AS $$ SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) AS k $$;

CREATE FUNCTION pg_temp.gen(p_user uuid) RETURNS bigint
LANGUAGE sql AS $$ SELECT generation FROM user_delivery_states WHERE user_id = p_user $$;

-- A valid fictional render setting (same shape as the dev seed, different values).
\set good '{"renderFormat":"otuge-pose-render-v1","poseId":"test_skel_a","backgroundId":"bg_test_room","camera":{"width":672,"height":928,"fov":34,"near":0.01,"far":100,"position":[1.2,0.9,3.3],"lookAt":[0,0.8,0],"scaleWithAvatar":true,"referenceModelScale":0.9},"staticPose":{"format":"otuge-static-pose-v1","coordinateSystem":"vrm1-normalized-humanoid","hipsPosition":{"yRatio":0.95,"inPlace":true},"bones":{"hips":[0,0,0,1],"leftUpperArm":[0,0,-0.5,0.866025],"rightUpperArm":[0,0,0.5,0.866025]}}}'

-- ============================================================================
-- 1. Validator: accepted shapes
-- ============================================================================

SELECT ok(pg_temp.v(:'good'::jsonb), 'A complete render setting is valid');
SELECT ok(pg_temp.v('{}'::jsonb), 'Legacy empty object is valid');
SELECT ok(pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,hipsPosition}', 'null')),
  'hipsPosition may be an explicit null');
SELECT ok(pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,hipsPosition}',
  '{"yRatio":0.9,"inPlace":false,"xzRatio":[0.03,1.27]}')), 'hipsPosition with xzRatio and inPlace=false');
SELECT ok(pg_temp.v(jsonb_set(:'good'::jsonb #- '{camera,referenceModelScale}',
  '{camera,scaleWithAvatar}', 'false')), 'referenceModelScale is optional when scaleWithAvatar=false');
SELECT ok(pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,bones}',
  (SELECT jsonb_object_agg(n, '[0,0,0,1]'::jsonb) FROM unnest(otuge_vrm1_humanoid_bone_names()) AS n))),
  'All 55 VRM 1.0 humanoid bones are accepted');
SELECT is(cardinality(otuge_vrm1_humanoid_bone_names()), 55, 'The VRM 1.0 bone list has 55 names');

-- ============================================================================
-- 2. Validator: rejected shapes (missing keys, JSON null, wrong types, odd quaternions, size)
-- ============================================================================

SELECT ok(NOT pg_temp.v('null'::jsonb), 'JSON null as a whole is invalid');
SELECT ok(NOT pg_temp.v('[]'::jsonb), 'An array is invalid');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{renderFormat}', '"otuge-pose-render-v2"')),
  'Unknown renderFormat');
SELECT ok(NOT pg_temp.v(:'good'::jsonb - 'renderFormat'), 'Missing renderFormat');
SELECT ok(NOT pg_temp.v(:'good'::jsonb - 'camera'), 'Missing camera');
SELECT ok(NOT pg_temp.v(:'good'::jsonb - 'staticPose'), 'Missing staticPose');
SELECT ok(NOT pg_temp.v(:'good'::jsonb - 'backgroundId'), 'Missing backgroundId');
SELECT ok(NOT pg_temp.v(:'good'::jsonb - 'poseId'), 'Missing material poseId');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{poseId}', 'null')), 'poseId JSON null');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{poseId}', '"Walking 0.733"')), 'poseId with invalid characters');
SELECT ok(NOT pg_temp.v(:'good'::jsonb || '{"sourcePath":"/private/pose.fbx"}'),
  'Unknown top-level key (e.g. a source path) is rejected');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{backgroundId}', 'null')), 'backgroundId JSON null');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{backgroundId}', '12')), 'backgroundId number');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{backgroundId}', '"BG_Room"')), 'backgroundId uppercase');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{backgroundId}', '""')), 'backgroundId empty');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{backgroundId}', to_jsonb(repeat('a', 65)))),
  'backgroundId longer than 64');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera}', 'null')), 'camera JSON null');
SELECT ok(NOT pg_temp.v(:'good'::jsonb #- '{camera,fov}'), 'camera.fov missing');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,trackHipsXZ}', 'true')), 'Unknown camera key');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,width}', '"672"')), 'camera.width as string');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,width}', '672.5')), 'camera.width not integer');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,width}', '4096')), 'camera.width too large');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,height}', '100000000')), 'camera.height too large');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,height}', '0')), 'camera.height zero');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,fov}', '0')), 'camera.fov zero');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,fov}', '179')), 'camera.fov too wide');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,near}', '0')), 'camera.near zero');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,far}', '0.001')), 'camera.far not beyond near');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,position}', '[1,2]')), 'camera.position 2 items');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,position}', '[1,"2",3]')),
  'camera.position with a string');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,position}', '[1,null,3]')),
  'camera.position with null');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,position}', '[1,2,1e9]')),
  'camera.position out of range');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,position}', '[0,0.8,0]')),
  'camera.position equal to lookAt');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,scaleWithAvatar}', '"true"')),
  'camera.scaleWithAvatar as string');
SELECT ok(NOT pg_temp.v(:'good'::jsonb #- '{camera,referenceModelScale}'),
  'scaleWithAvatar=true needs referenceModelScale');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,referenceModelScale}', 'null')),
  'referenceModelScale JSON null');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{camera,referenceModelScale}', '-1')),
  'referenceModelScale negative');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose}', 'null')), 'staticPose JSON null');
SELECT ok(NOT pg_temp.v(:'good'::jsonb #- '{staticPose,bones}'), 'staticPose.bones missing');
SELECT ok(NOT pg_temp.v(:'good'::jsonb #- '{staticPose,hipsPosition}'), 'staticPose.hipsPosition missing');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,sourceClipName}', '"clip"')),
  'Extraction metadata (sourceClipName) is rejected');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,format}', '"otuge-static-pose-v2"')),
  'Unknown staticPose.format');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,coordinateSystem}', '"vrm0"')),
  'Unknown coordinateSystem');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,hipsPosition}', '{"inPlace":true}')),
  'hipsPosition without yRatio');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,hipsPosition}', '{"yRatio":0}')),
  'hipsPosition.yRatio zero');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,hipsPosition}', '{"yRatio":1,"note":"x"}')),
  'Unknown hipsPosition key');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,hipsPosition}', '{"yRatio":1,"inPlace":"yes"}')),
  'hipsPosition.inPlace as string');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,hipsPosition}', '{"yRatio":1,"xzRatio":[1,2,3]}')),
  'hipsPosition.xzRatio 3 items');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,bones}', '{}')), 'No bones');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,bones}', '[]')), 'bones as array');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,bones,mixamorigHips}', '[0,0,0,1]')),
  'Non-VRM bone name is rejected');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,bones,hips}', '[0,0,1]')), 'Quaternion 3 items');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,bones,hips}', '[0,0,0,0]')), 'Zero quaternion');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,bones,hips}', '[0,0,0,0.9]')),
  'Non-unit quaternion');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,bones,hips}', '[0,0,2,1]')),
  'Quaternion component out of range');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,bones,hips}', '[0,0,null,1]')),
  'Quaternion with null');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,bones,hips}', '[0,0,"0",1]')),
  'Quaternion with a string');
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,bones,hips}', 'null')), 'Bone JSON null');
-- Over 16 KiB: a valid unit quaternion written with a huge number of digits.
SELECT ok(NOT pg_temp.v(jsonb_set(:'good'::jsonb, '{staticPose,bones,hips}',
  ('[0,0,0,1.' || repeat('0', 16000) || ']')::jsonb)), 'Settings larger than 16 KiB are rejected');

-- ============================================================================
-- 3. Constraint on pose_versions, immutability, revisions, existing data
-- ============================================================================

SELECT is((SELECT display_settings FROM pose_versions WHERE pose_id = 'pose_001'), '{}'::jsonb,
  'pose_001 keeps its empty display_settings');
SELECT is((SELECT asset_url || ' ' || camera_id FROM pose_versions WHERE pose_id = 'pose_001'),
  '/examples/pose.fbx default', 'pose_001 content is unchanged');

SELECT throws_ok(format($$INSERT INTO pose_versions (pose_id, revision, asset_url, frame_seconds,
  description, draft_body, license_note, credit_text, display_settings) VALUES ('bad_pose', 1, 'src',
  0, 'd', '原案。', 'l', 'c', %L)$$, :'good'::jsonb || '{"note":"x"}'),
  '23514', 'new row for relation "pose_versions" violates check constraint "pose_versions_render_settings_check"',
  'INSERT with an unknown key is rejected by the constraint');
SELECT throws_ok(format($$INSERT INTO pose_versions (pose_id, revision, asset_url, frame_seconds,
  description, draft_body, license_note, credit_text, display_settings) VALUES ('bad_pose', 1, 'src',
  0, 'd', '原案。', 'l', 'c', %L)$$, jsonb_set(:'good'::jsonb, '{staticPose,bones,hips}', '[0,0,0,0]')),
  '23514', 'new row for relation "pose_versions" violates check constraint "pose_versions_render_settings_check"',
  'INSERT with a zero quaternion is rejected by the constraint');

-- pose_versions rows are scenarios (pose_versions.pose_id = scenarioId); display_settings.poseId is
-- the material (skeleton) ID. Only scenario test_render is active, so the claim below picks it.
UPDATE pose_versions SET is_active = false;
SELECT lives_ok(format($$INSERT INTO pose_versions (id, pose_id, revision, asset_url, frame_seconds,
  description, draft_body, camera_id, display_settings, license_note, credit_text, is_active)
  VALUES (%L, 'test_render', 1, 'private-source:clip_a', 0.733, '秘密のポーズ説明XYZ',
  '駅の階段で、ふと足元を見つめている。', 'cheki_test', %L, 'PRIVATE-LICENSE-NOTE', 'PRIVATE-CREDIT', true)$$,
  :'pose_r1', :'good'), 'A valid render scenario can be registered');
-- Another scenario reusing the same skeleton (poseId test_skel_a) with its own background,
-- camera, description, draft and time window.
SELECT lives_ok(format($$INSERT INTO pose_versions (id, pose_id, revision, asset_url, frame_seconds,
  description, draft_body, camera_id, display_settings, license_note, credit_text, is_active,
  window_start, window_end)
  VALUES (%L, 'test_scn_evening', 1, 'private-source:clip_a', 0.733, '夕方の帰り道のシチュエーション',
  '夕焼けの帰り道で、ふと立ち止まって空を見上げる。', 'cheki_low', %L, 'l', 'c', false, '17:00', '19:55')$$,
  :'pose_eve', jsonb_set(jsonb_set(:'good'::jsonb, '{backgroundId}', '"bg_evening"'),
    '{camera,position}', '[0.5,0.6,3.0]')),
  'A second scenario can reuse the same skeleton');
-- A second still frame of the same source clip is just another row (no schema change).
SELECT lives_ok(format($$INSERT INTO pose_versions (pose_id, revision, asset_url, frame_seconds,
  description, draft_body, camera_id, display_settings, license_note, credit_text, is_active)
  VALUES ('test_render_other_frame', 1, 'private-source:clip_a', 0.267, '同じ素材の別の瞬間',
  '交差点で信号を待ちながら空を見上げる。', 'cheki_side', %L, 'l', 'c', false)$$,
  jsonb_set(jsonb_set(:'good'::jsonb, '{backgroundId}', '"bg_other"'), '{poseId}', '"test_skel_other"')),
  'Another still pose from the same source can be registered');
INSERT INTO pose_versions (id, pose_id, revision, asset_url, frame_seconds, description, draft_body,
  license_note, credit_text, is_active)
VALUES (:'pose_legacy', 'test_legacy', 1, '/examples/legacy.fbx', 0.1, '旧形式のポーズ',
  '旧形式の原案。', 'l', 'c', false);

SELECT throws_ok(format($$UPDATE pose_versions SET display_settings = %L WHERE id = %L$$,
  jsonb_set(:'good'::jsonb, '{backgroundId}', '"bg_changed"'), :'pose_r1'),
  '23514', 'pose_versions content attributes are immutable', 'display_settings cannot be rewritten');
SELECT throws_ok(format($$UPDATE pose_versions SET camera_id = 'other' WHERE id = %L$$, :'pose_r1'),
  '23514', 'pose_versions content attributes are immutable', 'camera_id cannot be rewritten');

-- ============================================================================
-- 4. GET /fortunes/latest with a render pose: shape and non-exposure
-- ============================================================================

SELECT pg_temp.ready_user(:'a');
SELECT pg_temp.ready_user(:'b');
SELECT pg_temp.ready_user(:'c');

-- 12/10 10:00 JST
SELECT pg_temp.publish_initial(:'a', '静かな発見がある。', '2026-12-10 01:00+00') AS slot_a \gset
SELECT get_latest_fortune(:'a', '2026-12-10 01:05+00') AS latest_a \gset

SELECT is(:'latest_a'::jsonb->>'status', 'published', 'A: published');
SELECT is(pg_temp.keys(:'latest_a'::jsonb->'fortune'),
  ARRAY['body', 'id', 'publishDate', 'render', 'targetAt', 'targetDate'], 'Fortune keys are unchanged');
SELECT is(pg_temp.keys(:'latest_a'::jsonb->'fortune'->'render'), ARRAY['avatar', 'image', 'pose'],
  'Render keys are unchanged');
SELECT is(pg_temp.keys(:'latest_a'::jsonb->'fortune'->'render'->'pose'),
  ARRAY['backgroundId', 'camera', 'cameraId', 'poseId', 'scenarioId', 'staticPose'],
  'render.pose has exactly scenarioId, poseId, cameraId, backgroundId, camera, staticPose');
SELECT is(:'latest_a'::jsonb->'fortune'->'render'->'pose',
  jsonb_build_object('scenarioId', 'test_render', 'poseId', 'test_skel_a', 'cameraId', 'cheki_test',
    'backgroundId', :'good'::jsonb->'backgroundId', 'camera', :'good'::jsonb->'camera',
    'staticPose', :'good'::jsonb->'staticPose'),
  'render.pose carries the registered settings unchanged');
SELECT is(pg_temp.keys(:'latest_a'::jsonb->'fortune'->'render'->'pose'->'staticPose'),
  ARRAY['bones', 'coordinateSystem', 'format', 'hipsPosition'], 'staticPose has only its four keys');
SELECT ok(NOT (:'latest_a'::jsonb->'fortune'->'render'->'pose' ?| ARRAY['assetUrl', 'frameSeconds']),
  'assetUrl and frameSeconds are no longer returned');
SELECT ok(:'latest_a' NOT LIKE '%private-source%' AND :'latest_a' NOT LIKE '%0.733%',
  'The extraction source (asset_url, frame_seconds) is not exposed');
SELECT ok(:'latest_a' NOT LIKE '%秘密のポーズ説明XYZ%' AND :'latest_a' NOT LIKE '%PRIVATE-%'
  AND :'latest_a' NOT LIKE '%renderFormat%' AND :'latest_a' NOT LIKE '%revision%'
  AND :'latest_a' NOT LIKE '%' || :'pose_r1' || '%',
  'Description, license, credit, renderFormat, revision and the pose row id are not exposed');
SELECT is(:'latest_a'::jsonb->'fortune'->>'id', :'slot_a', 'A: the published slot is returned');
SELECT ok((:'latest_a'::jsonb->'fortune'->>'body') LIKE '12月11日 __:__、静かな発見がある。',
  'Body is still composed with the target date and time');
SELECT ok((:'latest_a'::jsonb->'fortune'->>'targetAt') LIKE '2026-12-11T__:__:00+09:00',
  'targetAt is still returned');
SELECT is(:'latest_a'::jsonb->'fortune'->'render'->'image', 'null'::jsonb, 'image stays null');
SELECT is(get_latest_fortune(:'a', '2026-12-10 00:59+00'), '{"status":"waiting"}'::jsonb,
  'Before the publication time: waiting, no render data');

-- ============================================================================
-- 5. Legacy pose (display_settings = '{}'): body readable, render fields null
-- ============================================================================

UPDATE pose_versions SET is_active = (id = :'pose_legacy');
SELECT pg_temp.publish_initial(:'b', '旧形式でも本文は読める。', '2026-12-10 01:00+00') AS slot_b \gset
SELECT get_latest_fortune(:'b', '2026-12-10 01:05+00') AS latest_b \gset
SELECT is(:'latest_b'::jsonb->>'status', 'published', 'Legacy: still published');
SELECT is(:'latest_b'::jsonb->'fortune'->'render'->'pose',
  '{"scenarioId":"test_legacy","poseId":"test_legacy","cameraId":"default","backgroundId":null,"camera":null,"staticPose":null}'::jsonb,
  'Legacy: the three render fields are JSON null, poseId falls back to the row ID');
SELECT ok((:'latest_b'::jsonb->'fortune'->>'body') LIKE '%、旧形式でも本文は読める。',
  'Legacy: body is returned');
SELECT ok(:'latest_b' NOT LIKE '%legacy.fbx%', 'Legacy: asset_url is not exposed');

-- ============================================================================
-- 6. A new revision does not change published results
-- ============================================================================

SELECT lives_ok(format($$INSERT INTO pose_versions (id, pose_id, revision, asset_url, frame_seconds,
  description, draft_body, camera_id, display_settings, license_note, credit_text, is_active)
  VALUES (%L, 'test_render', 2, 'private-source:clip_a', 0.733, '秘密のポーズ説明XYZ',
  '駅の階段で、ふと足元を見つめている。', 'cheki_test', %L, 'l', 'c', true)$$,
  :'pose_r2', jsonb_set(jsonb_set(jsonb_set(:'good'::jsonb, '{backgroundId}', '"bg_rev2"'),
    '{staticPose,bones,hips}', '[0,0.258819,0,0.965926]'), '{poseId}', '"test_skel_a_fix1"')),
  'Revision 2 of the same scenario can be added (corrected skeleton under a new material poseId)');
SELECT lives_ok(format($$UPDATE pose_versions SET is_active = (id = %L)$$, :'pose_r2'),
  'Old revisions are retired with is_active only');
SELECT is(get_latest_fortune(:'a', '2026-12-10 01:10+00')->'fortune'->'render'->'pose',
  :'latest_a'::jsonb->'fortune'->'render'->'pose', 'A: the published result still renders revision 1');
SELECT throws_ok(format($$UPDATE fortune_slots SET pose_version_id = %L WHERE id = %L$$, :'pose_r2', :'slot_a'),
  '23514', 'published fortune content is immutable', 'A published slot cannot switch to the new revision');

SELECT pg_temp.publish_initial(:'c', '新しい版のポーズ。', '2026-12-10 01:00+00') AS slot_c \gset
SELECT is(get_latest_fortune(:'c', '2026-12-10 01:05+00')->'fortune'->'render'->'pose'->>'backgroundId',
  'bg_rev2', 'C: a new result uses the active revision');
SELECT is(get_latest_fortune(:'c', '2026-12-10 01:05+00')->'fortune'->'render'->'pose'->'staticPose'->'bones'->'hips',
  '[0,0.258819,0,0.965926]'::jsonb, 'C: with the revision 2 bones');
SELECT is(get_latest_fortune(:'c', '2026-12-10 01:05+00')->'fortune'->'render'->'pose'->>'scenarioId',
  'test_render', 'C: same scenarioId (revision is internal)');
SELECT is(get_latest_fortune(:'c', '2026-12-10 01:05+00')->'fortune'->'render'->'pose'->>'poseId',
  'test_skel_a_fix1', 'C: the new material poseId');

-- ============================================================================
-- 6b. One skeleton, several scenarios
-- ============================================================================

SELECT pg_temp.ready_user(:'d');
UPDATE pose_versions SET is_active = (id = :'pose_eve');
SELECT pg_temp.publish_initial(:'d', '夕方に良いことがある。', '2026-12-10 01:00+00') AS slot_d \gset
SELECT get_latest_fortune(:'d', '2026-12-10 01:05+00') AS latest_d \gset
SELECT is(:'latest_d'::jsonb->'fortune'->'render'->'pose'->>'scenarioId', 'test_scn_evening',
  'D: the evening scenario is returned');
SELECT is(:'latest_d'::jsonb->'fortune'->'render'->'pose'->>'poseId', 'test_skel_a',
  'D: it shares the material poseId with scenario test_render');
SELECT is(:'latest_d'::jsonb->'fortune'->'render'->'pose'->'staticPose',
  :'latest_a'::jsonb->'fortune'->'render'->'pose'->'staticPose', 'D: same skeleton data as A');
SELECT is(:'latest_d'::jsonb->'fortune'->'render'->'pose'->>'backgroundId', 'bg_evening',
  'D: its own background');
SELECT is(:'latest_d'::jsonb->'fortune'->'render'->'pose'->'camera'->'position', '[0.5,0.6,3.0]'::jsonb,
  'D: its own camera');
SELECT ok(substr(:'latest_d'::jsonb->'fortune'->>'targetAt', 12, 5) BETWEEN '17:00' AND '19:55',
  'D: the target time comes from the scenario time window');

-- ============================================================================
-- 7. Delivery stop / next-day resume / generation (0004 behaviour kept)
-- ============================================================================

-- 12/10 11:00 JST stop
SELECT is(set_delivery_enabled(:'a', false, '2026-12-10 02:00+00')->>'outcome', 'stopped', 'A: stopped');
SELECT is(get_latest_fortune(:'a', '2026-12-10 02:01+00'), '{"status":"stopped"}'::jsonb,
  'Stopped: no render data');
-- 12/10 12:00 JST resume -> resume_on 12/11
SELECT is(set_delivery_enabled(:'a', true, '2026-12-10 03:00+00')->>'resumeOn', '2026-12-11', 'A: resume tomorrow');
SELECT is(get_latest_fortune(:'a', '2026-12-10 14:59:59+00'), '{"status":"stopped"}'::jsonb,
  'Waiting to resume: stopped, no render data');
SELECT is(get_latest_fortune(:'a', '2026-12-10 15:00+00'), '{"status":"waiting"}'::jsonb,
  'Resume day: the result from before the stop is not shown again (waiting)');
SELECT is((SELECT status FROM fortune_slots WHERE id = :'slot_a'), 'published', 'The old result row is kept');

-- A daily result of the current generation published on 12/11 09:00 JST with revision 2.
INSERT INTO fortune_slots (user_id, slot_kind, status, generation, publish_date, target_date,
  scheduled_generate_at, scheduled_publish_at, avatar_version_id, pose_version_id, body, body_source,
  published_at)
SELECT :'a', 'daily', 'published', pg_temp.gen(:'a'), '2026-12-11', '2026-12-12',
  '2026-12-10 23:30+00', '2026-12-11 00:00+00', avatar_version_id, :'pose_r2', '再開後の予言。', 'llm',
  '2026-12-11 00:00+00'
FROM fortune_slots WHERE id = :'slot_a'
RETURNING id AS slot_new \gset
UPDATE user_delivery_states SET latest_fortune_slot_id = :'slot_new' WHERE user_id = :'a';
SELECT is(get_latest_fortune(:'a', '2026-12-10 23:59+00'), '{"status":"waiting"}'::jsonb,
  'Before the new publication time: waiting');
SELECT is(get_latest_fortune(:'a', '2026-12-11 00:00+00')->'fortune'->>'id', :'slot_new',
  'The post-resume result is shown');
SELECT is(get_latest_fortune(:'a', '2026-12-11 00:00+00')->'fortune'->'render'->'pose'->>'backgroundId',
  'bg_rev2', 'with the render settings of its own pose revision');
SELECT is(set_delivery_enabled(:'a', false, '2026-12-11 01:00+00')->>'outcome', 'stopped', 'A: stopped again');
SELECT is(set_delivery_enabled(:'a', true, '2026-12-11 01:30+00')->>'resumeOn', '2026-12-12', 'A: resume again');
SELECT is(get_latest_fortune(:'a', '2026-12-11 15:00+00'), '{"status":"waiting"}'::jsonb,
  'An older-generation result with render data is hidden after the next stop');

-- ============================================================================
-- 8. Privileges
-- ============================================================================

SELECT ok(has_function_privilege('service_role', 'public.get_latest_fortune(uuid,timestamptz)', 'EXECUTE'),
  'service_role can call get_latest_fortune');
SELECT ok(NOT has_function_privilege('authenticated', 'public.get_latest_fortune(uuid,timestamptz)', 'EXECUTE'),
  'authenticated cannot call get_latest_fortune');
SELECT ok(NOT has_function_privilege('anon', 'public.get_latest_fortune(uuid,timestamptz)', 'EXECUTE'),
  'anon cannot call get_latest_fortune');
SELECT ok(NOT has_function_privilege('authenticated', 'public.otuge_pose_render_settings_is_valid(jsonb)', 'EXECUTE'),
  'authenticated cannot call the validator');
SELECT ok(NOT has_function_privilege('anon', 'public.otuge_pose_render_settings_is_valid(jsonb)', 'EXECUTE'),
  'anon cannot call the validator');
SELECT ok(has_function_privilege('service_role', 'public.otuge_pose_render_settings_is_valid(jsonb)', 'EXECUTE'),
  'service_role can run the validator (pose registration)');
SELECT ok(NOT has_function_privilege('authenticated', 'public.otuge_jsonb_is_unit_quaternion(jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.otuge_jsonb_is_number_array(jsonb,integer,numeric)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.otuge_vrm1_humanoid_bone_names()', 'EXECUTE'),
  'authenticated cannot call the helper functions');
-- Role switches: record results with set_config and assert after RESET ROLE (pgTAP state is
-- owned by the test owner).
SET LOCAL ROLE service_role;
SELECT set_config('otuge.sr_valid', otuge_pose_render_settings_is_valid(:'good'::jsonb)::text, true);
RESET ROLE;
SELECT is(current_setting('otuge.sr_valid'), 'true', 'The validator works as service_role');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'a', 'role', 'authenticated')::text, true);
SELECT set_config('otuge.client_poses', (SELECT count(*)::text FROM pose_versions), true);
RESET ROLE;
SELECT is(current_setting('otuge.client_poses'), '0', 'Clients still cannot read pose_versions directly');

SELECT * FROM finish();
ROLLBACK;
