-- 0011: daily fortunes avoid the pose material (skeleton) of the fortune published the previous
-- JST day, so the same skeleton does not appear on two consecutive days.
--
--  * Only the daily draw changes. The initial fortune and slots whose pose is already fixed (retries)
--    keep 0008's behavior. Published fortunes, other users and existing data are not changed.
--  * "Yesterday's fortune" is read from user_delivery_states.latest_fortune_slot_id (the latest
--    published slot of the user). It counts only when that slot is published with
--    publish_date = today - 1. No new history table.
--  * The excluded material is removed from 0008's material ranking, using the same hash domains.
--    The remaining materials keep a uniform, deterministic ranking from the slot UUID, and a slot
--    whose normal draw would not hit the excluded material gets exactly the same pose as in 0008.
--  * If the exclusion would leave no candidate (only one material is active), the exclusion is
--    dropped and the normal draw is used.
--  * The one-argument otuge_pick_pose_version(uuid) from 0008 is kept unchanged.

CREATE FUNCTION public.otuge_pick_pose_version(p_slot_id uuid, p_exclude_material text)
RETURNS public.pose_versions
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  WITH eligible AS (
    SELECT p.id, COALESCE(p.display_settings->>'poseId', p.pose_id) AS material_id
    FROM public.pose_versions p
    WHERE p.is_active
  ),
  candidates AS (
    SELECT DISTINCT e.material_id
    FROM eligible e
    WHERE p_exclude_material IS NULL
       OR e.material_id <> p_exclude_material
       OR NOT EXISTS (SELECT 1 FROM eligible x WHERE x.material_id <> p_exclude_material)
  ),
  material AS (
    SELECT c.material_id
    FROM candidates c
    ORDER BY md5(p_slot_id::text || ':material:' || c.material_id), c.material_id
    LIMIT 1
  )
  SELECT p.*
  FROM material m
  JOIN eligible e USING (material_id)
  JOIN public.pose_versions p ON p.id = e.id
  WHERE p_slot_id IS NOT NULL
  ORDER BY md5(p_slot_id::text || ':scenario:' || e.id::text), e.id
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.otuge_pick_pose_version(uuid, text) FROM PUBLIC, anon, authenticated;

-- Material of the fortune the user saw published on the previous JST day, or NULL.
CREATE FUNCTION public.otuge_previous_day_material(
  p_delivery public.user_delivery_states,
  p_today_jst date
)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(p.display_settings->>'poseId', p.pose_id)
  FROM public.fortune_slots f
  JOIN public.pose_versions p ON p.id = f.pose_version_id
  WHERE f.id = p_delivery.latest_fortune_slot_id
    AND f.user_id = p_delivery.user_id
    AND f.status = 'published'
    AND f.publish_date = p_today_jst - 1;
$$;

REVOKE ALL ON FUNCTION public.otuge_previous_day_material(public.user_delivery_states, date) FROM PUBLIC, anon, authenticated;

-- Same as 0008 except for the pose draw (CREATE OR REPLACE keeps the existing grants).
CREATE OR REPLACE FUNCTION public.claim_daily_fortune_slot(
  p_user_id uuid,
  p_required_notice_version text,
  p_required_fields_version text,
  p_lease_seconds integer DEFAULT 120,
  p_now timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today_jst date := (p_now AT TIME ZONE 'Asia/Tokyo')::date;
  v_delivery public.user_delivery_states;
  v_profile public.profiles;
  v_slot public.fortune_slots;
  v_pose public.pose_versions;
  v_avatar_id uuid;
  v_run_token uuid;
  v_expires_at timestamptz;
  v_snapshot jsonb;
  v_target_at timestamptz;
  v_allowed text[];
BEGIN
  SELECT * INTO v_delivery
  FROM public.user_delivery_states
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'no_delivery_state');
  END IF;

  IF NOT public.otuge_delivery_is_active(v_delivery, v_today_jst) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'delivery_suspended');
  END IF;

  SELECT * INTO v_slot
  FROM public.fortune_slots
  WHERE user_id = p_user_id AND slot_kind = 'daily' AND publish_date = v_today_jst
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'no_slot');
  END IF;

  IF v_slot.status <> 'scheduled' THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'not_scheduled', 'status', v_slot.status);
  END IF;

  IF v_slot.generation <> v_delivery.generation THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'stale_generation');
  END IF;

  IF v_delivery.initial_completed_date IS NULL OR v_delivery.initial_completed_date >= v_slot.publish_date THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'initial_success_day');
  END IF;

  IF NOT public.otuge_daily_can_start(v_slot, p_now) THEN
    RETURN jsonb_build_object(
      'claimed', false,
      'reason', CASE WHEN v_slot.scheduled_generate_at > p_now THEN 'too_early' ELSE 'start_deadline_passed' END
    );
  END IF;

  IF NOT public.otuge_consent_is_valid(p_user_id, p_required_notice_version, p_required_fields_version) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'consent_invalid');
  END IF;

  -- Inputs are read now (generation start), so edits saved before this moment are used.
  SELECT * INTO v_profile FROM public.profiles WHERE user_id = p_user_id;
  -- Same registration requirements as the initial run (0006: all four profile items).
  IF NOT public.otuge_profile_is_complete(v_profile) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'missing_requirements');
  END IF;

  SELECT av.id INTO v_avatar_id
  FROM public.avatar_versions av
  WHERE av.user_id = p_user_id
    AND av.status = 'ready'
    AND av.id = v_profile.active_avatar_version_id;

  IF v_avatar_id IS NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'missing_requirements');
  END IF;

  IF v_slot.pose_version_id IS NOT NULL THEN
    -- Retry of a slot whose pose is already fixed: keep it (no new draw).
    SELECT * INTO v_pose FROM public.pose_versions WHERE id = v_slot.pose_version_id;
  ELSE
    -- 0011: avoid the material (skeleton) of the fortune published yesterday (JST).
    v_pose := public.otuge_pick_pose_version(
      v_slot.id, public.otuge_previous_day_material(v_delivery, v_today_jst)
    );
  END IF;

  IF v_pose.id IS NULL THEN
    UPDATE public.fortune_slots SET status = 'failed' WHERE id = v_slot.id;
    RETURN jsonb_build_object('claimed', false, 'reason', 'no_active_pose');
  END IF;

  v_target_at := COALESCE(v_slot.target_at, public.otuge_pick_target_at(
    v_slot.target_date, v_pose.window_start, v_pose.window_end, random()
  ));

  v_run_token := gen_random_uuid();
  v_expires_at := p_now + make_interval(secs => GREATEST(COALESCE(p_lease_seconds, 120), 10));

  -- Same snapshot rule as claim_initial_fortune_slot (0006): only the items the stored consent
  -- allows; the age (満年齢) on the target day instead of the birth date; gender '回答しない' is not
  -- sent. Email, auth data and GVRM are never part of the snapshot.
  SELECT c.allowed_fields INTO v_allowed FROM public.llm_consents c WHERE c.user_id = p_user_id;
  v_snapshot := jsonb_strip_nulls(jsonb_build_object(
    'occupation', CASE WHEN 'occupation' = ANY(v_allowed) THEN btrim(v_profile.occupation) END,
    'about', CASE WHEN 'about' = ANY(v_allowed) THEN btrim(v_profile.about) END,
    'gender', CASE WHEN 'gender' = ANY(v_allowed) AND btrim(v_profile.gender) <> '回答しない'
      THEN btrim(v_profile.gender) END,
    'age', CASE WHEN 'age' = ANY(v_allowed)
      THEN public.otuge_age_on(v_profile.birth_date, (v_target_at AT TIME ZONE 'Asia/Tokyo')::date) END
  ));

  UPDATE public.fortune_slots
  SET status = 'generating',
      avatar_version_id = v_avatar_id,
      pose_version_id = v_pose.id,
      generation = v_delivery.generation,
      target_at = v_target_at,
      run_token = v_run_token,
      run_token_expires_at = v_expires_at,
      body = NULL,
      body_source = NULL,
      llm_error_code = NULL
  WHERE id = v_slot.id;

  INSERT INTO public.fortune_generation_inputs (
    fortune_slot_id, user_id, run_token, consent_notice_version, consent_fields_version,
    profile_snapshot, avatar_version_id, pose_version_id, pose_description_snapshot, draft_body_snapshot
  )
  VALUES (
    v_slot.id, p_user_id, v_run_token, p_required_notice_version, p_required_fields_version,
    v_snapshot, v_avatar_id, v_pose.id, v_pose.description, v_pose.draft_body
  )
  ON CONFLICT (fortune_slot_id) DO UPDATE
  SET run_token = EXCLUDED.run_token,
      consent_notice_version = EXCLUDED.consent_notice_version,
      consent_fields_version = EXCLUDED.consent_fields_version,
      profile_snapshot = EXCLUDED.profile_snapshot,
      avatar_version_id = EXCLUDED.avatar_version_id,
      pose_version_id = EXCLUDED.pose_version_id,
      pose_description_snapshot = EXCLUDED.pose_description_snapshot,
      draft_body_snapshot = EXCLUDED.draft_body_snapshot;

  RETURN jsonb_build_object(
    'claimed', true,
    'slot_id', v_slot.id,
    'user_id', p_user_id,
    'slot_kind', 'daily',
    'generation', v_delivery.generation,
    'run_token', v_run_token,
    'consent_notice_version', p_required_notice_version,
    'consent_fields_version', p_required_fields_version,
    'profile_snapshot', v_snapshot,
    'pose_description', v_pose.description,
    'draft_body', v_pose.draft_body,
    'target_date', to_char(v_target_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD'),
    'target_time', to_char(v_target_at AT TIME ZONE 'Asia/Tokyo', 'HH24:MI')
  );
END;
$$;
