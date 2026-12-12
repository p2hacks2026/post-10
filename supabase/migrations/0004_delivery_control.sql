-- OTUGE Delivery Stop / Next-Day Resume (Issue #15, T020)
-- PUT /delivery backend: stop immediately, resume from the next JST day, hide the latest fortune
-- while stopped or waiting to resume (D-02), and recover the same initial slot after resuming.
--  * Delivery modes (user_delivery_states, existing columns only):
--      active           delivery_enabled = true  AND (resume_on IS NULL OR resume_on <= today JST)
--      stopped          delivery_enabled = false AND resume_on IS NULL
--      waiting_resume   delivery_enabled = true  AND resume_on > today JST
--  * Stop bumps the delivery generation, pauses the unpublished initial slot (same id, pose and
--    avatar are kept; body, run token and frozen inputs are dropped) and deletes unpublished daily
--    slots. Runs claimed before the stop can never confirm or publish (generation/run token check).
--  * Resume only records resume_on = tomorrow (JST). No generation is started. Repeating a request
--    never moves resume_on further: resume while already enabled is a no-op.
--  * On/after resume_on, resume_due_initial_fortune_slots (called by otuge-dispatch's batch mode,
--    i.e. the future Cron) puts a paused initial slot back to 'scheduled' through
--    reserve_initial_fortune_slot. The next claim follows the 0003 date rule: same pose, new moment
--    for the new "tomorrow".
--  * Published rows are untouched (0003 immutability trigger stays in force; 0004 also freezes
--    their generation).
--  * D-02 (decided 2026-12-10, extended): a fortune published before a stop is never shown again,
--    even after resuming. The latest result is visible only while its slot generation equals the
--    current delivery generation. Every stop advances the delivery generation, and a slot can only
--    be published with the current generation (0002/0003 complete_* check), so results from before
--    the last stop drop out of GET /fortunes/latest and of the Storage "latest" path. After the
--    resume day the API reports 'waiting' until a new result of the current generation is
--    published. Old rows and latest_fortune_slot_id are kept unchanged (no new column needed).
-- 0001-0003 are already applied to the shared dev project, so this file only adds and replaces.

-- ============================================================================
-- 1. Helpers
-- ============================================================================

-- Delivery state as the API exposes it. resume_on is only reported while it is still ahead.
CREATE OR REPLACE FUNCTION public.otuge_delivery_view(
  p_delivery public.user_delivery_states,
  p_today_jst date
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'enabled', COALESCE(p_delivery.delivery_enabled, true),
    'resumeOn', CASE
      WHEN p_delivery.delivery_enabled AND p_delivery.resume_on > p_today_jst
        THEN to_char(p_delivery.resume_on, 'YYYY-MM-DD')
    END,
    'active', COALESCE(public.otuge_delivery_is_active(p_delivery, p_today_jst), true)
  );
$$;

-- ============================================================================
-- 2. PUT /delivery: stop now / resume tomorrow (idempotent)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.set_delivery_enabled(
  p_user_id uuid,
  p_enabled boolean,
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
  v_outcome text;
  v_paused integer := 0;
  v_discarded integer := 0;
BEGIN
  IF p_user_id IS NULL OR p_enabled IS NULL THEN
    RAISE EXCEPTION 'user and enabled are required' USING ERRCODE = 'null_value_not_allowed';
  END IF;

  INSERT INTO public.user_delivery_states (user_id) VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  -- Same row lock as reserve/claim/complete/retry, so a stop is ordered against every run step.
  SELECT * INTO v_delivery
  FROM public.user_delivery_states
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF p_enabled THEN
    IF v_delivery.delivery_enabled THEN
      -- Already active or already waiting: keep the registered day (never postpone it).
      v_outcome := 'unchanged';
    ELSE
      UPDATE public.user_delivery_states
      SET delivery_enabled = true,
          resume_on = v_today_jst + 1
      WHERE user_id = p_user_id
      RETURNING * INTO v_delivery;
      v_outcome := 'resumed';
    END IF;
  ELSE
    IF NOT v_delivery.delivery_enabled THEN
      v_outcome := 'unchanged';
    ELSE
      -- Invalidate every in-flight run of the previous generation.
      UPDATE public.user_delivery_states
      SET delivery_enabled = false,
          resume_on = NULL,
          generation = generation + 1
      WHERE user_id = p_user_id
      RETURNING * INTO v_delivery;

      -- Unpublished initial slot -> paused (keep id, pose, avatar and target_at for the 0003 rule).
      UPDATE public.fortune_slots
      SET status = 'paused',
          generation = v_delivery.generation,
          body = NULL,
          body_source = NULL,
          llm_error_code = NULL,
          run_token = NULL,
          run_token_expires_at = NULL
      WHERE user_id = p_user_id
        AND slot_kind = 'initial'
        AND status IN ('scheduled', 'generating', 'ready', 'failed');
      GET DIAGNOSTICS v_paused = ROW_COUNT;

      -- Frozen inputs (profile copy) of the paused initial slot are dropped; the next claim
      -- re-reads the current profile and consent.
      DELETE FROM public.fortune_generation_inputs gi
      USING public.fortune_slots fs
      WHERE gi.fortune_slot_id = fs.id
        AND fs.user_id = p_user_id
        AND fs.slot_kind = 'initial'
        AND fs.status = 'paused';

      -- Unpublished daily slots are discarded (inputs cascade). last_daily_scheduled_date keeps
      -- the same day from being reserved again.
      DELETE FROM public.fortune_slots
      WHERE user_id = p_user_id
        AND slot_kind = 'daily'
        AND status <> 'published';
      GET DIAGNOSTICS v_discarded = ROW_COUNT;

      v_outcome := 'stopped';
    END IF;
  END IF;

  RETURN public.otuge_delivery_view(v_delivery, v_today_jst)
    || jsonb_build_object(
      'outcome', v_outcome,
      'paused_initial', v_paused,
      'discarded_daily', v_discarded
    );
END;
$$;

-- ============================================================================
-- 3. Recover paused initial slots once the resume day has come (for otuge-dispatch / Cron)
-- ============================================================================

-- For each user whose initial slot is paused and whose delivery is active again, re-check the
-- registration requirements and move the same slot back to 'scheduled'. Users that still miss a
-- requirement (e.g. consent) stay paused; a later profile/consent/avatar save picks them up.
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
      AND COALESCE(btrim(p.occupation), '') <> ''
      AND COALESCE(btrim(p.about), '') <> ''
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
-- 4. GET /fortunes/latest: hide the latest fortune while stopped or waiting to resume, and
--    never show a result published before the last stop (D-02)
-- ============================================================================

-- Adds p_now (simulated clock for tests). The 0003 signature is replaced so PostgREST keeps a
-- single candidate for rpc('get_latest_fortune', { p_user_id }).
DROP FUNCTION public.get_latest_fortune(uuid);

CREATE FUNCTION public.get_latest_fortune(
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
      AND f.status = 'published' AND f.published_at <= p_now
      AND f.generation = d.generation
    LEFT JOIN public.avatar_versions a
      ON a.id = f.avatar_version_id AND a.user_id = d.user_id AND a.status = 'ready'
    LEFT JOIN public.pose_versions p ON p.id = f.pose_version_id
    WHERE d.user_id = p_user_id
  ), jsonb_build_object('status', 'waiting'));
$$;

-- ============================================================================
-- 5. Storage: the latest fortune image (and an avatar readable only through it) follow D-02,
--    including the generation rule (no access to results published before the last stop)
-- ============================================================================

-- The active avatar stays readable (needed for editing); only the "published latest" path is gated.
CREATE OR REPLACE FUNCTION public.can_read_avatar_object(
  p_bucket_id text,
  p_object_name text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    auth.uid() IS NOT NULL
    AND p_bucket_id = 'avatars'
    AND p_object_name IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.avatar_versions av
      WHERE av.user_id = auth.uid()
        AND av.bucket_id = 'avatars'
        AND av.object_key = p_object_name
        AND av.status = 'ready'
        AND (
          EXISTS (
            SELECT 1
            FROM public.profiles p
            WHERE p.user_id = auth.uid()
              AND p.active_avatar_version_id = av.id
          )
          OR EXISTS (
            SELECT 1
            FROM public.user_delivery_states uds
            JOIN public.fortune_slots fs
              ON fs.id = uds.latest_fortune_slot_id
             AND fs.user_id = uds.user_id
             AND fs.generation = uds.generation
            WHERE uds.user_id = auth.uid()
              AND public.otuge_delivery_is_active(uds, (now() AT TIME ZONE 'Asia/Tokyo')::date)
              AND fs.status = 'published'
              AND fs.published_at IS NOT NULL
              AND fs.published_at <= now()
              AND fs.avatar_version_id = av.id
          )
        )
    );
$$;

CREATE OR REPLACE FUNCTION public.can_read_fortune_image_object(
  p_bucket_id text,
  p_object_name text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    auth.uid() IS NOT NULL
    AND p_bucket_id = 'fortune-images'
    AND p_object_name IS NOT NULL
    AND p_object_name LIKE (auth.uid()::text || '/%')
    AND EXISTS (
      SELECT 1
      FROM public.user_delivery_states uds
      JOIN public.fortune_slots fs
        ON fs.id = uds.latest_fortune_slot_id
       AND fs.user_id = uds.user_id
       AND fs.generation = uds.generation
      WHERE uds.user_id = auth.uid()
        AND public.otuge_delivery_is_active(uds, (now() AT TIME ZONE 'Asia/Tokyo')::date)
        AND fs.status = 'published'
        AND fs.published_at IS NOT NULL
        AND fs.published_at <= now()
        AND fs.prerendered_image_key = p_object_name
    );
$$;

-- ============================================================================
-- 5b. Published slots also keep their generation (the D-02 visibility rule depends on it)
-- ============================================================================

-- Same as 0003 plus generation. published_at and prerendered_image_key stay writable.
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
          OR NEW.avatar_version_id IS DISTINCT FROM OLD.avatar_version_id
          OR NEW.generation IS DISTINCT FROM OLD.generation) THEN
    RAISE EXCEPTION 'published fortune content is immutable'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

-- ============================================================================
-- 6. Privileges (CREATE OR REPLACE keeps existing grants; new functions are service_role only)
-- ============================================================================

REVOKE ALL ON FUNCTION public.otuge_delivery_view(public.user_delivery_states, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_delivery_enabled(uuid, boolean, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resume_due_initial_fortune_slots(text, text, integer, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_latest_fortune(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.otuge_delivery_view(public.user_delivery_states, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_delivery_enabled(uuid, boolean, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.resume_due_initial_fortune_slots(text, text, integer, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_latest_fortune(uuid, timestamptz) TO service_role;
