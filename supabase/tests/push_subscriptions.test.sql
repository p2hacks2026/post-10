-- Web Push subscriptions (0010_push_subscriptions.sql, Issue #9 Phase 1)
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap;
SET LOCAL search_path TO public, extensions;
SELECT plan(40);

\set a '00000000-0000-0000-0000-0000000000f1'
\set b '00000000-0000-0000-0000-0000000000f2'
\set c '00000000-0000-0000-0000-0000000000f3'

INSERT INTO auth.users (id) VALUES (:'a'), (:'b'), (:'c');

-- Syntactically valid keys (the API checks they are real P-256 points before calling).
CREATE FUNCTION pg_temp.k(p_char text) RETURNS text LANGUAGE sql AS $$ SELECT 'B' || repeat(p_char, 86) $$;
CREATE FUNCTION pg_temp.s(p_char text) RETURNS text LANGUAGE sql AS $$ SELECT repeat(p_char, 21) || 'A' $$;
CREATE FUNCTION pg_temp.reg(p_user uuid, p_endpoint text, p_key text DEFAULT 'A', p_max integer DEFAULT 5)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT register_push_subscription(p_user, p_endpoint, pg_temp.k(p_key), pg_temp.s(p_key), NULL, p_max)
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
RESET ROLE;

-- 6. Deleting the user deletes the subscriptions -----------------------------------------------------
DELETE FROM auth.users WHERE id = :'a';
SELECT is((SELECT count(*)::int FROM push_subscriptions WHERE user_id = :'a'), 0, 'Subscriptions are removed with the user');

SELECT * FROM finish();
ROLLBACK;
