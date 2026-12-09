-- OTUGE Initial Fortune Transitions (T013)
-- Unique initial slot reservation, run-token claim with frozen inputs,
-- body confirmation + immediate initial publish, failure, and failed-only retry.
-- All RPCs serialize on public.user_delivery_states (FOR UPDATE) and are service_role only.

-- ============================================================================
-- 1. Initial integration placeholder pose (local verification / 12/10 integration)
-- ============================================================================

INSERT INTO public.pose_versions (
  pose_id,
  revision,
  asset_url,
  frame_seconds,
  description,
  draft_body,
  camera_id,
  display_settings,
  license_note,
  credit_text,
  is_active
)
VALUES (
  'pose_001',
  1,
  '/examples/pose.fbx',
  0.350,
  '片手を軽く上げて足元を覗き込み、思いがけない発見に目を丸くしているポーズ',
  '駅の階段でふと足元を見つめた瞬間、思いがけない小さな発見に思わず笑みがこぼれ、帰り道が少し楽しくなりそう。',
  'default',
  '{}'::jsonb,
  'Initial integration placeholder pose. Replace or confirm with the Issue #6 licensed asset before public release.',
  'OTUGE Placeholder Pose',
  true
)
ON CONFLICT (pose_id, revision) DO NOTHING;

-- ============================================================================
-- 2. Internal helpers
-- ============================================================================

CREATE OR REPLACE FUNCTION public.otuge_consent_is_valid(
  p_user_id uuid,
  p_required_notice_version text,
  p_required_fields_version text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.llm_consents c
    WHERE c.user_id = p_user_id
      AND c.notice_version = p_required_notice_version
      AND c.allowed_fields_version = p_required_fields_version
  );
$$;

CREATE OR REPLACE FUNCTION public.otuge_delivery_is_active(
  p_delivery public.user_delivery_states,
  p_today_jst date
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT p_delivery.delivery_enabled = true
    AND (p_delivery.resume_on IS NULL OR p_delivery.resume_on <= p_today_jst);
$$;

-- ============================================================================
-- 3. (a) Reserve the unique initial slot (idempotent)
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
    COALESCE(btrim(v_profile.occupation), '') <> ''
    AND COALESCE(btrim(v_profile.about), '') <> ''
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
-- 4. (b) Claim run right and freeze inputs (scheduled -> generating)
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
  IF COALESCE(btrim(v_profile.occupation), '') = '' OR COALESCE(btrim(v_profile.about), '') = '' THEN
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

  v_run_token := gen_random_uuid();
  v_expires_at := p_now + make_interval(secs => GREATEST(COALESCE(p_lease_seconds, 60), 10));

  -- Only permitted (consented) fields; never gender, birth_date, email, or GVRM.
  v_snapshot := jsonb_build_object(
    'occupation', btrim(v_profile.occupation),
    'about', btrim(v_profile.about)
  );

  UPDATE public.fortune_slots
  SET status = 'generating',
      avatar_version_id = v_avatar_id,
      pose_version_id = v_pose.id,
      generation = v_delivery.generation,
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
    'draft_body', v_pose.draft_body
  );
END;
$$;

-- ============================================================================
-- 5. (c) Confirm body and publish initial slot immediately (generating -> ready -> published)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.complete_initial_fortune_slot(
  p_slot_id uuid,
  p_user_id uuid,
  p_run_token uuid,
  p_generation bigint,
  p_body text,
  p_body_source text,
  p_llm_error_code text,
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
  v_target_jst date := (p_now AT TIME ZONE 'Asia/Tokyo')::date + 1;
  v_delivery public.user_delivery_states;
  v_slot public.fortune_slots;
BEGIN
  IF p_body_source NOT IN ('llm', 'fallback_draft') OR COALESCE(btrim(p_body), '') = '' THEN
    RETURN jsonb_build_object('completed', false, 'reason', 'invalid_body');
  END IF;

  SELECT * INTO v_delivery
  FROM public.user_delivery_states
  WHERE user_id = p_user_id
  FOR UPDATE;

  SELECT * INTO v_slot
  FROM public.fortune_slots
  WHERE id = p_slot_id AND user_id = p_user_id AND slot_kind = 'initial'
  FOR UPDATE;

  IF NOT FOUND
     OR v_delivery.user_id IS NULL
     OR v_slot.status <> 'generating'
     OR v_slot.run_token IS DISTINCT FROM p_run_token
     OR v_slot.run_token_expires_at <= p_now
     OR v_slot.generation <> p_generation
     OR v_delivery.generation <> p_generation THEN
    RETURN jsonb_build_object('completed', false, 'reason', 'stale_run');
  END IF;

  IF NOT public.otuge_delivery_is_active(v_delivery, v_today_jst) THEN
    RETURN jsonb_build_object('completed', false, 'reason', 'delivery_suspended');
  END IF;

  IF NOT public.otuge_consent_is_valid(p_user_id, p_required_notice_version, p_required_fields_version)
     OR NOT EXISTS (
       SELECT 1 FROM public.fortune_generation_inputs gi
       WHERE gi.fortune_slot_id = v_slot.id
         AND gi.run_token = p_run_token
         AND gi.consent_notice_version = p_required_notice_version
         AND gi.consent_fields_version = p_required_fields_version
         AND gi.profile_snapshot IS NOT NULL
     ) THEN
    UPDATE public.fortune_generation_inputs SET profile_snapshot = NULL WHERE fortune_slot_id = v_slot.id;
    UPDATE public.fortune_slots
    SET status = 'failed',
        body = NULL,
        body_source = NULL,
        llm_error_code = NULL,
        run_token = NULL,
        run_token_expires_at = NULL
    WHERE id = v_slot.id;
    RETURN jsonb_build_object('completed', false, 'reason', 'consent_invalid');
  END IF;

  UPDATE public.fortune_slots
  SET status = 'ready',
      body = CASE WHEN p_body_source = 'llm' THEN btrim(p_body) ELSE p_body END,
      body_source = p_body_source,
      llm_error_code = CASE WHEN p_body_source = 'llm' THEN NULL ELSE p_llm_error_code END
  WHERE id = v_slot.id;

  UPDATE public.fortune_slots
  SET status = 'published',
      publish_date = v_today_jst,
      target_date = v_target_jst,
      published_at = p_now,
      run_token = NULL,
      run_token_expires_at = NULL
  WHERE id = v_slot.id;

  UPDATE public.user_delivery_states
  SET initial_completed_date = COALESCE(initial_completed_date, v_today_jst),
      latest_fortune_slot_id = v_slot.id
  WHERE user_id = p_user_id;

  UPDATE public.fortune_generation_inputs SET profile_snapshot = NULL WHERE fortune_slot_id = v_slot.id;

  RETURN jsonb_build_object(
    'completed', true,
    'slot_id', v_slot.id,
    'publish_date', v_today_jst,
    'target_date', v_target_jst
  );
END;
$$;

-- ============================================================================
-- 6. Mark the current run as failed (generating -> failed)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fail_initial_fortune_slot(
  p_slot_id uuid,
  p_user_id uuid,
  p_run_token uuid,
  p_generation bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_delivery public.user_delivery_states;
  v_slot public.fortune_slots;
BEGIN
  SELECT * INTO v_delivery
  FROM public.user_delivery_states
  WHERE user_id = p_user_id
  FOR UPDATE;

  SELECT * INTO v_slot
  FROM public.fortune_slots
  WHERE id = p_slot_id AND user_id = p_user_id AND slot_kind = 'initial'
  FOR UPDATE;

  IF NOT FOUND
     OR v_slot.status <> 'generating'
     OR v_slot.run_token IS DISTINCT FROM p_run_token
     OR v_slot.generation <> p_generation
     OR v_delivery.generation <> p_generation THEN
    RETURN jsonb_build_object('failed', false, 'reason', 'stale_run');
  END IF;

  UPDATE public.fortune_slots
  SET status = 'failed',
      body = NULL,
      body_source = NULL,
      llm_error_code = NULL,
      run_token = NULL,
      run_token_expires_at = NULL
  WHERE id = v_slot.id;

  UPDATE public.fortune_generation_inputs SET profile_snapshot = NULL WHERE fortune_slot_id = v_slot.id;

  RETURN jsonb_build_object('failed', true, 'slot_id', v_slot.id);
END;
$$;

-- ============================================================================
-- 7. (d) Retry a failed initial slot only (failed -> scheduled)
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

  IF COALESCE(btrim(v_profile.occupation), '') = ''
     OR COALESCE(btrim(v_profile.about), '') = ''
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
-- 8. Pending scheduled initial slots (for internal dispatcher / future Cron)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.list_scheduled_initial_fortune_users(
  p_limit integer DEFAULT 20
)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT fs.user_id
  FROM public.fortune_slots fs
  WHERE fs.slot_kind = 'initial'
    AND fs.status = 'scheduled'
    AND fs.scheduled_generate_at <= now()
  ORDER BY fs.created_at ASC
  LIMIT GREATEST(COALESCE(p_limit, 20), 1);
$$;

-- Recheck the exact run and its consent immediately before contacting the provider.
CREATE FUNCTION public.initial_fortune_can_generate(
  p_slot_id uuid,
  p_user_id uuid,
  p_run_token uuid,
  p_generation bigint,
  p_required_notice_version text,
  p_required_fields_version text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_delivery_states d
    JOIN public.fortune_slots f ON f.user_id = d.user_id
    JOIN public.fortune_generation_inputs i ON i.fortune_slot_id = f.id
    WHERE d.user_id = p_user_id
      AND d.initial_completed_date IS NULL
      AND d.generation = p_generation
      AND public.otuge_delivery_is_active(d, (now() AT TIME ZONE 'Asia/Tokyo')::date)
      AND f.id = p_slot_id
      AND f.slot_kind = 'initial'
      AND f.status = 'generating'
      AND f.generation = p_generation
      AND f.run_token = p_run_token
      AND f.run_token_expires_at > now()
      AND i.run_token = p_run_token
      AND i.consent_notice_version = p_required_notice_version
      AND i.consent_fields_version = p_required_fields_version
      AND i.profile_snapshot IS NOT NULL
      AND public.otuge_consent_is_valid(p_user_id, p_required_notice_version, p_required_fields_version)
  );
$$;

-- Save profile and reserve the initial slot in a single transaction.
CREATE FUNCTION public.save_profile_and_reserve_initial(
  p_user_id uuid,
  p_occupation text,
  p_about text,
  p_gender text,
  p_birth_date date,
  p_required_notice_version text,
  p_required_fields_version text,
  p_now timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Do not touch active_avatar_version_id so any existing active avatar stays intact.
  INSERT INTO public.profiles (user_id, occupation, about, gender, birth_date)
  VALUES (p_user_id, p_occupation, p_about, p_gender, p_birth_date)
  ON CONFLICT (user_id) DO UPDATE
  SET occupation = EXCLUDED.occupation,
      about = EXCLUDED.about,
      gender = EXCLUDED.gender,
      birth_date = EXCLUDED.birth_date;

  RETURN public.reserve_initial_fortune_slot(
    p_user_id,
    p_required_notice_version,
    p_required_fields_version,
    p_now
  );
END;
$$;

-- Save LLM consent and reserve the initial slot in a single transaction.
CREATE FUNCTION public.save_llm_consent_and_reserve_initial(
  p_user_id uuid,
  p_notice_version text,
  p_fields_version text,
  p_allowed_fields text[],
  p_now timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.llm_consents (
    user_id,
    notice_version,
    allowed_fields_version,
    allowed_fields,
    consented_at
  )
  VALUES (
    p_user_id,
    p_notice_version,
    p_fields_version,
    p_allowed_fields,
    p_now
  )
  ON CONFLICT (user_id) DO UPDATE
  SET notice_version = EXCLUDED.notice_version,
      allowed_fields_version = EXCLUDED.allowed_fields_version,
      allowed_fields = EXCLUDED.allowed_fields,
      consented_at = EXCLUDED.consented_at;

  RETURN public.reserve_initial_fortune_slot(
    p_user_id,
    p_notice_version,
    p_fields_version,
    p_now
  );
END;
$$;

-- Activate exactly once and reserve the initial slot in the same transaction.
-- The row lock orders concurrent finishes for the same owner.
CREATE FUNCTION public.finish_avatar_upload(
  p_user_id uuid,
  p_upload_id uuid,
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
  v_avatar public.avatar_versions;
  v_size jsonb;
  v_reserve jsonb;
BEGIN
  INSERT INTO public.user_delivery_states (user_id) VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  PERFORM 1 FROM public.user_delivery_states WHERE user_id = p_user_id FOR UPDATE;

  SELECT * INTO v_avatar FROM public.avatar_versions
  WHERE id = p_upload_id AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found', 'should_dispatch', false);
  END IF;

  IF v_avatar.status = 'ready' THEN
    v_reserve := public.reserve_initial_fortune_slot(
      p_user_id,
      p_required_notice_version,
      p_required_fields_version,
      p_now
    );
    RETURN jsonb_build_object(
      'status', 'ready',
      'should_dispatch', COALESCE((v_reserve->>'should_dispatch')::boolean, false),
      'reservation', v_reserve
    );
  END IF;

  SELECT metadata->'size' INTO v_size FROM storage.objects
  WHERE bucket_id = v_avatar.bucket_id AND name = v_avatar.object_key;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'avatar_object_missing', 'should_dispatch', false);
  END IF;
  IF jsonb_typeof(v_size) IS DISTINCT FROM 'number'
     OR v_size <> to_jsonb(v_avatar.byte_size) THEN
    RETURN jsonb_build_object('status', 'invalid_size', 'should_dispatch', false);
  END IF;

  UPDATE public.avatar_versions SET status = 'ready', registered_at = p_now
  WHERE id = p_upload_id;
  INSERT INTO public.profiles (user_id, active_avatar_version_id) VALUES (p_user_id, p_upload_id)
  ON CONFLICT (user_id) DO UPDATE SET active_avatar_version_id = EXCLUDED.active_avatar_version_id;

  v_reserve := public.reserve_initial_fortune_slot(
    p_user_id,
    p_required_notice_version,
    p_required_fields_version,
    p_now
  );

  RETURN jsonb_build_object(
    'status', 'ready',
    'should_dispatch', COALESCE((v_reserve->>'should_dispatch')::boolean, false),
    'reservation', v_reserve
  );
END;
$$;

-- ============================================================================
-- 9. Privileges: explicit service_role table grants & RPC grants
-- ============================================================================

GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.profiles TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.llm_consents TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.avatar_versions TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.user_delivery_states TO service_role;
GRANT SELECT ON TABLE public.fortune_slots TO service_role;
GRANT SELECT ON TABLE public.pose_versions TO service_role;
GRANT SELECT ON TABLE public.fortune_generation_inputs TO service_role;

REVOKE ALL ON FUNCTION public.otuge_consent_is_valid(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.otuge_delivery_is_active(public.user_delivery_states, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reserve_initial_fortune_slot(uuid, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_initial_fortune_slot(uuid, text, text, integer, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_initial_fortune_slot(uuid, uuid, uuid, bigint, text, text, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_initial_fortune_slot(uuid, uuid, uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.retry_failed_initial_fortune_slot(uuid, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_scheduled_initial_fortune_users(integer) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.otuge_consent_is_valid(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.otuge_delivery_is_active(public.user_delivery_states, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_initial_fortune_slot(uuid, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_initial_fortune_slot(uuid, text, text, integer, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_initial_fortune_slot(uuid, uuid, uuid, bigint, text, text, text, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_initial_fortune_slot(uuid, uuid, uuid, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.retry_failed_initial_fortune_slot(uuid, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_scheduled_initial_fortune_users(integer) TO service_role;

REVOKE ALL ON FUNCTION public.initial_fortune_can_generate(uuid, uuid, uuid, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.initial_fortune_can_generate(uuid, uuid, uuid, bigint, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.save_profile_and_reserve_initial(uuid, text, text, text, date, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_profile_and_reserve_initial(uuid, text, text, text, date, text, text, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.save_llm_consent_and_reserve_initial(uuid, text, text, text[], timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_llm_consent_and_reserve_initial(uuid, text, text, text[], timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.finish_avatar_upload(uuid, uuid, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_avatar_upload(uuid, uuid, text, text, timestamptz) TO service_role;

-- Return only the contract fields from a single snapshot of the current latest ID.
CREATE FUNCTION public.get_latest_fortune(p_user_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE((
    SELECT CASE
      WHEN NOT d.delivery_enabled THEN jsonb_build_object('status', 'stopped')
      WHEN f.id IS NULL OR a.id IS NULL OR p.id IS NULL THEN jsonb_build_object('status', 'waiting')
      ELSE jsonb_build_object(
        'status', 'published',
        'fortune', jsonb_build_object(
          'id', f.id,
          'publishDate', f.publish_date,
          'targetDate', f.target_date,
          'body', f.body,
          'render', jsonb_build_object(
            'avatar', jsonb_build_object('bucket', a.bucket_id, 'objectKey', a.object_key),
            'pose', jsonb_build_object(
              'poseId', p.pose_id,
              'assetUrl', p.asset_url,
              'frameSeconds', p.frame_seconds,
              'cameraId', p.camera_id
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
      AND f.status = 'published' AND f.published_at <= now()
    LEFT JOIN public.avatar_versions a
      ON a.id = f.avatar_version_id AND a.user_id = d.user_id AND a.status = 'ready'
    LEFT JOIN public.pose_versions p ON p.id = f.pose_version_id
    WHERE d.user_id = p_user_id
  ), jsonb_build_object('status', 'waiting'));
$$;

REVOKE ALL ON FUNCTION public.get_latest_fortune(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_latest_fortune(uuid) TO service_role;
