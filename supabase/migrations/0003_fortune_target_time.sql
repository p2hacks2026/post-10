-- OTUGE Fortune Target Time (Issue #15)
-- Adds the predicted moment (target_at) to fortune slots and a suitable JST time window to poses.
--  * The target day is always the JST day after the day the run starts. The time is drawn in
--    5-minute steps from the pose's window when the run is claimed (generation start).
--  * A retry on the same JST day keeps the slot, pose and moment. A retry on a later JST day keeps
--    the slot and pose but draws a new moment for the new "tomorrow".
--  * A run whose target day is no longer "tomorrow" (it crossed JST midnight) is never sent or
--    published; it is returned to 'failed' so the same slot can be retried.
--  * A published slot's body, moment, dates and pose are frozen.
--  * The body stays date-free in the DB. GET /fortunes/latest composes "M月D日 HH:MM、本文".
--  * Existing rows stay valid: NULL windows mean the whole day, NULL target_at means a legacy
--    slot whose body is returned unchanged.
-- 0001/0002 are already applied to the shared dev project, so this file only adds and replaces.

-- ============================================================================
-- 1. Pose time windows (pose_versions.window_start / window_end, JST wall clock)
-- ============================================================================

ALTER TABLE public.pose_versions
  ADD COLUMN window_start time NULL,
  ADD COLUMN window_end time NULL;

-- Both or neither. Both ends are inclusive candidates, on 5-minute marks within one day.
-- window_start > window_end means the window wraps midnight (e.g. 22:00-02:00).
ALTER TABLE public.pose_versions
  ADD CONSTRAINT pose_versions_window_check CHECK (
    (window_start IS NULL AND window_end IS NULL)
    OR (
      window_start IS NOT NULL
      AND window_end IS NOT NULL
      AND window_start < time '24:00'
      AND window_end < time '24:00'
      AND extract(epoch FROM window_start)::integer % 300 = 0
      AND extract(epoch FROM window_end)::integer % 300 = 0
    )
  );

-- Keep content immutable. A window may be filled in once for legacy rows (NULL -> value);
-- any later change requires a new revision.
CREATE OR REPLACE FUNCTION public.enforce_pose_version_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.pose_id IS DISTINCT FROM OLD.pose_id
     OR NEW.revision IS DISTINCT FROM OLD.revision
     OR NEW.asset_url IS DISTINCT FROM OLD.asset_url
     OR NEW.frame_seconds IS DISTINCT FROM OLD.frame_seconds
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.draft_body IS DISTINCT FROM OLD.draft_body
     OR NEW.camera_id IS DISTINCT FROM OLD.camera_id
     OR NEW.display_settings IS DISTINCT FROM OLD.display_settings THEN
    RAISE EXCEPTION 'pose_versions content attributes are immutable'
      USING ERRCODE = 'check_violation';
  END IF;

  IF (OLD.window_start IS NOT NULL OR OLD.window_end IS NOT NULL)
     AND (NEW.window_start IS DISTINCT FROM OLD.window_start
          OR NEW.window_end IS DISTINCT FROM OLD.window_end) THEN
    RAISE EXCEPTION 'pose_versions time window is immutable once set'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

-- Placeholder pose (seeded in 0002): stairs on the way home -> evening commute.
-- Provisional until the Issue #6 assets are confirmed.
UPDATE public.pose_versions
SET window_start = time '17:00',
    window_end = time '20:00'
WHERE pose_id = 'pose_001'
  AND revision = 1
  AND window_start IS NULL
  AND window_end IS NULL;

-- ============================================================================
-- 2. Fortune slot target moment (fortune_slots.target_at)
-- ============================================================================

ALTER TABLE public.fortune_slots
  ADD COLUMN target_at timestamptz NULL;

-- 5-minute marks (JST is UTC+9, so UTC alignment equals JST alignment) and, once the dates
-- are set, the moment lies on target_date in JST.
ALTER TABLE public.fortune_slots
  ADD CONSTRAINT fortune_slots_target_at_check CHECK (
    target_at IS NULL
    OR (
      extract(epoch FROM target_at)::bigint % 300 = 0
      AND (target_date IS NULL OR (target_at AT TIME ZONE 'Asia/Tokyo')::date = target_date)
    )
  );

-- ============================================================================
-- 3. Helpers
-- ============================================================================

-- Pick one 5-minute mark on p_target_date (JST) inside the window.
-- p_random in [0, 1) selects the candidate, so tests can pass fixed values.
-- NULL window = whole day (00:00-23:55). A wrapping window keeps the day fixed:
-- 22:00-02:00 -> candidates 00:00..02:00 and 22:00..23:55 on the same target day.
CREATE OR REPLACE FUNCTION public.otuge_pick_target_at(
  p_target_date date,
  p_window_start time,
  p_window_end time,
  p_random double precision
)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_last integer := 23 * 60 + 55;
  v_start integer := 0;
  v_end integer := v_last;
  v_early integer;
  v_count integer;
  v_index integer;
  v_minute integer;
BEGIN
  IF p_target_date IS NULL THEN
    RAISE EXCEPTION 'target date is required' USING ERRCODE = 'null_value_not_allowed';
  END IF;

  IF p_window_start IS NOT NULL AND p_window_end IS NOT NULL THEN
    v_start := (extract(epoch FROM p_window_start)::integer / 60) / 5 * 5;
    v_end := LEAST((extract(epoch FROM p_window_end)::integer / 60) / 5 * 5, v_last);
  END IF;

  IF v_start <= v_end THEN
    v_early := 0;
    v_count := (v_end - v_start) / 5 + 1;
  ELSE
    v_early := v_end / 5 + 1;
    v_count := v_early + (v_last - v_start) / 5 + 1;
  END IF;

  v_index := LEAST(GREATEST(floor(COALESCE(p_random, 0) * v_count)::integer, 0), v_count - 1);

  IF v_start <= v_end THEN
    v_minute := v_start + v_index * 5;
  ELSIF v_index < v_early THEN
    v_minute := v_index * 5;
  ELSE
    v_minute := v_start + (v_index - v_early) * 5;
  END IF;

  RETURN (p_target_date + make_interval(mins => v_minute)) AT TIME ZONE 'Asia/Tokyo';
END;
$$;

-- "M月D日 HH:MM、本文" for display. Legacy slots (no target_at) and bodies that already start
-- with a date/time are returned unchanged so the date is never added twice.
CREATE OR REPLACE FUNCTION public.otuge_compose_fortune_body(
  p_target_at timestamptz,
  p_body text
)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN p_body IS NULL THEN NULL
    WHEN p_target_at IS NULL THEN p_body
    WHEN btrim(p_body) ~ '^[0-9０-９]{1,2}月[0-9０-９]{1,2}日' THEN p_body
    WHEN btrim(p_body) ~ '^[0-9０-９]{1,2}[:：][0-9０-９]{2}' THEN p_body
    ELSE to_char(p_target_at AT TIME ZONE 'Asia/Tokyo', 'FMMM"月"FMDD"日" HH24:MI') || '、' || btrim(p_body)
  END;
$$;

-- True while the moment is still "tomorrow" relative to p_now in JST.
CREATE OR REPLACE FUNCTION public.otuge_target_is_current(
  p_target_at timestamptz,
  p_now timestamptz
)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT (p_target_at AT TIME ZONE 'Asia/Tokyo')::date = (p_now AT TIME ZONE 'Asia/Tokyo')::date + 1;
$$;

-- ============================================================================
-- 4. Claim: fix the target moment at generation start (scheduled -> generating)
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
-- 5. Complete: publish only while the moment is still tomorrow (generating -> ready -> published)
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
  v_publish_jst date;
  v_target_jst date;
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

  -- The run crossed JST midnight: its moment is no longer "tomorrow". Never publish a past
  -- prediction. Return the same slot to 'failed' (retryable; the retry draws a new moment) and
  -- drop the run token so this result can never be confirmed later.
  IF v_slot.target_at IS NOT NULL AND NOT public.otuge_target_is_current(v_slot.target_at, p_now) THEN
    UPDATE public.fortune_generation_inputs SET profile_snapshot = NULL WHERE fortune_slot_id = v_slot.id;
    UPDATE public.fortune_slots
    SET status = 'failed',
        body = NULL,
        body_source = NULL,
        llm_error_code = NULL,
        run_token = NULL,
        run_token_expires_at = NULL
    WHERE id = v_slot.id;
    RETURN jsonb_build_object('completed', false, 'reason', 'target_date_expired');
  END IF;

  -- Publish day = the real JST day of publication (= initial success day); target day = next day,
  -- which equals target_at's JST day after the check above. Legacy runs claimed before 0003 have
  -- no target_at and follow the same day rule.
  v_publish_jst := v_today_jst;
  v_target_jst := v_today_jst + 1;

  UPDATE public.fortune_slots
  SET status = 'ready',
      body = CASE WHEN p_body_source = 'llm' THEN btrim(p_body) ELSE p_body END,
      body_source = p_body_source,
      llm_error_code = CASE WHEN p_body_source = 'llm' THEN NULL ELSE p_llm_error_code END
  WHERE id = v_slot.id;

  UPDATE public.fortune_slots
  SET status = 'published',
      publish_date = v_publish_jst,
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
    'publish_date', v_publish_jst,
    'target_date', v_target_jst
  );
END;
$$;

-- ============================================================================
-- 5b. Preflight before contacting the LLM: also require the moment to still be "tomorrow"
-- ============================================================================

-- Adds p_now (simulated clock for tests). The 0002 signature is replaced; 0003 was not applied to
-- the shared project when this changed, so callers only ever see this version there.
DROP FUNCTION public.initial_fortune_can_generate(uuid, uuid, uuid, bigint, text, text);

CREATE FUNCTION public.initial_fortune_can_generate(
  p_slot_id uuid,
  p_user_id uuid,
  p_run_token uuid,
  p_generation bigint,
  p_required_notice_version text,
  p_required_fields_version text,
  p_now timestamptz DEFAULT now()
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
      AND public.otuge_delivery_is_active(d, (p_now AT TIME ZONE 'Asia/Tokyo')::date)
      AND f.id = p_slot_id
      AND f.slot_kind = 'initial'
      AND f.status = 'generating'
      AND f.generation = p_generation
      AND f.run_token = p_run_token
      AND f.run_token_expires_at > p_now
      AND (f.target_at IS NULL OR public.otuge_target_is_current(f.target_at, p_now))
      AND i.run_token = p_run_token
      AND i.consent_notice_version = p_required_notice_version
      AND i.consent_fields_version = p_required_fields_version
      AND i.profile_snapshot IS NOT NULL
      AND public.otuge_consent_is_valid(p_user_id, p_required_notice_version, p_required_fields_version)
  );
$$;

-- ============================================================================
-- 5c. Published slots are frozen (body, moment, dates, pose, avatar, status)
-- ============================================================================

-- published_at and prerendered_image_key stay writable for the internal publish/attach steps.
CREATE OR REPLACE FUNCTION public.enforce_published_fortune_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.status = 'published'
     AND (NEW.status IS DISTINCT FROM OLD.status
          OR NEW.body IS DISTINCT FROM OLD.body
          OR NEW.body_source IS DISTINCT FROM OLD.body_source
          OR NEW.target_at IS DISTINCT FROM OLD.target_at
          OR NEW.target_date IS DISTINCT FROM OLD.target_date
          OR NEW.publish_date IS DISTINCT FROM OLD.publish_date
          OR NEW.pose_version_id IS DISTINCT FROM OLD.pose_version_id
          OR NEW.avatar_version_id IS DISTINCT FROM OLD.avatar_version_id) THEN
    RAISE EXCEPTION 'published fortune content is immutable'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER fortune_slots_enforce_published_immutability
  BEFORE UPDATE ON public.fortune_slots
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_published_fortune_immutability();

-- ============================================================================
-- 6. Latest fortune: compose the date into body and expose targetAt (JST ISO 8601)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_latest_fortune(p_user_id uuid)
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
          'targetAt', CASE WHEN f.target_at IS NOT NULL THEN
            to_char(f.target_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD"T"HH24:MI:SS"+09:00"')
          END,
          'body', public.otuge_compose_fortune_body(f.target_at, f.body),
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

-- ============================================================================
-- 7. Privileges (CREATE OR REPLACE keeps existing grants; new helpers are service_role only)
-- ============================================================================

REVOKE ALL ON FUNCTION public.otuge_pick_target_at(date, time, time, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.otuge_compose_fortune_body(timestamptz, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.otuge_target_is_current(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.initial_fortune_can_generate(uuid, uuid, uuid, bigint, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.otuge_pick_target_at(date, time, time, double precision) TO service_role;
GRANT EXECUTE ON FUNCTION public.otuge_compose_fortune_body(timestamptz, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.otuge_target_is_current(timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.initial_fortune_can_generate(uuid, uuid, uuid, bigint, text, text, timestamptz) TO service_role;
