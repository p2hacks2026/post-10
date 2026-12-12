-- New avatar upload reservations: at most 20 per user in the last hour (abuse / load protection).
--
-- 0009 limits unfinished reservations to 2, but a reservation refused at finish (422) is released at
-- once, so a client could loop "reserve → upload up to 50 MiB → finish (full GVRM validation) → 422"
-- as fast as its connection allows. Every validation needs a new reservation (a success makes it
-- ready, a refusal releases it), so counting new reservations bounds uploads and validations alike,
-- before any file is sent.
--
-- avatar_upload_attempts keeps one row per reservation actually created: the user and the time only
-- (no request key, file name, size or object key). It is kept when the reservation is released or
-- registered, deleted with the auth user (ON DELETE CASCADE), and rows older than 24 hours are purged
-- by collect_fortune_garbage. reserve_avatar_upload is replaced (two new arguments with defaults, so a
-- caller written for 0009 keeps working) and, under the same user lock as before:
--   1. returns the existing row for a repeated requestKey (never counted);
--   2. releases expired unfinished reservations (0009);
--   3. refuses when 2 unfinished reservations remain ("limit_reached", not counted);
--   4. refuses when p_max_attempts reservations were created in the last p_attempt_window
--      ("attempt_limit", not counted);
--   5. otherwise inserts the reservation and records one attempt.
-- Depends on 0009 only (not on 0010 or 0011).

CREATE TABLE public.avatar_upload_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX avatar_upload_attempts_user_created_idx
  ON public.avatar_upload_attempts (user_id, created_at);
CREATE INDEX avatar_upload_attempts_created_idx
  ON public.avatar_upload_attempts (created_at);

ALTER TABLE public.avatar_upload_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.avatar_upload_attempts FROM PUBLIC, anon, authenticated;

DROP FUNCTION public.reserve_avatar_upload(uuid, text, bigint, text, integer, interval, timestamptz);

CREATE FUNCTION public.reserve_avatar_upload(
  p_user_id uuid,
  p_request_key text,
  p_byte_size bigint,
  p_media_type text,
  p_max_pending integer DEFAULT 2,
  p_pending_ttl interval DEFAULT interval '30 minutes',
  p_now timestamptz DEFAULT now(),
  p_max_attempts integer DEFAULT 20,
  p_attempt_window interval DEFAULT interval '1 hour'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing public.avatar_versions;
  v_pending integer;
  v_oldest timestamptz;
  v_released integer;
  v_attempts integer;
  v_first_attempt timestamptz;
  v_id uuid;
  v_key text;
BEGIN
  -- Same lock order as finish_avatar_upload: delivery state first, then avatar rows.
  INSERT INTO public.user_delivery_states (user_id) VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;
  PERFORM 1 FROM public.user_delivery_states WHERE user_id = p_user_id FOR UPDATE;

  -- 1. A retry with the same requestKey resumes the same reservation (or returns the registered one).
  SELECT * INTO v_existing FROM public.avatar_versions
  WHERE user_id = p_user_id AND request_key = p_request_key;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'existing',
      'upload_id', v_existing.id,
      'object_key', v_existing.object_key
    );
  END IF;

  -- 2. Release expired unfinished reservations and queue their objects (see 0009).
  WITH gone AS (
    DELETE FROM public.avatar_versions av
    WHERE av.user_id = p_user_id
      AND av.status = 'uploading'
      AND av.created_at <= p_now - p_pending_ttl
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
  SELECT count(*) INTO v_released FROM gone;

  -- 3. Unfinished reservations (0009).
  SELECT count(*), min(created_at) INTO v_pending, v_oldest
  FROM public.avatar_versions
  WHERE user_id = p_user_id AND status = 'uploading';

  IF v_pending >= GREATEST(COALESCE(p_max_pending, 2), 1) THEN
    RETURN jsonb_build_object(
      'status', 'limit_reached',
      'pending', v_pending,
      'released', v_released,
      'retry_after_seconds', GREATEST(1, ceil(extract(epoch FROM (v_oldest + p_pending_ttl - p_now))))::integer
    );
  END IF;

  -- 4. New reservations in the last window. An attempt exactly p_attempt_window old no longer counts.
  -- No upper bound on created_at: p_now defaults to now() (transaction start), so a request that waited
  -- for the lock can be "older" than the attempt the previous holder just recorded; that one counts too.
  SELECT count(*), min(created_at) INTO v_attempts, v_first_attempt
  FROM public.avatar_upload_attempts
  WHERE user_id = p_user_id
    AND created_at > p_now - p_attempt_window;

  IF v_attempts >= GREATEST(COALESCE(p_max_attempts, 20), 1) THEN
    RETURN jsonb_build_object(
      'status', 'attempt_limit',
      'attempts', v_attempts,
      'released', v_released,
      -- When the oldest counted attempt leaves the window.
      'retry_after_seconds', GREATEST(1, ceil(extract(epoch FROM (v_first_attempt + p_attempt_window - p_now))))::integer
    );
  END IF;

  -- 5. Reserve and record the attempt (user and time only).
  v_id := gen_random_uuid();
  v_key := p_user_id::text || '/' || v_id::text || '.gvrm';
  INSERT INTO public.avatar_versions (
    id, user_id, bucket_id, object_key, byte_size, media_type, request_key, status, created_at, updated_at
  ) VALUES (
    v_id, p_user_id, 'avatars', v_key, p_byte_size, p_media_type, p_request_key, 'uploading', p_now, p_now
  );
  INSERT INTO public.avatar_upload_attempts (user_id, created_at) VALUES (p_user_id, p_now);

  RETURN jsonb_build_object(
    'status', 'reserved',
    'upload_id', v_id,
    'object_key', v_key,
    'released', v_released,
    'attempts', v_attempts + 1
  );
END;
$$;

-- Drops attempt records no window can use any more (the API uses 1 hour; 24 hours leaves room).
CREATE FUNCTION public.otuge_purge_avatar_upload_attempts(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.avatar_upload_attempts WHERE created_at < p_now - interval '24 hours';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

-- Same as 0009, plus the purge of old attempt records.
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
  PERFORM public.otuge_queue_orphan_avatar_objects(p_limit, p_now);
  PERFORM public.otuge_purge_avatar_upload_attempts(p_now);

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

REVOKE ALL ON FUNCTION public.reserve_avatar_upload(uuid, text, bigint, text, integer, interval, timestamptz, integer, interval)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_avatar_upload(uuid, text, bigint, text, integer, interval, timestamptz, integer, interval)
  TO service_role;
REVOKE ALL ON FUNCTION public.otuge_purge_avatar_upload_attempts(timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.collect_fortune_garbage(integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.collect_fortune_garbage(integer, timestamptz) TO service_role;
