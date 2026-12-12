BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;
SELECT plan(10);

UPDATE pose_versions SET is_active = false;
SELECT is((public.otuge_pick_pose_version('00000000-0000-0000-0000-000000000001')).id,
  NULL::uuid, 'No eligible scenarios returns no row');

INSERT INTO pose_versions (id, pose_id, revision, asset_url, frame_seconds, description, draft_body,
  display_settings, license_note, credit_text, is_active)
SELECT ('99100000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid,
  CASE WHEN n = 9 THEN 'scn_test_1' ELSE 'scn_test_' || n END,
  CASE WHEN n = 1 THEN 2 ELSE 1 END, 'synthetic-test', 0, 'テスト用', '立っている。',
  jsonb_build_object('renderFormat', 'otuge-pose-render-v1',
    'poseId', CASE WHEN n <= 5 OR n = 9 THEN 'pose_walk' WHEN n = 6 THEN 'pose_sleep'
                   WHEN n <= 8 THEN 'pose_jump' ELSE 'pose_disabled' END,
    'backgroundId', 'bg_dev_gradient',
    'camera', '{"width":672,"height":928,"fov":34,"near":0.01,"far":100,"position":[1,1,3],"lookAt":[0,1,0],"scaleWithAvatar":false}'::jsonb,
    'staticPose', '{"format":"otuge-static-pose-v1","coordinateSystem":"vrm1-normalized-humanoid","hipsPosition":null,"bones":{"hips":[0,0,0,1]}}'::jsonb),
  'synthetic-test', 'synthetic-test', n <= 8
FROM generate_series(1, 10) n;

CREATE TEMP VIEW picks AS
SELECT n, p.id, p.display_settings->>'poseId' AS material
FROM generate_series(1, 100) n
CROSS JOIN LATERAL public.otuge_pick_pose_version(
  ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid
) p;

SELECT is((SELECT count(DISTINCT material) FROM picks), 3::bigint, 'All three enabled materials can win');
SELECT is((SELECT count(DISTINCT id) FROM picks), 8::bigint, 'Only enabled scenarios can win');
SELECT ok(NOT EXISTS (SELECT 1 FROM picks WHERE id IN (
  '99100000-0000-0000-0000-000000000009', '99100000-0000-0000-0000-000000000010'
)), 'Inactive old revision and inactive material are excluded');

SELECT ok(NOT EXISTS (SELECT 1 FROM picks p JOIN pose_versions v USING (id) WHERE v.display_settings = '{}'::jsonb),
  'Inactive legacy rows with display_settings = {} are never drawn');

SELECT throws_ok($$UPDATE pose_versions SET is_active = true WHERE id = '99100000-0000-0000-0000-000000000009'$$,
  '23505', NULL, 'A scenario cannot have two active revisions');
SELECT throws_ok($$INSERT INTO pose_versions (pose_id, revision, asset_url, frame_seconds, description, draft_body,
    license_note, credit_text, is_active) VALUES ('scn_test_1', 3, 'synthetic-test', 0, 'テスト用', '立っている。',
    'synthetic-test', 'synthetic-test', true)$$,
  '23505', NULL, 'A new active revision is rejected while the old one is still active');

CREATE TEMP TABLE before_removal AS SELECT * FROM picks;
UPDATE pose_versions SET is_active = false WHERE id = '99100000-0000-0000-0000-000000000001';
SELECT results_eq('SELECT n, material FROM picks ORDER BY n',
  'SELECT n, material FROM before_removal ORDER BY n', 'Removing one of several scenarios never changes which material wins');
SELECT results_eq(
  'SELECT n, id FROM picks WHERE n IN (SELECT n FROM before_removal WHERE id <> ''99100000-0000-0000-0000-000000000001'') ORDER BY n',
  'SELECT n, id FROM before_removal WHERE id <> ''99100000-0000-0000-0000-000000000001'' ORDER BY n',
  'Removing a scenario changes only selections that referred to it');

UPDATE pose_versions SET is_active = (pose_id = 'pose_001');
SELECT is((public.otuge_pick_pose_version('00000000-0000-0000-0000-000000000001')).pose_id,
  'pose_001', 'Legacy pose is eligible without display_settings.poseId');

SELECT * FROM finish();
ROLLBACK;
