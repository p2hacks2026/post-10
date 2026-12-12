import assert from "node:assert/strict";
import { handlePushTest, type PushTestDeps, type TestSubscriptionRow } from "./handler.ts";
import { loadPushSettings } from "../_shared/push-config.ts";
import type { PushHttpRequest, PushTransport } from "../_shared/push-sender.ts";
import { generateBrowserSubscription, generateVapidKeys } from "../_shared/push-test-helpers.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const TEST_TOKEN = "t".repeat(40);
const DISPATCH_TOKEN = "d".repeat(40);
const SERVICE_ROLE = "service-role-key-for-unit-tests-only";

async function fixture(env: Record<string, string> = {}, testToken: string | null = TEST_TOKEN) {
  const keys = await generateVapidKeys();
  const phone = await generateBrowserSubscription("https://web.push.apple.com/handler-phone");
  const tablet = await generateBrowserSubscription("https://fcm.googleapis.com/fcm/send/handler-tablet");
  const rows: Array<TestSubscriptionRow & { userId: string }> = [
    { userId: A, id: "aaaaaaaa-0000-4000-8000-000000000001", endpoint: phone.json.endpoint, p256dh: phone.json.keys.p256dh, auth: phone.json.keys.auth, expiration_time: null },
    { userId: A, id: "aaaaaaaa-0000-4000-8000-000000000002", endpoint: tablet.json.endpoint, p256dh: tablet.json.keys.p256dh, auth: tablet.json.keys.auth, expiration_time: null },
    { userId: B, id: "bbbbbbbb-0000-4000-8000-000000000001", endpoint: "https://fcm.googleapis.com/fcm/send/handler-b", p256dh: phone.json.keys.p256dh, auth: phone.json.keys.auth, expiration_time: null },
  ];
  const sent: PushHttpRequest[] = [];
  let status = 201;
  const transport: PushTransport = (request) => {
    sent.push(request);
    return Promise.resolve({ status });
  };
  const logs: string[] = [];
  const deps: PushTestDeps = {
    testToken: testToken ?? undefined, // null = unset
    dispatchToken: DISPATCH_TOKEN,
    serviceRoleKey: SERVICE_ROLE,
    settings: loadPushSettings((name) =>
      ({
        OTUGE_PUSH_MODE: "live",
        OTUGE_PUSH_LIVE_USER_IDS: `${A},${B}`,
        OTUGE_PUSH_TEST_USER_IDS: A,
        OTUGE_VAPID_PUBLIC_KEY: keys.publicKey,
        OTUGE_VAPID_PRIVATE_KEY: keys.privateKey,
        OTUGE_VAPID_SUBJECT: keys.subject,
        ...env,
      })[name]
    ),
    store: {
      list: (userId, id, limit) =>
        Promise.resolve(rows.filter((r) => r.userId === userId && (!id || r.id === id)).slice(0, limit)),
      remove: (userId, id) => {
        const i = rows.findIndex((r) => r.userId === userId && r.id === id);
        if (i >= 0) rows.splice(i, 1);
        return Promise.resolve();
      },
    },
    transportFor: () => transport,
    log: (line) => logs.push(line),
  };
  return { deps, rows, sent, logs, setStatus: (s: number) => (status = s) };
}

const call = (deps: PushTestDeps, body: unknown, token: string | null = TEST_TOKEN, method = "POST") =>
  handlePushTest(
    new Request("http://local/otuge-push-test", {
      method,
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
      body: method === "GET" ? undefined : JSON.stringify(body),
    }),
    deps,
  );

async function expect(res: Response, status: number, body?: unknown) {
  const json = await res.json();
  assert.equal(res.status, status, JSON.stringify(json));
  if (body !== undefined) assert.deepEqual(json, body);
  return json;
}

Deno.test("auth: only the dedicated token; service role key, dispatch token, user JWTs and no token are refused", async () => {
  const { deps, sent } = await fixture();
  const unauthenticated = { code: "unauthenticated" };
  for (const token of [null, "", SERVICE_ROLE, DISPATCH_TOKEN, "eyJhbGciOiJIUzI1NiJ9.e30.sig", TEST_TOKEN + "x", TEST_TOKEN.slice(1)]) {
    await expect(await call(deps, { userId: A }, token), 401, unauthenticated);
  }
  await expect(
    await handlePushTest(new Request("http://local/", { method: "POST", headers: { authorization: `Basic ${TEST_TOKEN}` }, body: "{}" }), deps),
    401,
  );
  await expect(await call(deps, { userId: A }), 200);
  assert.equal(sent.length, 0);
});

Deno.test("auth: unset, short, or reused (service role / dispatch) tokens disable the function", async () => {
  const seen = new Set<string>();
  for (const [token, problem] of [
    [null, "token_not_configured"],
    ["   ", "token_not_configured"],
    ["short-token", "token_invalid"],
    [SERVICE_ROLE.padEnd(40, "!"), null],
    [DISPATCH_TOKEN, "token_reuses_dispatch_token"],
  ] as const) {
    const { deps, logs } = await fixture({}, token);
    const res = await call(deps, { userId: A }, token ?? TEST_TOKEN);
    if (problem === null) {
      await expect(res, 200);
      continue;
    }
    await expect(res, 401, { code: "unauthenticated" });
    // Each problem is logged once per isolate, so only its first occurrence produces a line.
    if (!seen.has(problem)) {
      assert.ok(logs.some((l) => l === `[otuge-push-test] ${problem}`), logs.join());
      seen.add(problem);
    }
    for (const line of logs) assert.ok(!token || !token.trim() || !line.includes(token.trim()));
  }
  // The service role key itself as the configured token is refused even though it is long enough.
  const sr = "s".repeat(48);
  const { deps, logs } = await fixture({}, sr);
  deps.serviceRoleKey = sr;
  await expect(await call(deps, { userId: A }, sr), 401);
  assert.ok(logs.includes("[otuge-push-test] token_reuses_service_role_key"));
});

Deno.test("dry run is the default and sends nothing", async () => {
  const { deps, sent } = await fixture();
  await expect(await call(deps, { userId: A }), 200, {
    mode: "live",
    dryRun: true,
    subscriptionIds: ["aaaaaaaa-0000-4000-8000-000000000001", "aaaaaaaa-0000-4000-8000-000000000002"],
  });
  await expect(await call(deps, { userId: A, subscriptionId: "aaaaaaaa-0000-4000-8000-000000000002" }), 200, {
    mode: "live",
    dryRun: true,
    subscriptionIds: ["aaaaaaaa-0000-4000-8000-000000000002"],
  });
  await expect(await call(deps, { userId: A, dryRun: true }), 200);
  assert.equal(sent.length, 0);
});

Deno.test("real send: needs dryRun:false and the user's own subscriptionId; exactly one request", async () => {
  const { deps, sent } = await fixture();
  await expect(await call(deps, { userId: A, dryRun: false }), 422, {
    code: "invalid_input",
    fieldErrors: { subscriptionId: "required_for_send" },
  });
  // B's subscription with A as the user: not found, nothing sent.
  await expect(await call(deps, { userId: A, subscriptionId: "bbbbbbbb-0000-4000-8000-000000000001", dryRun: false }), 404, {
    code: "no_subscription",
  });
  assert.equal(sent.length, 0);
  const json = await expect(await call(deps, { userId: A, subscriptionId: "aaaaaaaa-0000-4000-8000-000000000001", dryRun: false }), 200);
  assert.deepEqual(json, {
    mode: "live",
    dryRun: false,
    result: { subscriptionId: "aaaaaaaa-0000-4000-8000-000000000001", outcome: "delivered", status: 201, service: "apple" },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, "https://web.push.apple.com/handler-phone");
});

Deno.test("targets: only OTUGE_PUSH_TEST_USER_IDS; LIVE=ALL does not add test targets; invalid test list sends nothing", async () => {
  const real = (userId: string, id: string) => ({ userId, subscriptionId: id, dryRun: false });
  {
    const { deps, sent } = await fixture({ OTUGE_PUSH_LIVE_USER_IDS: "ALL" });
    await expect(await call(deps, real(B, "bbbbbbbb-0000-4000-8000-000000000001")), 403, { code: "not_test_user" });
    await expect(await call(deps, { userId: B }), 403, { code: "not_test_user" });
    assert.equal(sent.length, 0);
  }
  for (const testIds of ["ALL", "all", `${A},`, "nope"]) {
    const { deps, sent } = await fixture({ OTUGE_PUSH_TEST_USER_IDS: testIds });
    await expect(await call(deps, real(A, "aaaaaaaa-0000-4000-8000-000000000001")), 503, {
      code: "push_misconfigured",
      problems: ["push_test_user_ids_invalid"],
    });
    assert.equal(sent.length, 0, testIds);
  }
  for (const env of [{ OTUGE_PUSH_TEST_USER_IDS: "" }, { OTUGE_PUSH_LIVE_USER_IDS: B }] as Record<string, string>[]) {
    const { deps, sent } = await fixture(env);
    await expect(await call(deps, real(A, "aaaaaaaa-0000-4000-8000-000000000001")), 403, { code: "not_test_user" });
    assert.equal(sent.length, 0);
  }
});

Deno.test("notifications off or misconfigured: zero external requests", async () => {
  for (const [env, status, code] of [
    [{ OTUGE_PUSH_MODE: "" }, 409, "push_disabled"],
    [{ OTUGE_PUSH_MODE: "off" }, 409, "push_disabled"],
    [{ OTUGE_VAPID_PRIVATE_KEY: "" }, 503, "push_misconfigured"],
    [{ OTUGE_PUSH_LIVE_USER_IDS: "all" }, 503, "push_misconfigured"],
  ] as const) {
    const { deps, sent } = await fixture(env);
    const json = await expect(
      await call(deps, { userId: A, subscriptionId: "aaaaaaaa-0000-4000-8000-000000000001", dryRun: false }),
      status,
    );
    assert.equal(json.code, code);
    assert.equal(sent.length, 0, JSON.stringify(env));
  }
});

Deno.test("real send: 410 deletes the subscription; no endpoint or key in the response or logs", async () => {
  const { deps, rows, sent, logs, setStatus } = await fixture();
  setStatus(410);
  const lines: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => lines.push(args.join(" "));
  let json;
  try {
    json = await expect(await call(deps, { userId: A, subscriptionId: "aaaaaaaa-0000-4000-8000-000000000002", dryRun: false }), 200);
  } finally {
    console.log = original;
  }
  assert.equal(json.result.outcome, "gone");
  assert.equal(sent.length, 1);
  assert.ok(!rows.some((r) => r.id === "aaaaaaaa-0000-4000-8000-000000000002"));
  const everything = JSON.stringify(json) + lines.join("\n") + logs.join("\n");
  for (const secret of ["handler-tablet", sent[0].headers["authorization"], TEST_TOKEN]) {
    assert.ok(!everything.includes(secret));
  }
  assert.ok(lines.some((l) => l.includes("outcome=gone")));
});

Deno.test("method and body checks", async () => {
  const { deps } = await fixture();
  await expect(await call(deps, null, TEST_TOKEN, "GET"), 405);
  const json = await expect(await call(deps, { userId: A, title: "x", url: "https://evil.example" }), 422);
  assert.deepEqual(json.fieldErrors, { title: "not_allowed", url: "not_allowed" });
});
