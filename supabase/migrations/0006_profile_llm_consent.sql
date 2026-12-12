-- OTUGE Profile x LLM consent (team decision 2026-12-12, closes D-13)
-- Gender and birth date are required at registration and are used for the user's own fortune.
--  * Registration requirements (reserve / claim / retry / resume) now also need gender and
--    birth_date. Existing profiles without them stay 'missing_requirements' until completed.
--  * The frozen generation input (profile_snapshot) carries only the fields listed in the user's
--    stored consent (llm_consents.allowed_fields). The consent version for the new field list is
--    required by the Edge Functions (config.ts), so users who agreed to the old version send
--    nothing until they agree again.
--  * Age (満年齢) is computed here from birth_date on the JST target day. The birth date itself
--    never leaves the DB. gender = '回答しない' is not sent.
--  * Published fortunes are never regenerated: nothing here touches published slots, and the
--    registration functions still stop at initial_completed_date.
-- 0001-0005 are not edited. This file only adds helpers and replaces four functions with the same
-- signatures (grants are kept by CREATE OR REPLACE).

-- ============================================================================
-- 1. Helpers
-- ============================================================================

-- All four profile items are filled in (team decision 2026-12-12).
CREATE OR REPLACE FUNCTION public.otuge_profile_is_complete(p public.profiles)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(btrim(p.occupation), '') <> ''
    AND COALESCE(btrim(p.about), '') <> ''
    AND COALESCE(btrim(p.gender), '') <> ''
    AND p.birth_date IS NOT NULL;
$$;

-- Age in completed years (満年齢) on p_on. A 29 February birthday counts from 1 March in common
-- years. NULL when the birth date is missing or after p_on.
CREATE OR REPLACE FUNCTION public.otuge_age_on(p_birth_date date, p_on date)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE WHEN p_birth_date IS NOT NULL AND p_on IS NOT NULL AND p_birth_date <= p_on
    THEN date_part('year', age(p_on::timestamp, p_birth_date::timestamp))::integer
  END;
$$;

-- ============================================================================
-- 2. Reserve: the initial slot needs the complete profile
-- ============================================================================

CREATE OR REPLACE FUNCTION public.reserve_initial_fortune_slot(
  p_user_id uuid,
  p_required_notice_version text,
  p_required_fields_version text,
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
  v_has_avatar boolean;
  v_requirements_met boolean;
  v_active boolean;
  v_new_id uuid;
BEGIN
  INSERT INTO public.profiles (user_id) VALUES (p_user_id) ON CONFLICT (user_id) DO NOTHING;
  INSERT INTO public.user_delivery_states (user_id) VALUES (p_user_id) ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_delivery
  FROM public.user_delivery_states
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF v_delivery.initial_completed_date IS NOT NULL THEN
    RETURN jsonb_build_object('reserved', false, 'outcome', 'initial_completed', 'slot_id', NULL, 'should_dispatch', false);
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE user_id = p_user_id;

  SELECT EXISTS (
    SELECT 1
    FROM public.avatar_versions av
    WHERE av.id = v_profile.active_avatar_version_id
      AND av.user_id = p_user_id
      AND av.status = 'ready'
  ) INTO v_has_avatar;

  v_requirements_met :=
    public.otuge_profile_is_complete(v_profile)
    AND v_has_avatar
    AND public.otuge_consent_is_valid(p_user_id, p_required_notice_version, p_required_fields_version);

  v_active := public.otuge_delivery_is_active(v_delivery, v_today_jst);

  SELECT * INTO v_slot
  FROM public.fortune_slots
  WHERE user_id = p_user_id AND slot_kind = 'initial'
  FOR UPDATE;

  IF FOUND THEN
    IF v_slot.status = 'scheduled' AND v_active AND v_requirements_met THEN
      RETURN jsonb_build_object('reserved', false, 'outcome', 'already_scheduled', 'slot_id', v_slot.id, 'should_dispatch', true);
    END IF;

    IF v_slot.status = 'paused' AND v_active AND v_requirements_met THEN
      UPDATE public.fortune_slots
      SET status = 'scheduled',
          generation = v_delivery.generation,
          scheduled_generate_at = p_now
      WHERE id = v_slot.id;
      RETURN jsonb_build_object('reserved', false, 'outcome', 'resumed_scheduled', 'slot_id', v_slot.id, 'should_dispatch', true);
    END IF;

    RETURN jsonb_build_object('reserved', false, 'outcome', 'existing_' || v_slot.status, 'slot_id', v_slot.id, 'should_dispatch', false);
  END IF;

  IF NOT v_requirements_met THEN
    RETURN jsonb_build_object('reserved', false, 'outcome', 'missing_requirements', 'slot_id', NULL, 'should_dispatch', false);
  END IF;

  IF NOT v_active THEN
    RETURN jsonb_build_object('reserved', false, 'outcome', 'delivery_suspended', 'slot_id', NULL, 'should_dispatch', false);
  END IF;

  INSERT INTO public.fortune_slots (user_id, slot_kind, status, generation, scheduled_generate_at)
  VALUES (p_user_id, 'initial', 'scheduled', v_delivery.generation, p_now)
  RETURNING id INTO v_new_id;

  RETURN jsonb_build_object('reserved', true, 'outcome', 'reserved', 'slot_id', v_new_id, 'should_dispatch', true);
END;
$$;


-- ============================================================================
-- 3. Claim: freeze only consented fields; age instead of the birth date
-- ============================================================================

CREATE OR REPLACE FUNCTION public.claim_initial_fortune_slot(
  p_user_id uuid,
  p_required_notice_version text,
  p_required_fields_version text,
  p_lease_seconds integer DEFAULT 60,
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

  IF v_delivery.initial_completed_date IS NOT NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'initial_completed');
  END IF;

  IF NOT public.otuge_delivery_is_active(v_delivery, v_today_jst) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'delivery_suspended');
  END IF;

  SELECT * INTO v_slot
  FROM public.fortune_slots
  WHERE user_id = p_user_id AND slot_kind = 'initial'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'no_slot');
  END IF;

  IF v_slot.status <> 'scheduled' OR v_slot.scheduled_generate_at > p_now THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'not_scheduled', 'status', v_slot.status);
  END IF;

  IF NOT public.otuge_consent_is_valid(p_user_id, p_required_notice_version, p_required_fields_version) THEN
    DELETE FROM public.fortune_generation_inputs WHERE fortune_slot_id = v_slot.id;
    RETURN jsonb_build_object('claimed', false, 'reason', 'consent_invalid');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE user_id = p_user_id;
  IF NOT public.otuge_profile_is_complete(v_profile) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'missing_requirements');
  END IF;

  -- Reuse the avatar frozen on a previous failed attempt, else the current active ready avatar.
  SELECT av.id INTO v_avatar_id
  FROM public.avatar_versions av
  WHERE av.user_id = p_user_id
    AND av.status = 'ready'
    AND av.id = COALESCE(v_slot.avatar_version_id, v_profile.active_avatar_version_id);

  IF v_avatar_id IS NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'missing_requirements');
  END IF;

  -- Reuse the pose frozen on a previous failed attempt, else pick one active pose deterministically.
  IF v_slot.pose_version_id IS NOT NULL THEN
    SELECT * INTO v_pose FROM public.pose_versions WHERE id = v_slot.pose_version_id;
  ELSE
    SELECT * INTO v_pose
    FROM public.pose_versions
    WHERE is_active = true
    ORDER BY md5(v_slot.id::text || ':' || id::text)
    LIMIT 1;
  END IF;

  IF v_pose.id IS NULL THEN
    UPDATE public.fortune_slots SET status = 'failed' WHERE id = v_slot.id;
    RETURN jsonb_build_object('claimed', false, 'reason', 'no_active_pose');
  END IF;

  -- Same JST day as the previous attempt: keep its moment. Otherwise (first run, or a retry on a
  -- later day) draw a new moment for the JST day after today from the same pose's window.
  IF v_slot.target_at IS NOT NULL AND public.otuge_target_is_current(v_slot.target_at, p_now) THEN
    v_target_at := v_slot.target_at;
  ELSE
    v_target_at := public.otuge_pick_target_at(
      v_today_jst + 1, v_pose.window_start, v_pose.window_end, random()
    );
  END IF;

  v_run_token := gen_random_uuid();
  v_expires_at := p_now + make_interval(secs => GREATEST(COALESCE(p_lease_seconds, 60), 10));

  -- Only the fields the stored consent allows. The birth date itself is never copied: only the
  -- age (満年齢) on the target day is. Email, auth data and GVRM are never part of the snapshot.
  -- gender = '回答しない' is not sent. A consent saved for the 0002 field list keeps producing the
  -- old two-field snapshot, so no new field can leave without the matching consent.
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
    v_slot.id,
    p_user_id,
    v_run_token,
    p_required_notice_version,
    p_required_fields_version,
    v_snapshot,
    v_avatar_id,
    v_pose.id,
    v_pose.description,
    v_pose.draft_body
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
    'slot_kind', 'initial',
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


-- ============================================================================
-- 4. Retry: same requirements as reserve
-- ============================================================================

CREATE OR REPLACE FUNCTION public.retry_failed_initial_fortune_slot(
  p_user_id uuid,
  p_required_notice_version text,
  p_required_fields_version text,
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
  v_has_avatar boolean;
BEGIN
  SELECT * INTO v_delivery
  FROM public.user_delivery_states
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'outcome', 'conflict', 'reason', 'no_delivery_state', 'should_dispatch', false);
  END IF;

  IF v_delivery.initial_completed_date IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'outcome', 'conflict', 'reason', 'initial_completed', 'should_dispatch', false);
  END IF;

  IF NOT public.otuge_delivery_is_active(v_delivery, v_today_jst) THEN
    RETURN jsonb_build_object('ok', false, 'outcome', 'conflict', 'reason', 'delivery_suspended', 'should_dispatch', false);
  END IF;

  SELECT * INTO v_slot
  FROM public.fortune_slots
  WHERE user_id = p_user_id AND slot_kind = 'initial'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'outcome', 'conflict', 'reason', 'no_slot', 'should_dispatch', false);
  END IF;

  IF v_slot.status IN ('paused', 'published') THEN
    RETURN jsonb_build_object('ok', false, 'outcome', 'conflict', 'reason', 'status_' || v_slot.status, 'should_dispatch', false);
  END IF;

  IF v_slot.status = 'generating' AND v_slot.run_token_expires_at <= p_now THEN
    -- A worker may have died after sending. Require this explicit retry to send again.
    PERFORM public.fail_initial_fortune_slot(v_slot.id, p_user_id, v_slot.run_token, v_slot.generation);
    v_slot.status := 'failed';
  END IF;

  IF v_slot.status IN ('scheduled', 'generating', 'ready') THEN
    RETURN jsonb_build_object(
      'ok', true,
      'outcome', 'already_processing',
      'slot_id', v_slot.id,
      'should_dispatch', v_slot.status = 'scheduled'
    );
  END IF;

  -- v_slot.status = 'failed'
  SELECT * INTO v_profile FROM public.profiles WHERE user_id = p_user_id;

  SELECT EXISTS (
    SELECT 1
    FROM public.avatar_versions av
    WHERE av.user_id = p_user_id
      AND av.status = 'ready'
      AND av.id = COALESCE(v_slot.avatar_version_id, v_profile.active_avatar_version_id)
  ) INTO v_has_avatar;

  IF NOT public.otuge_profile_is_complete(v_profile)
     OR NOT v_has_avatar
     OR NOT public.otuge_consent_is_valid(p_user_id, p_required_notice_version, p_required_fields_version) THEN
    DELETE FROM public.fortune_generation_inputs WHERE fortune_slot_id = v_slot.id;
    RETURN jsonb_build_object('ok', false, 'outcome', 'conflict', 'reason', 'missing_requirements', 'should_dispatch', false);
  END IF;

  UPDATE public.fortune_slots
  SET status = 'scheduled',
      generation = v_delivery.generation,
      body = NULL,
      body_source = NULL,
      llm_error_code = NULL,
      run_token = NULL,
      run_token_expires_at = NULL,
      scheduled_generate_at = p_now
  WHERE id = v_slot.id;

  RETURN jsonb_build_object('ok', true, 'outcome', 'retried', 'slot_id', v_slot.id, 'should_dispatch', true);
END;
$$;


-- ============================================================================
-- 5. Resume after a stop: same requirements as reserve
-- ============================================================================

CREATE OR REPLACE FUNCTION public.resume_due_initial_fortune_slots(
  p_required_notice_version text,
  p_required_fields_version text,
  p_limit integer DEFAULT 50,
  p_now timestamptz DEFAULT now()
)
RETURNS SETOF uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today_jst date := (p_now AT TIME ZONE 'Asia/Tokyo')::date;
  v_user uuid;
  v_result jsonb;
BEGIN
  FOR v_user IN
    SELECT d.user_id
    FROM public.user_delivery_states d
    JOIN public.profiles p ON p.user_id = d.user_id
    JOIN public.avatar_versions av
      ON av.id = p.active_avatar_version_id AND av.user_id = d.user_id AND av.status = 'ready'
    LEFT JOIN public.fortune_slots fs
      ON fs.user_id = d.user_id AND fs.slot_kind = 'initial'
    WHERE d.initial_completed_date IS NULL
      AND public.otuge_delivery_is_active(d, v_today_jst)
      AND (
        fs.status = 'paused'
        -- Registration completed while stopped/waiting: no slot was reserved then.
        OR (fs.id IS NULL AND d.resume_on IS NOT NULL)
      )
      -- Same requirements as reserve_initial_fortune_slot, so users who cannot resume yet are not
      -- picked again and again ahead of the others.
      AND public.otuge_profile_is_complete(p)
      AND public.otuge_consent_is_valid(d.user_id, p_required_notice_version, p_required_fields_version)
    ORDER BY d.updated_at ASC
    LIMIT GREATEST(COALESCE(p_limit, 50), 1)
  LOOP
    v_result := public.reserve_initial_fortune_slot(
      v_user, p_required_notice_version, p_required_fields_version, p_now
    );
    IF v_result->>'outcome' IN ('resumed_scheduled', 'reserved') THEN
      RETURN NEXT v_user;
    END IF;
  END LOOP;
END;
$$;


-- ============================================================================
-- 6. Privileges (only the internal service role)
-- ============================================================================

REVOKE ALL ON FUNCTION public.otuge_profile_is_complete(public.profiles) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.otuge_age_on(date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.otuge_profile_is_complete(public.profiles) TO service_role;
GRANT EXECUTE ON FUNCTION public.otuge_age_on(date, date) TO service_role;
