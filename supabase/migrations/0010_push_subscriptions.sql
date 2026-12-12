-- Web Push subscriptions, Phase 1 (Issue #9). One row per browser/device subscription.
--
-- Only otuge-api (service_role) reads or writes this table. Clients register, check and remove their
-- own subscriptions through otuge-api, never through the Data API: RLS is on with no policy, and
-- anon/authenticated hold no privilege on the table or the function.
--
-- Stored data is the minimum the Web Push protocol needs (endpoint URL, the browser's P-256 public key
-- and auth secret, optional expiration). No user agent, IP address, device name or notification copy.
--
-- Rules enforced here (otuge-api validates the push service host and key formats before calling):
--  * endpoint is unique across all users. Registering an endpoint that belongs to another user never
--    moves it ("conflict"); the browser must create a new subscription instead.
--  * a repeated registration by the same user updates the keys/expiration and keeps the same id.
--  * user_id and endpoint never change after insert (trigger), so no update can transfer a row.
--  * at most p_max_per_user rows per user (3, PO decision 2026-12-12): registering a new endpoint
--    beyond the limit drops that user's least recently registered/refreshed rows (stale browsers
--    leave rows behind when they reinstall). A refresh of an existing row never drops anything.
--    Ties are broken by id, so the dropped row is always determined.
--  * deleting the auth user deletes the rows (ON DELETE CASCADE).
--
-- Registration rate limit (consume_push_registration_attempt): at most p_max_attempts registration
-- requests per user in p_window (10 per 60 s). Counted in the DB under a per-user lock, so it holds
-- across concurrent requests and Edge Runtime instances. Only allowed attempts are recorded, and each
-- call deletes that user's rows older than the window, so a user never has more than p_max_attempts
-- rows. push_registration_attempts holds the user and the time only.
-- No existing table, function or row changes. 0001-0009 are not edited.

CREATE TABLE public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  endpoint text NOT NULL,
  -- base64url without padding: 65-byte uncompressed P-256 point / 16-byte auth secret.
  p256dh text NOT NULL,
  auth text NOT NULL,
  expiration_time timestamptz,
  -- clock_timestamp(), not now(): the per-user limit drops the least recently registered row, and
  -- several registrations inside one transaction must still have a strict order.
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT push_subscriptions_endpoint_key UNIQUE (endpoint),
  CONSTRAINT push_subscriptions_endpoint_format
    CHECK (char_length(endpoint) BETWEEN 9 AND 2048 AND endpoint LIKE 'https://%'),
  CONSTRAINT push_subscriptions_p256dh_format CHECK (p256dh ~ '^B[A-Za-z0-9_-]{86}$'),
  CONSTRAINT push_subscriptions_auth_format CHECK (auth ~ '^[A-Za-z0-9_-]{21}[AQgw]$')
);

COMMENT ON TABLE public.push_subscriptions IS
  'Web Push subscriptions per browser/device (Issue #9). service_role only; written through otuge-api.';

CREATE INDEX push_subscriptions_user_id_idx
  ON public.push_subscriptions (user_id, updated_at);

-- No set_updated_at trigger (it uses now()); register_push_subscription sets updated_at itself.

CREATE FUNCTION public.push_subscriptions_enforce_owner()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.endpoint IS DISTINCT FROM OLD.endpoint THEN
    RAISE EXCEPTION 'push subscription owner and endpoint are immutable'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER push_subscriptions_enforce_owner
  BEFORE UPDATE ON public.push_subscriptions
  FOR EACH ROW
  EXECUTE FUNCTION public.push_subscriptions_enforce_owner();

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
-- No policy: anon and authenticated see and change nothing even if a grant is added by mistake.
REVOKE ALL ON TABLE public.push_subscriptions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_subscriptions TO service_role;

-- Registers (or refreshes) one subscription for p_user_id.
-- Returns {"status": "registered", "subscription_id": uuid, "created": bool, "evicted": int}
--      or {"status": "conflict", "subscription_id": null} when the endpoint belongs to another user.
CREATE FUNCTION public.register_push_subscription(
  p_user_id uuid,
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_expiration_time timestamptz DEFAULT NULL,
  p_max_per_user integer DEFAULT 3
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_created boolean;
  v_evicted integer := 0;
BEGIN
  IF p_user_id IS NULL OR p_endpoint IS NULL OR p_p256dh IS NULL OR p_auth IS NULL THEN
    RAISE EXCEPTION 'user, endpoint and keys are required' USING ERRCODE = '22004';
  END IF;
  IF p_max_per_user IS NULL OR p_max_per_user < 1 THEN
    RAISE EXCEPTION 'p_max_per_user must be positive' USING ERRCODE = '22023';
  END IF;

  -- Serialise one user's registrations so the per-user limit holds under concurrent requests.
  PERFORM pg_advisory_xact_lock(hashtextextended('otuge.push_subscriptions:' || p_user_id::text, 0));

  -- xmax = 0 tells an insert from an update. The WHERE clause makes another user's endpoint a no-op.
  INSERT INTO public.push_subscriptions AS ps (user_id, endpoint, p256dh, auth, expiration_time)
  VALUES (p_user_id, p_endpoint, p_p256dh, p_auth, p_expiration_time)
  ON CONFLICT (endpoint) DO UPDATE
    SET p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth,
        expiration_time = EXCLUDED.expiration_time,
        updated_at = clock_timestamp()
    WHERE ps.user_id = EXCLUDED.user_id
  RETURNING ps.id, (ps.xmax = 0) INTO v_id, v_created;

  IF v_id IS NULL THEN
    RETURN jsonb_build_object('status', 'conflict', 'subscription_id', NULL);
  END IF;

  IF v_created THEN
    WITH ranked AS (
      -- The row just inserted always ranks first, so it is never the one dropped even on a time tie.
      SELECT id, row_number() OVER (
        ORDER BY (id = v_id) DESC, updated_at DESC, created_at DESC, id DESC
      ) AS rn
      FROM public.push_subscriptions
      WHERE user_id = p_user_id
    ), dropped AS (
      DELETE FROM public.push_subscriptions ps
      USING ranked
      WHERE ps.id = ranked.id AND ranked.rn > p_max_per_user AND ps.id <> v_id
      RETURNING 1
    )
    SELECT count(*) INTO v_evicted FROM dropped;
  END IF;

  RETURN jsonb_build_object(
    'status', 'registered',
    'subscription_id', v_id,
    'created', v_created,
    'evicted', v_evicted
  );
END;
$$;

REVOKE ALL ON FUNCTION public.push_subscriptions_enforce_owner() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.register_push_subscription(uuid, text, text, text, timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_push_subscription(uuid, text, text, text, timestamptz, integer)
  TO service_role;

-- ============================================================================
-- Registration rate limit
-- ============================================================================

CREATE TABLE public.push_registration_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

COMMENT ON TABLE public.push_registration_attempts IS
  'POST /push/subscriptions attempts in the current window, for the per-user rate limit. service_role only.';

CREATE INDEX push_registration_attempts_user_created_idx
  ON public.push_registration_attempts (user_id, created_at);

ALTER TABLE public.push_registration_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.push_registration_attempts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.push_registration_attempts TO service_role;

-- Returns {"allowed": true, "retry_after_seconds": 0}
--      or {"allowed": false, "retry_after_seconds": n} (n >= 1: when the oldest counted attempt leaves
--      the window). A refused attempt is not recorded, so retrying while limited does not extend it.
CREATE FUNCTION public.consume_push_registration_attempt(
  p_user_id uuid,
  p_max_attempts integer DEFAULT 10,
  p_window interval DEFAULT interval '60 seconds'
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz;
  v_count integer;
  v_oldest timestamptz;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user is required' USING ERRCODE = '22004';
  END IF;
  IF p_max_attempts IS NULL OR p_max_attempts < 1 OR p_window IS NULL OR p_window <= interval '0' THEN
    RAISE EXCEPTION 'limit and window must be positive' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('otuge.push_registration_attempts:' || p_user_id::text, 0));
  v_now := clock_timestamp();

  DELETE FROM public.push_registration_attempts
  WHERE user_id = p_user_id AND created_at <= v_now - p_window;

  SELECT count(*), min(created_at) INTO v_count, v_oldest
  FROM public.push_registration_attempts
  WHERE user_id = p_user_id;

  IF v_count >= p_max_attempts THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'retry_after_seconds',
      GREATEST(1, ceil(extract(epoch FROM (v_oldest + p_window - v_now)))::integer)
    );
  END IF;

  INSERT INTO public.push_registration_attempts (user_id, created_at) VALUES (p_user_id, v_now);
  RETURN jsonb_build_object('allowed', true, 'retry_after_seconds', 0);
END;
$$;

REVOKE ALL ON FUNCTION public.consume_push_registration_attempt(uuid, integer, interval)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_push_registration_attempt(uuid, integer, interval)
  TO service_role;
