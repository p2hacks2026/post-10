-- Avatar upload reservations: at most a few unfinished uploads per user (abuse / Storage protection).
--
-- POST /avatars/uploads used to insert a new "uploading" row for every new client requestKey, so one
-- account could reserve (and fill with up to 50 MiB each) any number of objects until the 24-hour
-- garbage collection. Reservations now go through reserve_avatar_upload, which, under the user's
-- delivery-state row lock (the same lock finish_avatar_upload and every run step take):
--   1. returns the existing row for a repeated requestKey (a retry is never counted twice);
--   2. releases this user's unfinished reservations older than p_pending_ttl, queueing their Storage
--      objects (uploaded or not) in otuge_storage_deletions, so an abandoned attempt cannot block the
--      user until the 24-hour collection and leaves no unqueued file behind;
--   3. refuses a new reservation when p_max_pending unfinished ones remain ("limit_reached");
--   4. otherwise inserts the reservation.
-- Ready (registered) avatars never count. release_avatar_upload drops one unfinished reservation
-- after its file was refused at finish (invalid GVRM / size mismatch), so a failed attempt frees its
-- place at once.
--
-- Safety net (otuge_queue_orphan_avatar_objects, run by collect_fortune_garbage every minute): an
-- avatars object older than one hour that no avatar_versions row refers to is queued for deletion.
-- Rows are always created before their upload, so such an object is never in use. With the Storage
-- version used locally (storage-api v1.106.5) an upload that finishes after its reservation was
-- released is refused at commit (the insert policy is checked again inside the commit transaction,
-- under the same per-object lock as deletes), so this should find nothing; it covers Storage versions
-- or paths that behave differently, and objects left after an auth user is deleted (the rows cascade,
-- the objects do not). No table or existing row changes; collect_fortune_garbage keeps its signature
-- and return value.

CREATE FUNCTION public.reserve_avatar_upload(
  p_user_id uuid,
  p_request_key text,
  p_byte_size bigint,
  p_media_type text,
  p_max_pending integer DEFAULT 2,
  p_pending_ttl interval DEFAULT interval '30 minutes',
  p_now timestamptz DEFAULT now()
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

  -- 2. Release expired unfinished reservations. An uploading row is never the active avatar (enforced
  -- by enforce_profile_active_avatar_ready) and never referenced by a slot or an input, so dropping it
  -- cannot touch a registered avatar or a published fortune. The object key is queued whether or not a
  -- file was uploaded; list_safe_storage_deletions deletes only keys no row refers to.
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

  -- 3. Count what is still unfinished.
  SELECT count(*), min(created_at) INTO v_pending, v_oldest
  FROM public.avatar_versions
  WHERE user_id = p_user_id AND status = 'uploading';

  IF v_pending >= GREATEST(COALESCE(p_max_pending, 2), 1) THEN
    RETURN jsonb_build_object(
      'status', 'limit_reached',
      'pending', v_pending,
      'released', v_released,
      -- When the oldest unfinished reservation expires (it is released on the next reservation).
      'retry_after_seconds', GREATEST(1, ceil(extract(epoch FROM (v_oldest + p_pending_ttl - p_now))))::integer
    );
  END IF;

  -- 4. Reserve.
  v_id := gen_random_uuid();
  v_key := p_user_id::text || '/' || v_id::text || '.gvrm';
  INSERT INTO public.avatar_versions (
    id, user_id, bucket_id, object_key, byte_size, media_type, request_key, status, created_at, updated_at
  ) VALUES (
    v_id, p_user_id, 'avatars', v_key, p_byte_size, p_media_type, p_request_key, 'uploading', p_now, p_now
  );

  RETURN jsonb_build_object(
    'status', 'reserved',
    'upload_id', v_id,
    'object_key', v_key,
    'released', v_released
  );
END;
$$;

-- Drops one unfinished reservation whose file was refused at finish, and queues its object for
-- deletion. A registered (ready) avatar is never touched. Returns whether a row was released.
CREATE FUNCTION public.release_avatar_upload(
  p_user_id uuid,
  p_upload_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_released integer;
BEGIN
  PERFORM 1 FROM public.user_delivery_states WHERE user_id = p_user_id FOR UPDATE;

  WITH gone AS (
    DELETE FROM public.avatar_versions av
    WHERE av.id = p_upload_id
      AND av.user_id = p_user_id
      AND av.status = 'uploading'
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

  RETURN v_released > 0;
END;
$$;

-- Queues avatars objects that no row refers to (see header). Called with the collection run only.
CREATE FUNCTION public.otuge_queue_orphan_avatar_objects(
  p_limit integer DEFAULT 100,
  p_now timestamptz DEFAULT now()
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_queued integer;
BEGIN
  WITH orphan AS (
    SELECT o.bucket_id, o.name
    FROM storage.objects o
    WHERE o.bucket_id = 'avatars'
      AND o.created_at < p_now - interval '1 hour'
      AND NOT EXISTS (
        SELECT 1 FROM public.avatar_versions av
        WHERE av.bucket_id = o.bucket_id AND av.object_key = o.name
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.otuge_storage_deletions q
        WHERE q.bucket_id = o.bucket_id AND q.object_key = o.name
      )
    ORDER BY o.created_at
    LIMIT GREATEST(COALESCE(p_limit, 100), 1)
  ), queued AS (
    INSERT INTO public.otuge_storage_deletions (bucket_id, object_key)
    SELECT bucket_id, name FROM orphan
    ON CONFLICT (bucket_id, object_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_queued FROM queued;
  RETURN v_queued;
END;
$$;

-- Same as 0007, plus the orphan safety net before the per-user collection.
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

REVOKE ALL ON FUNCTION public.otuge_queue_orphan_avatar_objects(integer, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.collect_fortune_garbage(integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.collect_fortune_garbage(integer, timestamptz) TO service_role;

REVOKE ALL ON FUNCTION public.reserve_avatar_upload(uuid, text, bigint, text, integer, interval, timestamptz)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_avatar_upload(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_avatar_upload(uuid, text, bigint, text, integer, interval, timestamptz)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.release_avatar_upload(uuid, uuid) TO service_role;
