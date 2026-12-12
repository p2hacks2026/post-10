-- One GVRM validation at a time per upload (POST /avatars/uploads/{id}/finish).
--
-- otuge-api validates the uploaded GVRM (Storage reads, DEFLATE inflation, CRC) before it takes any
-- database lock, so N simultaneous finish requests for the same upload ran N full validations. In a
-- local measurement, 8 parallel finishes of a heavy DEFLATE archive exceeded the worker CPU limit and
-- all 8 failed with 500. A validation now needs a lease, taken atomically under the user's row lock:
--
--   claim_avatar_validation   → claimed (with a fresh token) | in_progress | ready | not_found
--   finish_avatar_upload_leased(token)  → registers the avatar only for the current token holder
--   release_avatar_upload_leased(token) → drops a refused upload (422) only for the current token holder
--   drop_avatar_validation_lease(token) → gives the lease back after an I/O error or a missing file
--
-- The lease expires (otuge-api passes 150 seconds, the Edge Functions request idle timeout: a finish
-- that has not answered by then has already returned 504), so a worker that was killed or lost its
-- connection never blocks the upload for longer. A process whose lease expired and was taken over by a
-- newer request holds a stale token and can neither register nor release the upload. No database
-- transaction stays open during Storage reads: each function is one short transaction.
--
-- The lease row is deleted with its reservation (release, expiry, 24-hour collection, account deletion)
-- through the foreign key. reserve_avatar_upload (0012) is replaced only to skip reservations with an
-- active lease when it releases expired ones. Depends on 0009 and 0012 (not on 0010 or 0011).

CREATE TABLE public.avatar_validation_leases (
  upload_id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  token uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz NOT NULL,
  CONSTRAINT avatar_validation_leases_upload_fk FOREIGN KEY (upload_id, user_id)
    REFERENCES public.avatar_versions (id, user_id) ON DELETE CASCADE
);

ALTER TABLE public.avatar_validation_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.avatar_validation_leases FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.claim_avatar_validation(
  p_user_id uuid,
  p_upload_id uuid,
  p_lease interval DEFAULT interval '150 seconds',
  p_now timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_avatar public.avatar_versions;
  v_lease public.avatar_validation_leases;
  v_token uuid;
BEGIN
  -- Same lock order as reserve_avatar_upload and finish_avatar_upload. Per user: other users never wait.
  INSERT INTO public.user_delivery_states (user_id) VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;
  PERFORM 1 FROM public.user_delivery_states WHERE user_id = p_user_id FOR UPDATE;

  SELECT * INTO v_avatar FROM public.avatar_versions
  WHERE id = p_upload_id AND user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  IF v_avatar.status = 'ready' THEN
    -- Already registered: no validation; the caller re-sends finish_avatar_upload (idempotent).
    RETURN jsonb_build_object('status', 'ready');
  END IF;

  SELECT * INTO v_lease FROM public.avatar_validation_leases WHERE upload_id = p_upload_id;
  IF FOUND AND v_lease.expires_at > p_now THEN
    RETURN jsonb_build_object(
      'status', 'in_progress',
      'retry_after_seconds', GREATEST(1, ceil(extract(epoch FROM (v_lease.expires_at - p_now))))::integer
    );
  END IF;

  v_token := gen_random_uuid();
  INSERT INTO public.avatar_validation_leases (upload_id, user_id, token, expires_at, claimed_at)
  VALUES (p_upload_id, p_user_id, v_token, p_now + p_lease, p_now)
  ON CONFLICT (upload_id) DO UPDATE
    SET token = EXCLUDED.token, expires_at = EXCLUDED.expires_at, claimed_at = EXCLUDED.claimed_at;

  RETURN jsonb_build_object(
    'status', 'claimed',
    'token', v_token,
    'bucket_id', v_avatar.bucket_id,
    'object_key', v_avatar.object_key,
    'byte_size', v_avatar.byte_size
  );
END;
$$;

-- Registers the validated upload if p_token is still the current lease. A lease that expired but was not
-- taken over is still honoured: the file cannot change after upload (no update policy on Storage).
CREATE FUNCTION public.finish_avatar_upload_leased(
  p_user_id uuid,
  p_upload_id uuid,
  p_token uuid,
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
  v_result jsonb;
BEGIN
  INSERT INTO public.user_delivery_states (user_id) VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;
  PERFORM 1 FROM public.user_delivery_states WHERE user_id = p_user_id FOR UPDATE;

  IF NOT EXISTS (SELECT 1 FROM public.avatar_versions WHERE id = p_upload_id AND user_id = p_user_id) THEN
    RETURN jsonb_build_object('status', 'not_found', 'should_dispatch', false);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.avatar_validation_leases
    WHERE upload_id = p_upload_id AND user_id = p_user_id AND token = p_token
  ) THEN
    RETURN jsonb_build_object('status', 'lease_lost', 'should_dispatch', false);
  END IF;

  v_result := public.finish_avatar_upload(
    p_user_id, p_upload_id, p_required_notice_version, p_required_fields_version, p_now
  );
  IF v_result->>'status' = 'invalid_size' THEN
    -- Storage size differs from the reservation: refused like a 422 at validation.
    PERFORM public.release_avatar_upload(p_user_id, p_upload_id);
  END IF;
  DELETE FROM public.avatar_validation_leases WHERE upload_id = p_upload_id;
  RETURN v_result;
END;
$$;

-- Drops a refused upload (422) if p_token is still the current lease. Returns whether it was released.
CREATE FUNCTION public.release_avatar_upload_leased(
  p_user_id uuid,
  p_upload_id uuid,
  p_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM public.user_delivery_states WHERE user_id = p_user_id FOR UPDATE;
  IF NOT EXISTS (
    SELECT 1 FROM public.avatar_validation_leases
    WHERE upload_id = p_upload_id AND user_id = p_user_id AND token = p_token
  ) THEN
    RETURN false;
  END IF;
  -- The lease row goes with the reservation (ON DELETE CASCADE).
  RETURN public.release_avatar_upload(p_user_id, p_upload_id);
END;
$$;

-- Gives the lease back (I/O error, missing file) so the next finish can validate at once.
CREATE FUNCTION public.drop_avatar_validation_lease(
  p_user_id uuid,
  p_upload_id uuid,
  p_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.avatar_validation_leases
  WHERE upload_id = p_upload_id AND user_id = p_user_id AND token = p_token;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted > 0;
END;
$$;

-- Same as 0012, plus: an expired reservation with an active validation lease is not released.
CREATE OR REPLACE FUNCTION public.reserve_avatar_upload(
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

  -- 2. Release expired unfinished reservations and queue their objects (see 0009), except those with an
  -- active validation lease (0013).
  WITH gone AS (
    DELETE FROM public.avatar_versions av
    WHERE av.user_id = p_user_id
      AND av.status = 'uploading'
      AND av.created_at <= p_now - p_pending_ttl
      AND NOT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.user_id = p_user_id AND p.active_avatar_version_id = av.id
      )
      -- 0013: never release a reservation whose file is being validated right now.
      AND NOT EXISTS (
        SELECT 1 FROM public.avatar_validation_leases l
        WHERE l.upload_id = av.id AND l.expires_at > p_now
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

REVOKE ALL ON FUNCTION public.claim_avatar_validation(uuid, uuid, interval, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_avatar_upload_leased(uuid, uuid, uuid, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_avatar_upload_leased(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.drop_avatar_validation_lease(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_avatar_validation(uuid, uuid, interval, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_avatar_upload_leased(uuid, uuid, uuid, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_avatar_upload_leased(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.drop_avatar_validation_lease(uuid, uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.reserve_avatar_upload(uuid, text, bigint, text, integer, interval, timestamptz, integer, interval)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_avatar_upload(uuid, text, bigint, text, integer, interval, timestamptz, integer, interval)
  TO service_role;
