-- OTUGE Static Pose Render Settings (Issue #6 / #28 BE side)
-- Each pose_versions row is one *scenario* (situation): its pose_id column holds the scenarioId,
-- and description / draft_body / time window / camera / background belong to that scenario.
-- The skeleton data (static pose) is identified by a separate material poseId stored in
-- display_settings, so the same static pose can be reused by several scenarios.
-- No new column and no pose/scenario IDs are hard-coded: adding a pose, a scenario, or another
-- still frame of the same source clip is a plain INSERT of a new pose_versions row.
--  * display_settings is either '{}' (legacy pose without render data, e.g. pose_001) or exactly
--      { renderFormat: 'otuge-pose-render-v1', poseId, backgroundId, camera, staticPose }
--    validated by a CHECK constraint. Unknown keys are rejected at every level, so extraction
--    metadata (source clip name, file paths, notes) can never be stored there or leak to the API.
--  * Rows are already immutable (0001/0003 trigger covers display_settings, camera_id, ...), and a
--    published slot keeps its pose_version_id (0003/0004 trigger). A changed pose is a new revision;
--    published fortunes keep rendering the revision they were generated with.
--  * GET /fortunes/latest: render.pose becomes { scenarioId, poseId, cameraId, backgroundId,
--    camera, staticPose }. scenarioId = pose_versions.pose_id; poseId = display_settings.poseId
--    (legacy rows: the row's pose_id, as before). assetUrl and frameSeconds are no longer returned (asset_url / frame_seconds stay
--    NOT NULL as an internal record of the extraction source). Legacy rows return null for the
--    three render fields; the body is still returned.
--  * get_latest_fortune keeps everything from 0004: p_now, stopped while stopped or waiting to
--    resume, waiting until a result of the current delivery generation is published
--    (f.generation = d.generation), body/targetAt composition and service_role-only execution.
-- 0001-0004 are not modified.

-- ============================================================================
-- 1. Validation helpers (IMMUTABLE: used from a CHECK constraint)
-- ============================================================================

-- A JSON array of exactly p_len numbers, each with |x| <= p_abs_max.
CREATE OR REPLACE FUNCTION public.otuge_jsonb_is_number_array(
  p_value jsonb,
  p_len integer,
  p_abs_max numeric
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    jsonb_typeof(p_value) = 'array'
    AND jsonb_array_length(p_value) = p_len
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(p_value) AS e(v)
      -- CASE keeps the cast away from non-numbers (no reliance on OR evaluation order).
      WHERE CASE WHEN jsonb_typeof(e.v) = 'number' THEN abs(e.v::text::numeric) > p_abs_max ELSE true END
    ),
    false
  );
$$;

-- A rotation quaternion [qx, qy, qz, qw] of (almost) unit length. Values are stored rounded to
-- 6 decimals, so the tolerance only absorbs rounding; a zero or scaled quaternion is rejected.
CREATE OR REPLACE FUNCTION public.otuge_jsonb_is_unit_quaternion(p_value jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN public.otuge_jsonb_is_number_array(p_value, 4, 1) THEN COALESCE(abs(sqrt((
      SELECT sum((e.v::text::numeric) ^ 2) FROM jsonb_array_elements(p_value) AS e(v)
    )) - 1) <= 0.001, false)
    ELSE false
  END;
$$;

-- VRM 1.0 humanoid bone names (normalized humanoid). Fixed by the VRM spec, not by OTUGE poses.
CREATE OR REPLACE FUNCTION public.otuge_vrm1_humanoid_bone_names()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT ARRAY[
    'hips', 'spine', 'chest', 'upperChest', 'neck', 'head', 'leftEye', 'rightEye', 'jaw',
    'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes',
    'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes',
    'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
    'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
    'leftThumbMetacarpal', 'leftThumbProximal', 'leftThumbDistal',
    'leftIndexProximal', 'leftIndexIntermediate', 'leftIndexDistal',
    'leftMiddleProximal', 'leftMiddleIntermediate', 'leftMiddleDistal',
    'leftRingProximal', 'leftRingIntermediate', 'leftRingDistal',
    'leftLittleProximal', 'leftLittleIntermediate', 'leftLittleDistal',
    'rightThumbMetacarpal', 'rightThumbProximal', 'rightThumbDistal',
    'rightIndexProximal', 'rightIndexIntermediate', 'rightIndexDistal',
    'rightMiddleProximal', 'rightMiddleIntermediate', 'rightMiddleDistal',
    'rightRingProximal', 'rightRingIntermediate', 'rightRingDistal',
    'rightLittleProximal', 'rightLittleIntermediate', 'rightLittleDistal'
  ]::text[];
$$;

-- display_settings validator. '{}' = legacy (no render data). Anything else must be a complete
-- otuge-pose-render-v1 object. Returns false (never raises) for every malformed input.
CREATE OR REPLACE FUNCTION public.otuge_pose_render_settings_is_valid(p jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_camera jsonb;
  v_pose jsonb;
  v_hips jsonb;
  v_bones jsonb;
  v_width numeric;
  v_height numeric;
  v_near numeric;
  v_far numeric;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RETURN false;
  END IF;
  IF p = '{}'::jsonb THEN
    RETURN true;
  END IF;

  -- Whole object: at most 16 KiB (a full 55-bone pose is about 3 KiB).
  IF octet_length(p::text) > 16384 THEN
    RETURN false;
  END IF;

  -- Top level: exactly these five keys.
  IF NOT (p ?& ARRAY['renderFormat', 'poseId', 'backgroundId', 'camera', 'staticPose'])
     OR (p - ARRAY['renderFormat', 'poseId', 'backgroundId', 'camera', 'staticPose']) <> '{}'::jsonb THEN
    RETURN false;
  END IF;
  IF jsonb_typeof(p->'renderFormat') <> 'string' OR p->>'renderFormat' <> 'otuge-pose-render-v1' THEN
    RETURN false;
  END IF;
  -- Material (skeleton) ID shared by every scenario that reuses the same static pose.
  IF jsonb_typeof(p->'poseId') <> 'string' OR p->>'poseId' !~ '^[a-z0-9_]{1,64}$' THEN
    RETURN false;
  END IF;
  IF jsonb_typeof(p->'backgroundId') <> 'string' OR p->>'backgroundId' !~ '^[a-z0-9_]{1,64}$' THEN
    RETURN false;
  END IF;

  -- camera
  v_camera := p->'camera';
  IF jsonb_typeof(v_camera) <> 'object'
     OR NOT (v_camera ?& ARRAY['width', 'height', 'fov', 'near', 'far', 'position', 'lookAt', 'scaleWithAvatar'])
     OR (v_camera - ARRAY['width', 'height', 'fov', 'near', 'far', 'position', 'lookAt',
                          'scaleWithAvatar', 'referenceModelScale']) <> '{}'::jsonb THEN
    RETURN false;
  END IF;
  IF jsonb_typeof(v_camera->'width') <> 'number' OR jsonb_typeof(v_camera->'height') <> 'number'
     OR jsonb_typeof(v_camera->'fov') <> 'number' OR jsonb_typeof(v_camera->'near') <> 'number'
     OR jsonb_typeof(v_camera->'far') <> 'number'
     OR jsonb_typeof(v_camera->'scaleWithAvatar') <> 'boolean' THEN
    RETURN false;
  END IF;
  v_width := (v_camera->>'width')::numeric;
  v_height := (v_camera->>'height')::numeric;
  v_near := (v_camera->>'near')::numeric;
  v_far := (v_camera->>'far')::numeric;
  -- Integer pixel size, 64..2048 per side (the cheki photo is 672 x 928).
  IF v_width <> trunc(v_width) OR v_height <> trunc(v_height)
     OR v_width NOT BETWEEN 64 AND 2048 OR v_height NOT BETWEEN 64 AND 2048 THEN
    RETURN false;
  END IF;
  IF (v_camera->>'fov')::numeric NOT BETWEEN 1 AND 120 THEN
    RETURN false;
  END IF;
  IF v_near <= 0 OR v_far <= v_near OR v_far > 10000 THEN
    RETURN false;
  END IF;
  IF NOT public.otuge_jsonb_is_number_array(v_camera->'position', 3, 100)
     OR NOT public.otuge_jsonb_is_number_array(v_camera->'lookAt', 3, 100)
     OR v_camera->'position' = v_camera->'lookAt' THEN
    RETURN false;
  END IF;
  IF v_camera ? 'referenceModelScale' THEN
    IF jsonb_typeof(v_camera->'referenceModelScale') <> 'number'
       OR (v_camera->>'referenceModelScale')::numeric <= 0
       OR (v_camera->>'referenceModelScale')::numeric > 100 THEN
      RETURN false;
    END IF;
  ELSIF (v_camera->>'scaleWithAvatar')::boolean THEN
    -- Scaling with the avatar needs the model scale the camera was framed for.
    RETURN false;
  END IF;

  -- staticPose
  v_pose := p->'staticPose';
  IF jsonb_typeof(v_pose) <> 'object'
     OR NOT (v_pose ?& ARRAY['format', 'coordinateSystem', 'hipsPosition', 'bones'])
     OR (v_pose - ARRAY['format', 'coordinateSystem', 'hipsPosition', 'bones']) <> '{}'::jsonb THEN
    RETURN false;
  END IF;
  IF jsonb_typeof(v_pose->'format') <> 'string' OR v_pose->>'format' <> 'otuge-static-pose-v1'
     OR jsonb_typeof(v_pose->'coordinateSystem') <> 'string'
     OR v_pose->>'coordinateSystem' <> 'vrm1-normalized-humanoid' THEN
    RETURN false;
  END IF;

  -- hipsPosition: explicit null (keep the rest height) or { yRatio, inPlace?, xzRatio? }.
  v_hips := v_pose->'hipsPosition';
  IF jsonb_typeof(v_hips) = 'object' THEN
    IF NOT (v_hips ? 'yRatio')
       OR (v_hips - ARRAY['yRatio', 'inPlace', 'xzRatio']) <> '{}'::jsonb
       OR jsonb_typeof(v_hips->'yRatio') <> 'number'
       OR (v_hips->>'yRatio')::numeric <= 0 OR (v_hips->>'yRatio')::numeric > 3 THEN
      RETURN false;
    END IF;
    IF v_hips ? 'inPlace' AND jsonb_typeof(v_hips->'inPlace') <> 'boolean' THEN
      RETURN false;
    END IF;
    IF v_hips ? 'xzRatio' AND NOT public.otuge_jsonb_is_number_array(v_hips->'xzRatio', 2, 10) THEN
      RETURN false;
    END IF;
  ELSIF jsonb_typeof(v_hips) IS DISTINCT FROM 'null' THEN
    RETURN false;
  END IF;

  -- bones: 1..55 VRM 1.0 humanoid bones, each a unit quaternion.
  v_bones := v_pose->'bones';
  IF jsonb_typeof(v_bones) <> 'object' OR v_bones = '{}'::jsonb THEN
    RETURN false;
  END IF;
  IF EXISTS (
    SELECT 1
    FROM jsonb_each(v_bones) AS b(name, rotation)
    WHERE NOT (b.name = ANY (public.otuge_vrm1_humanoid_bone_names()))
       OR NOT public.otuge_jsonb_is_unit_quaternion(b.rotation)
  ) THEN
    RETURN false;
  END IF;

  RETURN true;
EXCEPTION
  WHEN others THEN
    -- Any cast/arith failure on hostile input counts as invalid instead of aborting the insert
    -- with an unrelated error.
    RETURN false;
END;
$$;

-- ============================================================================
-- 2. Constraint (existing rows: pose_001 and test rows are '{}' and pass)
-- ============================================================================

ALTER TABLE public.pose_versions
  ADD CONSTRAINT pose_versions_render_settings_check
  CHECK (public.otuge_pose_render_settings_is_valid(display_settings));

-- ============================================================================
-- 3. GET /fortunes/latest: 0004 definition with the new render.pose object
-- ============================================================================

-- Same signature as 0004, so CREATE OR REPLACE keeps the service_role-only grant.
CREATE OR REPLACE FUNCTION public.get_latest_fortune(
  p_user_id uuid,
  p_now timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE((
    SELECT CASE
      WHEN NOT public.otuge_delivery_is_active(d, (p_now AT TIME ZONE 'Asia/Tokyo')::date)
        THEN jsonb_build_object('status', 'stopped')
      WHEN f.id IS NULL OR a.id IS NULL OR p.id IS NULL THEN jsonb_build_object('status', 'waiting')
      ELSE jsonb_build_object(
        'status', 'published',
        'fortune', jsonb_build_object(
          'id', f.id,
          'publishDate', f.publish_date,
          'targetDate', f.target_date,
          'targetAt', CASE WHEN f.target_at IS NOT NULL THEN
            to_char(f.target_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD"T"HH24:MI:SS"+09:00"')
          END,
          'body', public.otuge_compose_fortune_body(f.target_at, f.body),
          'render', jsonb_build_object(
            'avatar', jsonb_build_object('bucket', a.bucket_id, 'objectKey', a.object_key),
            -- Named keys only (never the whole display_settings). Legacy '{}' rows give null.
            'pose', jsonb_build_object(
              'scenarioId', p.pose_id,
              'poseId', COALESCE(p.display_settings->>'poseId', p.pose_id),
              'cameraId', p.camera_id,
              'backgroundId', p.display_settings->'backgroundId',
              'camera', p.display_settings->'camera',
              'staticPose', p.display_settings->'staticPose'
            ),
            'image', CASE WHEN f.prerendered_image_key IS NOT NULL THEN
              jsonb_build_object('bucket', 'fortune-images', 'objectKey', f.prerendered_image_key)
            END
          )
        )
      )
    END
    FROM public.user_delivery_states d
    LEFT JOIN public.fortune_slots f
      ON f.id = d.latest_fortune_slot_id AND f.user_id = d.user_id
      AND f.status = 'published' AND f.published_at <= p_now
      AND f.generation = d.generation
    LEFT JOIN public.avatar_versions a
      ON a.id = f.avatar_version_id AND a.user_id = d.user_id AND a.status = 'ready'
    LEFT JOIN public.pose_versions p ON p.id = f.pose_version_id
    WHERE d.user_id = p_user_id
  ), jsonb_build_object('status', 'waiting'));
$$;

-- ============================================================================
-- 4. Privileges
-- ============================================================================

-- The CHECK runs with the privileges of the writing role. Pose rows are written only by postgres
-- (migrations, seeds, SQL Editor) or service_role; clients cannot write pose_versions at all.
REVOKE ALL ON FUNCTION public.otuge_jsonb_is_number_array(jsonb, integer, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.otuge_jsonb_is_unit_quaternion(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.otuge_vrm1_humanoid_bone_names() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.otuge_pose_render_settings_is_valid(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.otuge_jsonb_is_number_array(jsonb, integer, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.otuge_jsonb_is_unit_quaternion(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.otuge_vrm1_humanoid_bone_names() TO service_role;
GRANT EXECUTE ON FUNCTION public.otuge_pose_render_settings_is_valid(jsonb) TO service_role;
-- get_latest_fortune(uuid, timestamptz): grant from 0004 is kept (service_role only).
