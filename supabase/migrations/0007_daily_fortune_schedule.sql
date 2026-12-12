-- OTUGE Daily Fortune Schedule (T017 / Issue #15 follow-up)
-- Daily slots: reserve, claim (generation start), confirm, publish at the scheduled time, discard
-- after the deadlines, and collect replaced results and unreferenced files.
--
-- Time rules (all JST, D = publish day):
--  * Publish time is drawn on a 5-minute mark in [08:00, 21:55] of D (publish window 08:00 <= t < 22:00,
--    D-01). Generation may start from 45 minutes before the publish time until the end of the minute
--    30 minutes before it (FR-005 "30-60 minutes before", research.md D-01: e.g. publish 08:00 ->
--    start 07:15..07:30, a first run at 07:31 skips the day).
--  * A ready slot is published by the first dispatch run at or after the publish time and strictly
--    before 22:00 of D. From 22:00 (and on any later JST day) the unpublished daily slot is discarded.
--    The initial slot is not subject to these rules (0002-0004 unchanged).
--  * The target day is D + 1. The target moment is drawn at claim time (0003 rule).
--  * At most one daily slot per user and D (0001 unique index + last_daily_scheduled_date, which
--    also prevents re-reserving a discarded day). No daily slot on or before the initial success day.
--  * Daily slots are reserved and claimed with the current delivery generation and published only
--    while the slot generation equals the current one and delivery is active (D-02). A stop deletes
--    unpublished daily slots (0004), so a run claimed before the stop can never confirm or publish.
--  * A claimed run whose lease expired is never sent again: it is discarded with the day (no
--    automatic resend of a run whose delivery to the provider is unknown).
--  * Retention (FR-008, data-model "所有権と保持"): after a new latest result is published, older
--    published slots of the user are deleted. Avatar versions that are neither active nor referenced
--    by any remaining slot or frozen input are deleted, and abandoned uploads (uploading > 24 h).
--    Storage objects cannot be deleted from SQL; their keys are queued in otuge_storage_deletions and
--    otuge-dispatch removes them through the Storage API.
--  * Generation inputs follow 0006 (profile x LLM consent): the claim requires the complete profile
--    (otuge_profile_is_complete) and the current consent version, and freezes only the items listed
--    in the stored consent: gender (not '回答しない') and the age (満年齢) on the target day. The birth
--    date itself is never copied.
-- 0001-0006 are not modified; this file only adds functions and one internal table.

-- ============================================================================
-- 1. Constants and time helpers
-- ============================================================================

-- JST wall clock on a JST day -> timestamptz.
CREATE OR REPLACE FUNCTION public.otuge_jst_at(p_date date, p_time time)
RETURNS timestamptz
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT (p_date + p_time) AT TIME ZONE 'Asia/Tokyo';
$$;

-- Daily publication must happen strictly before this moment (22:00 JST of the publish day).
CREATE OR REPLACE FUNCTION public.otuge_daily_publish_deadline(p_publish_date date)
RETURNS timestamptz
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT public.otuge_jst_at(p_publish_date, time '22:00');
$$;

-- True while a scheduled daily slot may still start generating at p_now:
-- scheduled_generate_at <= p_now and the minute of p_now is not after (publish - 30 min).
CREATE OR REPLACE FUNCTION public.otuge_daily_can_start(
  p_slot public.fortune_slots,
  p_now timestamptz
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT p_slot.scheduled_generate_at <= p_now
    AND date_trunc('minute', p_now) <= p_slot.scheduled_publish_at - interval '30 minutes'
    AND p_slot.publish_date = (p_now AT TIME ZONE 'Asia/Tokyo')::date;
$$;

-- True while a ready daily slot may be published at p_now.
CREATE OR REPLACE FUNCTION public.otuge_daily_can_publish(
  p_slot public.fortune_slots,
  p_now timestamptz
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT p_slot.scheduled_publish_at <= p_now
    AND p_now < public.otuge_daily_publish_deadline(p_slot.publish_date)
    AND p_slot.publish_date = (p_now AT TIME ZONE 'Asia/Tokyo')::date;
$$;

-- Draw a publish time on p_publish_date: a 5-minute mark in [08:00, 21:55] JST that is at least
-- 45 minutes after p_now (so the whole generation window is still ahead). NULL when none is left.
-- p_random in [0, 1) selects the candidate, so tests can pass fixed values.
CREATE OR REPLACE FUNCTION public.otuge_pick_daily_publish_at(
  p_publish_date date,
  p_now timestamptz,
  p_random double precision
)
RETURNS timestamptz
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_first integer := 8 * 60;          -- 08:00
  v_last integer := 21 * 60 + 55;     -- 21:55 (publication must be before 22:00)
  v_earliest timestamptz := p_now + interval '45 minutes';
  v_earliest_local timestamp := v_earliest AT TIME ZONE 'Asia/Tokyo';
  v_min integer;
  v_count integer;
  v_index integer;
BEGIN
  IF p_publish_date IS NULL OR p_now IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_earliest_local::date > p_publish_date THEN
    RETURN NULL;
  ELSIF v_earliest_local::date < p_publish_date THEN
    v_min := v_first;
  ELSE
    -- Minutes since JST midnight, rounded up to the next 5-minute mark (seconds count as a minute).
    v_min := ceil(extract(epoch FROM (v_earliest_local - p_publish_date::timestamp)) / 300.0)::integer * 5;
    v_min := GREATEST(v_min, v_first);
  END IF;

  IF v_min > v_last THEN
    RETURN NULL;
  END IF;

  v_count := (v_last - v_min) / 5 + 1;
  v_index := LEAST(GREATEST(floor(COALESCE(p_random, 0) * v_count)::integer, 0), v_count - 1);
  RETURN public.otuge_jst_at(p_publish_date, time '00:00' + make_interval(mins => v_min + v_index * 5));
END;
$$;

-- ============================================================================
-- 2. Storage deletion queue (internal; files are removed by otuge-dispatch via the Storage API)
-- ============================================================================

CREATE TABLE public.otuge_storage_deletions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bucket_id text NOT NULL,
  object_key text NOT NULL,
  enqueued_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT otuge_storage_deletions_bucket_check CHECK (bucket_id IN ('avatars', 'fortune-images')),
  CONSTRAINT otuge_storage_deletions_key_check CHECK (btrim(object_key) <> '' AND object_key NOT LIKE '%..%'),
  CONSTRAINT otuge_storage_deletions_unique UNIQUE (bucket_id, object_key)
);

ALTER TABLE public.otuge_storage_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.otuge_storage_deletions FROM PUBLIC, anon, authenticated;

CREATE POLICY otuge_storage_deletions_deny_all_client_access
  ON public.otuge_storage_deletions
  AS RESTRICTIVE
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- ============================================================================
-- 3. Retention: replaced results and unreferenced avatars of one user
-- ============================================================================

-- Caller must hold the user's user_delivery_states row lock (same lock as every run step).
-- Keeps: the latest published slot (even when hidden by D-02), every unpublished slot (still in
-- progress or paused), the active avatar, and every avatar referenced by a remaining slot or input.
CREATE OR REPLACE FUNCTION public.otuge_collect_user_garbage(
  p_user_id uuid,
  p_now timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_slots integer := 0;
  v_avatars integer := 0;
  v_uploads integer := 0;
BEGIN
  -- Published results that are no longer the latest (replaced). Inputs cascade.
  WITH gone AS (
    DELETE FROM public.fortune_slots fs
    USING public.user_delivery_states d
    WHERE d.user_id = p_user_id
      AND fs.user_id = p_user_id
      AND fs.status = 'published'
      AND d.latest_fortune_slot_id IS NOT NULL
      AND fs.id <> d.latest_fortune_slot_id
    RETURNING fs.prerendered_image_key
  ), queued AS (
    INSERT INTO public.otuge_storage_deletions (bucket_id, object_key)
    SELECT 'fortune-images', prerendered_image_key FROM gone WHERE prerendered_image_key IS NOT NULL
    ON CONFLICT (bucket_id, object_key) DO NOTHING
  )
  SELECT count(*) INTO v_slots FROM gone;

  -- Ready avatars that nothing refers to any more.
  WITH gone AS (
    DELETE FROM public.avatar_versions av
    WHERE av.user_id = p_user_id
      AND av.status = 'ready'
      AND NOT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.user_id = p_user_id AND p.active_avatar_version_id = av.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.fortune_slots fs
        WHERE fs.user_id = p_user_id AND fs.avatar_version_id = av.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.fortune_generation_inputs gi
        WHERE gi.user_id = p_user_id AND gi.avatar_version_id = av.id
      )
    RETURNING av.bucket_id, av.object_key
  ), queued AS (
    INSERT INTO public.otuge_storage_deletions (bucket_id, object_key)
    SELECT bucket_id, object_key FROM gone
    ON CONFLICT (bucket_id, object_key) DO NOTHING
  )
  SELECT count(*) INTO v_avatars FROM gone;

  -- Abandoned uploads (never finished within 24 hours). An uploading row is never active.
  WITH gone AS (
    DELETE FROM public.avatar_versions av
    WHERE av.user_id = p_user_id
      AND av.status = 'uploading'
      AND av.created_at < p_now - interval '24 hours'
      AND NOT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.user_id = p_user_id AND p.active_avatar_version_id = av.id
      )
    RETURNING av.bucket_id, av.object_key
  ), queued AS (
    INSERT INTO public.otuge_storage_deletions (bucket_id, object_key)
    SELECT bucket_id, object_key FROM gone
    ON CONFLICT (bucket_id, object_key) DO NOTHING
  )
  SELECT count(*) INTO v_uploads FROM gone;

  RETURN jsonb_build_object(
    'replaced_slots', v_slots,
    'unreferenced_avatars', v_avatars,
    'abandoned_uploads', v_uploads
  );
END;
$$;

-- Batch sweep for users that have something to collect (e.g. avatar replaced from the edit screen).
CREATE OR REPLACE FUNCTION public.collect_fortune_garbage(
  p_limit integer DEFAULT 100,
  p_now timestamptz DEFAULT now()
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user uuid;
  v_done integer := 0;
BEGIN
  FOR v_user IN
    SELECT d.user_id
    FROM public.user_delivery_states d
    WHERE EXISTS (
        SELECT 1 FROM public.fortune_slots fs
        WHERE fs.user_id = d.user_id AND fs.status = 'published'
          AND d.latest_fortune_slot_id IS NOT NULL AND fs.id <> d.latest_fortune_slot_id
      )
      OR EXISTS (
        SELECT 1 FROM public.avatar_versions av
        WHERE av.user_id = d.user_id
          AND (
            (av.status = 'uploading' AND av.created_at < p_now - interval '24 hours')
            OR (
              av.status = 'ready'
              AND NOT EXISTS (SELECT 1 FROM public.profiles p
                              WHERE p.user_id = d.user_id AND p.active_avatar_version_id = av.id)
              AND NOT EXISTS (SELECT 1 FROM public.fortune_slots fs
                              WHERE fs.user_id = d.user_id AND fs.avatar_version_id = av.id)
              AND NOT EXISTS (SELECT 1 FROM public.fortune_generation_inputs gi
                              WHERE gi.user_id = d.user_id AND gi.avatar_version_id = av.id)
            )
          )
      )
    ORDER BY d.user_id
    LIMIT GREATEST(COALESCE(p_limit, 100), 1)
  LOOP
    BEGIN
      -- Same lock order as every run step; skip users busy in another transaction.
      PERFORM 1 FROM public.user_delivery_states WHERE user_id = v_user FOR UPDATE SKIP LOCKED;
      IF FOUND THEN
        PERFORM public.otuge_collect_user_garbage(v_user, p_now);
        v_done := v_done + 1;
      END IF;
    EXCEPTION WHEN foreign_key_violation THEN
      -- A concurrent write started to reference the row; try again on the next run.
      NULL;
    END;
  END LOOP;
  RETURN v_done;
END;
$$;

-- Acknowledge keys after otuge-dispatch removed them from Storage.
CREATE OR REPLACE FUNCTION public.ack_storage_deletions(p_ids bigint[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count integer;
BEGIN
  DELETE FROM public.otuge_storage_deletions q
  WHERE q.id = ANY(COALESCE(p_ids, ARRAY[]::bigint[]));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- Keys waiting for Storage removal. Defence in depth: object keys are never reused, but a key that a
-- live row still refers to is never handed out (it stays queued until nothing refers to it).
CREATE OR REPLACE FUNCTION public.list_safe_storage_deletions(p_limit integer DEFAULT 100)
RETURNS TABLE (id bigint, bucket_id text, object_key text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT q.id, q.bucket_id, q.object_key
  FROM public.otuge_storage_deletions q
  WHERE NOT EXISTS (
      SELECT 1 FROM public.avatar_versions av
      WHERE q.bucket_id = 'avatars' AND av.bucket_id = q.bucket_id AND av.object_key = q.object_key
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.fortune_slots fs
      WHERE q.bucket_id = 'fortune-images' AND fs.prerendered_image_key = q.object_key
    )
  ORDER BY q.id
  LIMIT GREATEST(COALESCE(p_limit, 100), 1);
$$;

-- ============================================================================
-- 4. Reserve today's daily slot (scheduled; inputs are not fixed yet)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.reserve_daily_fortune_slot(
  p_user_id uuid,
  p_now timestamptz DEFAULT now(),
  p_random double precision DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today_jst date := (p_now AT TIME ZONE 'Asia/Tokyo')::date;
  v_delivery public.user_delivery_states;
  v_publish_at timestamptz;
  v_slot_id uuid;
BEGIN
  SELECT * INTO v_delivery
  FROM public.user_delivery_states
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('reserved', false, 'reason', 'no_delivery_state');
  END IF;

  -- No daily slot before the initial success and none on the initial success day itself.
  IF v_delivery.initial_completed_date IS NULL OR v_delivery.initial_completed_date >= v_today_jst THEN
    RETURN jsonb_build_object('reserved', false, 'reason', 'initial_not_before_today');
  END IF;

  IF NOT public.otuge_delivery_is_active(v_delivery, v_today_jst) THEN
    RETURN jsonb_build_object('reserved', false, 'reason', 'delivery_suspended');
  END IF;

  -- Once per JST day, even after the day's slot was discarded or deleted by a stop.
  IF v_delivery.last_daily_scheduled_date IS NOT NULL
     AND v_delivery.last_daily_scheduled_date >= v_today_jst THEN
    RETURN jsonb_build_object('reserved', false, 'reason', 'already_reserved_today');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.fortune_slots
    WHERE user_id = p_user_id AND slot_kind = 'daily' AND publish_date = v_today_jst
  ) THEN
    RETURN jsonb_build_object('reserved', false, 'reason', 'already_reserved_today');
  END IF;

  v_publish_at := public.otuge_pick_daily_publish_at(v_today_jst, p_now, COALESCE(p_random, random()));
  IF v_publish_at IS NULL THEN
    -- Too late today (Cron was down): skip the day without recording it.
    RETURN jsonb_build_object('reserved', false, 'reason', 'too_late_today');
  END IF;

  INSERT INTO public.fortune_slots (
    user_id, slot_kind, status, generation,
    scheduled_generate_at, scheduled_publish_at, publish_date, target_date
  )
  VALUES (
    p_user_id, 'daily', 'scheduled', v_delivery.generation,
    v_publish_at - interval '45 minutes', v_publish_at, v_today_jst, v_today_jst + 1
  )
  RETURNING id INTO v_slot_id;

  UPDATE public.user_delivery_states
  SET last_daily_scheduled_date = v_today_jst
  WHERE user_id = p_user_id;

  RETURN jsonb_build_object(
    'reserved', true,
    'slot_id', v_slot_id,
    'publish_date', v_today_jst,
    'scheduled_generate_at', v_publish_at - interval '45 minutes',
    'scheduled_publish_at', v_publish_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.reserve_due_daily_fortune_slots(
  p_limit integer DEFAULT 500,
  p_now timestamptz DEFAULT now()
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today_jst date := (p_now AT TIME ZONE 'Asia/Tokyo')::date;
  v_user uuid;
  v_count integer := 0;
BEGIN
  FOR v_user IN
    SELECT d.user_id
    FROM public.user_delivery_states d
    WHERE d.initial_completed_date IS NOT NULL
      AND d.initial_completed_date < v_today_jst
      AND (d.last_daily_scheduled_date IS NULL OR d.last_daily_scheduled_date < v_today_jst)
      AND public.otuge_delivery_is_active(d, v_today_jst)
    ORDER BY d.user_id
    LIMIT GREATEST(COALESCE(p_limit, 500), 1)
  LOOP
    IF (public.reserve_daily_fortune_slot(v_user, p_now)->>'reserved')::boolean THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;
  RETURN v_count;
END;
$$;

-- ============================================================================
-- 5. Claim the run right and freeze inputs (scheduled -> generating)
-- ============================================================================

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

  SELECT * INTO v_pose
  FROM public.pose_versions
  WHERE is_active = true
  ORDER BY md5(v_slot.id::text || ':' || id::text)
  LIMIT 1;

  IF v_pose.id IS NULL THEN
    UPDATE public.fortune_slots SET status = 'failed' WHERE id = v_slot.id;
    RETURN jsonb_build_object('claimed', false, 'reason', 'no_active_pose');
  END IF;

  v_target_at := public.otuge_pick_target_at(
    v_slot.target_date, v_pose.window_start, v_pose.window_end, random()
  );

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

-- Users with a daily slot that may start generating now.
-- Per-user generation requirements, the same ones claim_daily_fortune_slot checks (current consent
-- version, complete profile, ready active avatar). Used to filter BEFORE the batch LIMIT, so users who
-- cannot be generated never occupy the batch and push eligible users past their start deadline.
-- The claim still re-checks everything under the row lock.
CREATE OR REPLACE FUNCTION public.otuge_daily_user_is_generatable(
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
  SELECT public.otuge_consent_is_valid(p_user_id, p_required_notice_version, p_required_fields_version)
    AND EXISTS (
      SELECT 1
      FROM public.profiles p
      JOIN public.avatar_versions av
        ON av.id = p.active_avatar_version_id AND av.user_id = p.user_id AND av.status = 'ready'
      WHERE p.user_id = p_user_id
        AND public.otuge_profile_is_complete(p)
    );
$$;

CREATE OR REPLACE FUNCTION public.list_claimable_daily_fortune_users(
  p_required_notice_version text,
  p_required_fields_version text,
  p_limit integer DEFAULT 20,
  p_now timestamptz DEFAULT now()
)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT fs.user_id
  FROM public.fortune_slots fs
  JOIN public.user_delivery_states d ON d.user_id = fs.user_id
  WHERE fs.slot_kind = 'daily'
    AND fs.status = 'scheduled'
    AND fs.generation = d.generation
    AND public.otuge_daily_can_start(fs, p_now)
    AND public.otuge_delivery_is_active(d, (p_now AT TIME ZONE 'Asia/Tokyo')::date)
    AND public.otuge_daily_user_is_generatable(fs.user_id, p_required_notice_version, p_required_fields_version)
  -- Earliest start deadline first, so a backlog is served in deadline order.
  ORDER BY fs.scheduled_publish_at ASC, fs.id
  LIMIT GREATEST(COALESCE(p_limit, 20), 1);
$$;

-- Recheck the exact run, its deadline and its consent immediately before contacting the provider.
CREATE OR REPLACE FUNCTION public.daily_fortune_can_generate(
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
      AND d.generation = p_generation
      AND public.otuge_delivery_is_active(d, (p_now AT TIME ZONE 'Asia/Tokyo')::date)
      AND f.id = p_slot_id
      AND f.slot_kind = 'daily'
      AND f.status = 'generating'
      AND f.generation = p_generation
      AND f.run_token = p_run_token
      AND f.run_token_expires_at > p_now
      AND f.publish_date = (p_now AT TIME ZONE 'Asia/Tokyo')::date
      AND p_now < public.otuge_daily_publish_deadline(f.publish_date)
      AND public.otuge_target_is_current(f.target_at, p_now)
      AND i.run_token = p_run_token
      AND i.consent_notice_version = p_required_notice_version
      AND i.consent_fields_version = p_required_fields_version
      AND i.profile_snapshot IS NOT NULL
      AND public.otuge_consent_is_valid(p_user_id, p_required_notice_version, p_required_fields_version)
  );
$$;

-- ============================================================================
-- 6. Publish (ready -> published) at or after the scheduled time, before 22:00
-- ============================================================================

-- Caller must hold the user's delivery row lock and pass the locked rows.
CREATE OR REPLACE FUNCTION public.otuge_publish_daily_locked(
  p_delivery public.user_delivery_states,
  p_slot public.fortune_slots,
  p_required_notice_version text,
  p_required_fields_version text,
  p_now timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_gc jsonb;
BEGIN
  IF p_slot.status <> 'ready' THEN
    RETURN jsonb_build_object('published', false, 'reason', 'not_ready');
  END IF;
  IF NOT public.otuge_delivery_is_active(p_delivery, (p_now AT TIME ZONE 'Asia/Tokyo')::date) THEN
    RETURN jsonb_build_object('published', false, 'reason', 'delivery_suspended');
  END IF;
  IF p_slot.generation <> p_delivery.generation THEN
    RETURN jsonb_build_object('published', false, 'reason', 'stale_generation');
  END IF;
  IF p_delivery.initial_completed_date IS NULL OR p_delivery.initial_completed_date >= p_slot.publish_date THEN
    RETURN jsonb_build_object('published', false, 'reason', 'initial_success_day');
  END IF;
  IF p_slot.scheduled_publish_at > p_now THEN
    RETURN jsonb_build_object('published', false, 'reason', 'too_early');
  END IF;
  IF NOT public.otuge_daily_can_publish(p_slot, p_now)
     OR (p_slot.target_at IS NOT NULL AND NOT public.otuge_target_is_current(p_slot.target_at, p_now)) THEN
    RETURN jsonb_build_object('published', false, 'reason', 'publish_deadline_passed');
  END IF;
  -- Consent is checked again at the moment of publishing: the stored consent must match the current
  -- required version (config.ts, same as claim/complete), and the body must have been generated under
  -- that same version. Otherwise the unpublished body is dropped (never resent); the slot is marked
  -- failed so maintenance deletes it with its input row. The previous latest stays untouched.
  IF NOT public.otuge_consent_is_valid(p_slot.user_id, p_required_notice_version, p_required_fields_version)
     OR NOT EXISTS (
       SELECT 1 FROM public.fortune_generation_inputs gi
       WHERE gi.fortune_slot_id = p_slot.id
         AND gi.consent_notice_version = p_required_notice_version
         AND gi.consent_fields_version = p_required_fields_version
     ) THEN
    UPDATE public.fortune_generation_inputs SET profile_snapshot = NULL WHERE fortune_slot_id = p_slot.id;
    UPDATE public.fortune_slots
    SET status = 'failed', body = NULL, body_source = NULL, llm_error_code = NULL,
        run_token = NULL, run_token_expires_at = NULL
    WHERE id = p_slot.id;
    RETURN jsonb_build_object('published', false, 'reason', 'consent_invalid');
  END IF;

  UPDATE public.fortune_slots
  SET status = 'published',
      published_at = p_now,
      run_token = NULL,
      run_token_expires_at = NULL
  WHERE id = p_slot.id;

  UPDATE public.user_delivery_states
  SET latest_fortune_slot_id = p_slot.id
  WHERE user_id = p_slot.user_id;

  UPDATE public.fortune_generation_inputs SET profile_snapshot = NULL WHERE fortune_slot_id = p_slot.id;

  -- The previous latest is replaced now: collect it and files nothing refers to any more.
  v_gc := public.otuge_collect_user_garbage(p_slot.user_id, p_now);

  RETURN jsonb_build_object('published', true, 'slot_id', p_slot.id, 'collected', v_gc);
END;
$$;

CREATE OR REPLACE FUNCTION public.publish_daily_fortune_slot(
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
  v_delivery public.user_delivery_states;
  v_slot public.fortune_slots;
BEGIN
  SELECT * INTO v_delivery FROM public.user_delivery_states WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('published', false, 'reason', 'no_delivery_state');
  END IF;

  SELECT * INTO v_slot
  FROM public.fortune_slots
  WHERE user_id = p_user_id AND slot_kind = 'daily'
    AND publish_date = (p_now AT TIME ZONE 'Asia/Tokyo')::date
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('published', false, 'reason', 'no_slot');
  END IF;

  RETURN public.otuge_publish_daily_locked(
    v_delivery, v_slot, p_required_notice_version, p_required_fields_version, p_now
  );
END;
$$;

-- ============================================================================
-- 7. Confirm the body (generating -> ready), publishing at once when already due
-- ============================================================================

CREATE OR REPLACE FUNCTION public.complete_daily_fortune_slot(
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
  v_delivery public.user_delivery_states;
  v_slot public.fortune_slots;
  v_publish jsonb;
BEGIN
  IF p_body_source NOT IN ('llm', 'fallback_draft') OR COALESCE(btrim(p_body), '') = '' THEN
    RETURN jsonb_build_object('completed', false, 'reason', 'invalid_body');
  END IF;

  SELECT * INTO v_delivery FROM public.user_delivery_states WHERE user_id = p_user_id FOR UPDATE;

  SELECT * INTO v_slot
  FROM public.fortune_slots
  WHERE id = p_slot_id AND user_id = p_user_id AND slot_kind = 'daily'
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
    SET status = 'failed', body = NULL, body_source = NULL, llm_error_code = NULL,
        run_token = NULL, run_token_expires_at = NULL
    WHERE id = v_slot.id;
    RETURN jsonb_build_object('completed', false, 'reason', 'consent_invalid');
  END IF;

  -- Crossed JST midnight or 22:00: the day's result can no longer be published. Not retried.
  IF v_slot.publish_date <> v_today_jst
     OR p_now >= public.otuge_daily_publish_deadline(v_slot.publish_date)
     OR (v_slot.target_at IS NOT NULL AND NOT public.otuge_target_is_current(v_slot.target_at, p_now)) THEN
    UPDATE public.fortune_generation_inputs SET profile_snapshot = NULL WHERE fortune_slot_id = v_slot.id;
    UPDATE public.fortune_slots
    SET status = 'failed', body = NULL, body_source = NULL, llm_error_code = NULL,
        run_token = NULL, run_token_expires_at = NULL
    WHERE id = v_slot.id;
    RETURN jsonb_build_object('completed', false, 'reason', 'publish_deadline_passed');
  END IF;

  UPDATE public.fortune_slots
  SET status = 'ready',
      body = CASE WHEN p_body_source = 'llm' THEN btrim(p_body) ELSE p_body END,
      body_source = p_body_source,
      llm_error_code = CASE WHEN p_body_source = 'llm' THEN NULL ELSE p_llm_error_code END,
      run_token = NULL,
      run_token_expires_at = NULL
  WHERE id = v_slot.id
  RETURNING * INTO v_slot;

  -- The body is fixed: the profile copy is no longer needed.
  UPDATE public.fortune_generation_inputs SET profile_snapshot = NULL WHERE fortune_slot_id = v_slot.id;

  IF v_slot.scheduled_publish_at <= p_now THEN
    v_publish := public.otuge_publish_daily_locked(
      v_delivery, v_slot, p_required_notice_version, p_required_fields_version, p_now
    );
  ELSE
    v_publish := jsonb_build_object('published', false, 'reason', 'too_early');
  END IF;

  RETURN jsonb_build_object(
    'completed', true,
    'slot_id', v_slot.id,
    'published', COALESCE((v_publish->>'published')::boolean, false)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.fail_daily_fortune_slot(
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
  SELECT * INTO v_delivery FROM public.user_delivery_states WHERE user_id = p_user_id FOR UPDATE;

  SELECT * INTO v_slot
  FROM public.fortune_slots
  WHERE id = p_slot_id AND user_id = p_user_id AND slot_kind = 'daily'
  FOR UPDATE;

  IF NOT FOUND
     OR v_slot.status <> 'generating'
     OR v_slot.run_token IS DISTINCT FROM p_run_token
     OR v_slot.generation <> p_generation
     OR v_delivery.generation <> p_generation THEN
    RETURN jsonb_build_object('failed', false, 'reason', 'stale_run');
  END IF;

  UPDATE public.fortune_slots
  SET status = 'failed', body = NULL, body_source = NULL, llm_error_code = NULL,
      run_token = NULL, run_token_expires_at = NULL
  WHERE id = v_slot.id;

  UPDATE public.fortune_generation_inputs SET profile_snapshot = NULL WHERE fortune_slot_id = v_slot.id;

  RETURN jsonb_build_object('failed', true, 'slot_id', v_slot.id);
END;
$$;

-- ============================================================================
-- 8. Periodic maintenance (otuge-dispatch batch mode): publish due, discard expired, reserve today
-- ============================================================================

CREATE OR REPLACE FUNCTION public.run_daily_fortune_maintenance(
  p_required_notice_version text,
  p_required_fields_version text,
  p_limit integer DEFAULT 500,
  p_now timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today_jst date := (p_now AT TIME ZONE 'Asia/Tokyo')::date;
  v_user uuid;
  v_published integer := 0;
  v_discarded integer := 0;
  v_reserved integer := 0;
  v_limit integer := GREATEST(COALESCE(p_limit, 500), 1);
BEGIN
  -- 1. Publish ready slots whose time has come (before 22:00 of their day).
  FOR v_user IN
    SELECT fs.user_id
    FROM public.fortune_slots fs
    WHERE fs.slot_kind = 'daily'
      AND fs.status = 'ready'
      AND public.otuge_daily_can_publish(fs, p_now)
    ORDER BY fs.scheduled_publish_at, fs.id
    LIMIT v_limit
  LOOP
    IF (public.publish_daily_fortune_slot(
          v_user, p_required_notice_version, p_required_fields_version, p_now
        )->>'published')::boolean THEN
      v_published := v_published + 1;
    END IF;
  END LOOP;

  -- 2. Discard unpublished daily slots (including ones step 1 just refused for consent) that can no longer be published today. Each user's row is
  --    locked first (same order as the run steps); busy users are handled on the next run.
  FOR v_user IN
    SELECT DISTINCT fs.user_id
    FROM public.fortune_slots fs
    WHERE fs.slot_kind = 'daily'
      AND fs.status <> 'published'
      AND (
        fs.publish_date < v_today_jst
        OR p_now >= public.otuge_daily_publish_deadline(fs.publish_date)
        OR (fs.status = 'scheduled' AND date_trunc('minute', p_now) > fs.scheduled_publish_at - interval '30 minutes')
        OR fs.status = 'failed'
        OR (fs.status = 'generating' AND fs.run_token_expires_at <= p_now)
      )
    LIMIT v_limit
  LOOP
    PERFORM 1 FROM public.user_delivery_states WHERE user_id = v_user FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    WITH gone AS (
      DELETE FROM public.fortune_slots fs
      WHERE fs.user_id = v_user
        AND fs.slot_kind = 'daily'
        AND fs.status <> 'published'
        AND (
          fs.publish_date < v_today_jst
          OR p_now >= public.otuge_daily_publish_deadline(fs.publish_date)
          OR (fs.status = 'scheduled' AND date_trunc('minute', p_now) > fs.scheduled_publish_at - interval '30 minutes')
          OR fs.status = 'failed'
          -- Lease expired: the provider may have received the request. Never resend; drop the day.
          OR (fs.status = 'generating' AND fs.run_token_expires_at <= p_now)
        )
      RETURNING fs.prerendered_image_key
    ), queued AS (
      INSERT INTO public.otuge_storage_deletions (bucket_id, object_key)
      SELECT 'fortune-images', prerendered_image_key FROM gone WHERE prerendered_image_key IS NOT NULL
      ON CONFLICT (bucket_id, object_key) DO NOTHING
    )
    SELECT v_discarded + count(*) INTO v_discarded FROM gone;
  END LOOP;

  -- 3. Reserve today's slot for every active user past the initial success day.
  v_reserved := public.reserve_due_daily_fortune_slots(v_limit, p_now);

  RETURN jsonb_build_object(
    'published', v_published,
    'discarded', v_discarded,
    'reserved', v_reserved
  );
END;
$$;

-- ============================================================================
-- 9. Privileges: service_role only
-- ============================================================================

GRANT SELECT, INSERT, DELETE ON TABLE public.otuge_storage_deletions TO service_role;

REVOKE ALL ON FUNCTION public.otuge_jst_at(date, time) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.otuge_daily_publish_deadline(date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.otuge_daily_can_start(public.fortune_slots, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.otuge_daily_can_publish(public.fortune_slots, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.otuge_pick_daily_publish_at(date, timestamptz, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.otuge_collect_user_garbage(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.collect_fortune_garbage(integer, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_safe_storage_deletions(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ack_storage_deletions(bigint[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reserve_daily_fortune_slot(uuid, timestamptz, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reserve_due_daily_fortune_slots(integer, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_daily_fortune_slot(uuid, text, text, integer, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.otuge_daily_user_is_generatable(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_claimable_daily_fortune_users(text, text, integer, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.daily_fortune_can_generate(uuid, uuid, uuid, bigint, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.otuge_publish_daily_locked(public.user_delivery_states, public.fortune_slots, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.publish_daily_fortune_slot(uuid, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_daily_fortune_slot(uuid, uuid, uuid, bigint, text, text, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_daily_fortune_slot(uuid, uuid, uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.run_daily_fortune_maintenance(text, text, integer, timestamptz) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.otuge_jst_at(date, time) TO service_role;
GRANT EXECUTE ON FUNCTION public.otuge_daily_publish_deadline(date) TO service_role;
GRANT EXECUTE ON FUNCTION public.otuge_daily_can_start(public.fortune_slots, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.otuge_daily_can_publish(public.fortune_slots, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.otuge_pick_daily_publish_at(date, timestamptz, double precision) TO service_role;
GRANT EXECUTE ON FUNCTION public.collect_fortune_garbage(integer, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_safe_storage_deletions(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.ack_storage_deletions(bigint[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_daily_fortune_slot(uuid, timestamptz, double precision) TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_due_daily_fortune_slots(integer, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_daily_fortune_slot(uuid, text, text, integer, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_claimable_daily_fortune_users(text, text, integer, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.daily_fortune_can_generate(uuid, uuid, uuid, bigint, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.publish_daily_fortune_slot(uuid, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_daily_fortune_slot(uuid, uuid, uuid, bigint, text, text, text, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_daily_fortune_slot(uuid, uuid, uuid, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.run_daily_fortune_maintenance(text, text, integer, timestamptz) TO service_role;
-- otuge_collect_user_garbage and otuge_publish_daily_locked need the caller's row lock: they are
-- only called from the functions above (SECURITY DEFINER, owner postgres). Supabase's default
-- privileges grant new functions to service_role, so revoke that explicitly.
REVOKE ALL ON FUNCTION public.otuge_collect_user_garbage(uuid, timestamptz) FROM service_role;
REVOKE ALL ON FUNCTION public.otuge_publish_daily_locked(public.user_delivery_states, public.fortune_slots, text, text, timestamptz) FROM service_role;
REVOKE ALL ON FUNCTION public.otuge_daily_user_is_generatable(uuid, text, text) FROM service_role;
