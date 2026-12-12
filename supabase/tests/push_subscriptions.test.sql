-- Web Push subscriptions (0010_push_subscriptions.sql, Issue #9 Phase 1)
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap;
SET LOCAL search_path TO public, extensions;
SELECT plan(64);

\set a '00000000-0000-0000-0000-0000000000f1'
\set b '00000000-0000-0000-0000-0000000000f2'
\set c '00000000-0000-0000-0000-0000000000f3'
\set d '00000000-0000-0000-0000-0000000000f4'
\set e '00000000-0000-0000-0000-0000000000f5'

INSERT INTO auth.users (id) VALUES (:'a'), (:'b'), (:'c'), (:'d'), (:'e');

-- Syntactically valid keys (the API checks they are real P-256 points before calling).
CREATE FUNCTION pg_temp.k(p_char text) RETURNS text LANGUAGE sql AS $$ SELECT 'B' || repeat(p_char, 86) $$;
CREATE FUNCTION pg_temp.s(p_char text) RETURNS text LANGUAGE sql AS $$ SELECT repeat(p_char, 21) || 'A' $$;
CREATE FUNCTION pg_temp.reg(p_user uuid, p_endpoint text, p_key text DEFAULT 'A', p_max integer DEFAULT 3)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT register_push_subscription(p_user, p_endpoint, pg_temp.k(p_key), pg_temp.s(p_key), NULL, p_max)
$$;
CREATE FUNCTION pg_temp.reg_default(p_user uuid, p_endpoint text)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT register_push_subscription(p_user, p_endpoint, pg_temp.k('A'), pg_temp.s('A'))
$$;

-- 1. Shape, RLS and privileges ------------------------------------------------------------------
SELECT has_table('public', 'push_subscriptions', 'push_subscriptions exists');
SELECT columns_are('public', 'push_subscriptions',
  ARRAY['id', 'user_id', 'endpoint', 'p256dh', 'auth', 'expiration_time', 'created_at', 'updated_at'],
  'Only the columns Web Push needs (no user agent, IP or device name)');
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.push_subscriptions'::regclass), 'RLS is enabled');
SELECT is((SELECT count(*)::int FROM pg_policies WHERE tablename = 'push_subscriptions'), 0, 'No policy: clients get nothing');
SELECT table_privs_are('public', 'push_subscriptions', 'anon', ARRAY[]::text[], 'anon has no table privilege');
SELECT table_privs_are('public', 'push_subscriptions', 'authenticated', ARRAY[]::text[], 'authenticated has no table privilege');
SELECT ok(has_table_privilege('service_role', 'public.push_subscriptions', 'SELECT, INSERT, UPDATE, DELETE'), 'service_role can manage rows');
SELECT ok(NOT has_function_privilege('anon', 'public.register_push_subscription(uuid, text, text, text, timestamptz, integer)', 'EXECUTE'), 'anon cannot register');
SELECT ok(NOT has_function_privilege('authenticated', 'public.register_push_subscription(uuid, text, text, text, timestamptz, integer)', 'EXECUTE'), 'authenticated cannot register');
SELECT ok(has_function_privilege('service_role', 'public.register_push_subscription(uuid, text, text, text, timestamptz, integer)', 'EXECUTE'), 'service_role can register');
SELECT col_is_unique('public', 'push_subscriptions', 'endpoint', 'endpoint is unique');
SELECT has_index('public', 'push_subscriptions', 'push_subscriptions_user_id_idx', 'user lookup index');

-- 2. Register, repeat, several devices, conflict ----------------------------------------------------
SELECT pg_temp.reg(:'a', 'https://fcm.googleapis.com/fcm/send/a-phone') AS first \gset
SELECT is(:'first'::jsonb ->> 'status', 'registered', 'New endpoint is registered');
SELECT is(:'first'::jsonb -> 'created', 'true'::jsonb, 'First registration creates a row');
SELECT is((SELECT user_id FROM push_subscriptions WHERE endpoint = 'https://fcm.googleapis.com/fcm/send/a-phone'), :'a'::uuid, 'Row belongs to the caller');

SELECT pg_temp.reg(:'a', 'https://fcm.googleapis.com/fcm/send/a-phone', 'Q') AS again \gset
SELECT is(:'again'::jsonb ->> 'subscription_id', :'first'::jsonb ->> 'subscription_id', 'Same user, same endpoint: same id');
SELECT is(:'again'::jsonb -> 'created', 'false'::jsonb, 'Repeat registration updates instead of inserting');
SELECT is((SELECT p256dh FROM push_subscriptions WHERE endpoint = 'https://fcm.googleapis.com/fcm/send/a-phone'), pg_temp.k('Q'), 'Repeat registration refreshes the keys');
SELECT is((SELECT count(*)::int FROM push_subscriptions WHERE user_id = :'a'), 1, 'Still one row');

SELECT pg_temp.reg(:'a', 'https://web.push.apple.com/a-ipad') AS second \gset
SELECT isnt(:'second'::jsonb ->> 'subscription_id', :'first'::jsonb ->> 'subscription_id', 'Second device gets its own id');
SELECT is((SELECT count(*)::int FROM push_subscriptions WHERE user_id = :'a'), 2, 'Two devices for one user');

SELECT is(pg_temp.reg(:'b', 'https://fcm.googleapis.com/fcm/send/a-phone', 'g'),
  '{"status": "conflict", "subscription_id": null}'::jsonb, 'Another user cannot take over an endpoint');
SELECT is((SELECT user_id FROM push_subscriptions WHERE endpoint = 'https://fcm.googleapis.com/fcm/send/a-phone'), :'a'::uuid, 'Owner unchanged after conflict');
SELECT is((SELECT p256dh FROM push_subscriptions WHERE endpoint = 'https://fcm.googleapis.com/fcm/send/a-phone'), pg_temp.k('Q'), 'Keys unchanged after conflict');

-- 3. Owner and endpoint are immutable; formats are enforced ------------------------------------------
SELECT throws_ok($$UPDATE push_subscriptions SET user_id = '00000000-0000-0000-0000-0000000000f2'
  WHERE endpoint = 'https://fcm.googleapis.com/fcm/send/a-phone'$$, '42501', NULL, 'user_id cannot be changed');
SELECT throws_ok($$UPDATE push_subscriptions SET endpoint = 'https://fcm.googleapis.com/fcm/send/other'
  WHERE endpoint = 'https://fcm.googleapis.com/fcm/send/a-phone'$$, '42501', NULL, 'endpoint cannot be changed');
SELECT throws_ok($$SELECT pg_temp.reg('00000000-0000-0000-0000-0000000000f3', 'http://fcm.googleapis.com/fcm/send/x')$$,
  '23514', NULL, 'Plain HTTP endpoint refused by the table');
SELECT throws_ok($$SELECT register_push_subscription('00000000-0000-0000-0000-0000000000f3',
  'https://fcm.googleapis.com/fcm/send/x', 'AAAA', 'AAAAAAAAAAAAAAAAAAAAAA')$$, '23514', NULL, 'Short p256dh refused');
SELECT throws_ok($$SELECT register_push_subscription('00000000-0000-0000-0000-0000000000f3',
  'https://fcm.googleapis.com/fcm/send/x', 'B' || repeat('A', 86), 'AAAAAAAAAAAAAAAAAAAAAB')$$, '23514', NULL, 'Non-canonical auth refused');
SELECT throws_ok($$SELECT register_push_subscription('00000000-0000-0000-0000-0000000000f3',
  'https://fcm.googleapis.com/fcm/send/' || repeat('x', 2048), 'B' || repeat('A', 86), 'AAAAAAAAAAAAAAAAAAAAAA')$$,
  '23514', NULL, 'Endpoint longer than 2048 characters refused');
SELECT throws_ok($$SELECT register_push_subscription(NULL, 'https://fcm.googleapis.com/fcm/send/x', 'a', 'b')$$,
  '22004', NULL, 'User is required');

-- 4. Per-user limit drops the least recently registered rows ------------------------------------------
SELECT pg_temp.reg(:'c', 'https://fcm.googleapis.com/fcm/send/c-' || n, 'A', 3) FROM generate_series(1, 3) n;
-- Refreshing c-1 makes it the most recent, so c-2 is the oldest when c-4 arrives.
SELECT pg_temp.reg(:'c', 'https://fcm.googleapis.com/fcm/send/c-1', 'w', 3);
SELECT is((pg_temp.reg(:'c', 'https://fcm.googleapis.com/fcm/send/c-4', 'A', 3)) -> 'evicted', '1'::jsonb, 'One row dropped at the limit');
SELECT is((SELECT array_agg(endpoint ORDER BY endpoint) FROM push_subscriptions WHERE user_id = :'c'),
  ARRAY['https://fcm.googleapis.com/fcm/send/c-1', 'https://fcm.googleapis.com/fcm/send/c-3', 'https://fcm.googleapis.com/fcm/send/c-4'],
  'The least recently registered device was dropped');
SELECT is((SELECT count(*)::int FROM push_subscriptions WHERE user_id = :'a'), 2, 'Other users are not affected by the limit');
SELECT is((pg_temp.reg(:'c', 'https://fcm.googleapis.com/fcm/send/c-4', 'g', 3)) -> 'evicted', '0'::jsonb, 'Refreshing an existing row never drops another');

-- 4b. The default limit is 3, and a time tie still drops a determined row ---------------------------
SELECT pg_temp.reg_default(:'d', 'https://web.push.apple.com/d-' || n) FROM generate_series(1, 3) n;
SELECT is((SELECT count(*)::int FROM push_subscriptions WHERE user_id = :'d'), 3, 'Three devices fit under the default limit');
-- Make every existing row look registered at the same instant.
UPDATE push_subscriptions SET created_at = '2026-12-12 00:00:00+00', updated_at = '2026-12-12 00:00:00+00'
WHERE user_id = :'d';
SELECT (SELECT min(id::text) FROM push_subscriptions WHERE user_id = :'d') AS d_min \gset
SELECT pg_temp.reg_default(:'d', 'https://web.push.apple.com/d-4') AS d4 \gset
SELECT is(:'d4'::jsonb -> 'evicted', '1'::jsonb, 'The 4th device drops exactly one row (default limit 3)');
SELECT is((SELECT count(*)::int FROM push_subscriptions WHERE user_id = :'d'), 3, 'Still three devices');
SELECT ok(EXISTS (SELECT 1 FROM push_subscriptions WHERE id = (:'d4'::jsonb ->> 'subscription_id')::uuid), 'The new device is kept on a time tie');
SELECT ok(NOT EXISTS (SELECT 1 FROM push_subscriptions WHERE id = :'d_min'::uuid), 'On a tie the row with the smallest id is dropped (deterministic)');
SELECT is((pg_temp.reg_default(:'d', 'https://web.push.apple.com/d-4')) -> 'evicted', '0'::jsonb, 'Re-registering an existing device drops nothing');
SELECT is((SELECT count(*)::int FROM push_subscriptions WHERE user_id = :'d'), 3, 'Re-registration keeps three devices');

-- 4c. Registration rate limit: 10 per 60 s, refused attempts not recorded, old rows purged -----------
SELECT has_table('public', 'push_registration_attempts', 'push_registration_attempts exists');
SELECT columns_are('public', 'push_registration_attempts', ARRAY['id', 'user_id', 'created_at'],
  'Rate-limit rows hold the user and the time only');
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.push_registration_attempts'::regclass), 'RLS is enabled on attempts');
SELECT table_privs_are('public', 'push_registration_attempts', 'authenticated', ARRAY[]::text[], 'authenticated has no privilege on attempts');
SELECT table_privs_are('public', 'push_registration_attempts', 'anon', ARRAY[]::text[], 'anon has no privilege on attempts');
SELECT ok(NOT has_function_privilege('authenticated', 'public.consume_push_registration_attempt(uuid, integer, interval)', 'EXECUTE'), 'authenticated cannot consume attempts');
SELECT is((SELECT count(*)::int FROM generate_series(1, 10) n
  WHERE (consume_push_registration_attempt(:'e') ->> 'allowed')::boolean), 10, 'Ten attempts in the window are allowed');
SELECT consume_push_registration_attempt(:'e') AS e11 \gset
SELECT is(:'e11'::jsonb -> 'allowed', 'false'::jsonb, 'The 11th attempt in 60 s is refused');
SELECT ok((:'e11'::jsonb ->> 'retry_after_seconds')::int BETWEEN 1 AND 60, 'Retry-After is between 1 and 60 seconds');
SELECT is((SELECT count(*)::int FROM push_registration_attempts WHERE user_id = :'e'), 10, 'A refused attempt is not recorded');
SELECT is(consume_push_registration_attempt(:'d') -> 'allowed', 'true'::jsonb, 'Another user is not limited');
UPDATE push_registration_attempts SET created_at = created_at - interval '61 seconds' WHERE user_id = :'e';
SELECT is(consume_push_registration_attempt(:'e') -> 'allowed', 'true'::jsonb, 'Allowed again after the window');
SELECT is((SELECT count(*)::int FROM push_registration_attempts WHERE user_id = :'e'), 1, 'Rows older than the window are purged');
SELECT is((SELECT (consume_push_registration_attempt(:'e', 2, interval '1 hour')) -> 'allowed'), 'true'::jsonb, 'Custom limit: 2nd allowed');
SELECT is((SELECT (consume_push_registration_attempt(:'e', 2, interval '1 hour')) -> 'allowed'), 'false'::jsonb, 'Custom limit: 3rd refused');

-- 5. Clients cannot reach the table even with a valid JWT -------------------------------------------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'a', 'role', 'authenticated')::text, true);
SELECT throws_ok($$SELECT * FROM push_subscriptions$$, '42501', NULL, 'Owner cannot read rows directly');
SELECT throws_ok($$DELETE FROM push_subscriptions$$, '42501', NULL, 'Owner cannot delete rows directly');
SELECT throws_ok($$SELECT register_push_subscription('00000000-0000-0000-0000-0000000000f1',
  'https://fcm.googleapis.com/fcm/send/direct', 'B' || repeat('A', 86), 'AAAAAAAAAAAAAAAAAAAAAA')$$, '42501', NULL,
  'Owner cannot call the registration function directly');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT throws_ok($$SELECT * FROM push_subscriptions$$, '42501', NULL, 'anon cannot read rows');
SELECT throws_ok($$SELECT consume_push_registration_attempt('00000000-0000-0000-0000-0000000000f1')$$, '42501', NULL,
  'anon cannot consume attempts');
RESET ROLE;

-- 6. Deleting the user deletes the subscriptions -----------------------------------------------------
DELETE FROM auth.users WHERE id = :'a';
SELECT is((SELECT count(*)::int FROM push_subscriptions WHERE user_id = :'a'), 0, 'Subscriptions are removed with the user');
DELETE FROM auth.users WHERE id = :'e';
SELECT is((SELECT count(*)::int FROM push_registration_attempts WHERE user_id = :'e'), 0, 'Rate-limit rows are removed with the user');

SELECT * FROM finish();
ROLLBACK;
