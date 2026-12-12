import assert from "node:assert/strict";
import { ApiError } from "./http.ts";
import {
  handleDeletePushSubscription,
  handleGetPushConfig,
  handlePostPushSubscription,
  handlePostPushSubscriptionStatus,
  MAX_PUSH_SUBSCRIPTIONS_PER_USER,
  type PushSubscriptionStore,
} from "./push.ts";
import { loadPushSettings, type PushSettings } from "../_shared/push-config.ts";
import type { PushSubscriptionInput } from "../_shared/push-subscription.ts";
import { generateBrowserSubscription, generateVapidKeys } from "../_shared/push-test-helpers.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

/** In-memory store with the same rules as register_push_subscription (0010). */
function memoryStore() {
  const rows: Array<{ id: string; userId: string; input: PushSubscriptionInput; seq: number }> = [];
  let seq = 0;
  const store: PushSubscriptionStore = {
    register(userId, input, maxPerUser) {
      const existing = rows.find((row) => row.input.endpoint === input.endpoint);
      if (existing) {
        if (existing.userId !== userId) return Promise.resolve({ status: "conflict" as const });
        existing.input = input;
        existing.seq = ++seq;
        return Promise.resolve({ status: "registered" as const, subscriptionId: existing.id });
      }
      const row = { id: crypto.randomUUID(), userId, input, seq: ++seq };
      rows.push(row);
      const mine = rows.filter((r) => r.userId === userId).sort((x, y) => y.seq - x.seq);
      for (const old of mine.slice(maxPerUser)) rows.splice(rows.indexOf(old), 1);
      return Promise.resolve({ status: "registered" as const, subscriptionId: row.id });
    },
    findIdByEndpoint(userId, endpoint) {
      const row = rows.find((r) => r.userId === userId && r.input.endpoint === endpoint);
      return Promise.resolve(row?.id ?? null);
    },
    remove(userId, id) {
      const index = rows.findIndex((r) => r.userId === userId && r.id === id);
      if (index >= 0) rows.splice(index, 1);
      return Promise.resolve();
    },
  };
  return { rows, store };
}

async function settingsFor(values: Record<string, string>): Promise<PushSettings> {
  const keys = await generateVapidKeys();
  return loadPushSettings((name) =>
    ({
      OTUGE_VAPID_PUBLIC_KEY: keys.publicKey,
      OTUGE_VAPID_PRIVATE_KEY: keys.privateKey,
      OTUGE_VAPID_SUBJECT: keys.subject,
      ...values,
    })[name]
  );
}

const post = (body: unknown) =>
  new Request("http://local/push/subscriptions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

async function rejects(promise: Promise<unknown>, status: number, code: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ApiError, String(error));
    assert.equal(error.status, status);
    assert.equal(error.code, code);
    return true;
  });
}

Deno.test("GET /push/config: public key only for allowed users; off, misconfigured and others get null", async () => {
  const live = await settingsFor({ OTUGE_PUSH_MODE: "live", OTUGE_PUSH_LIVE_USER_IDS: A });
  const config = await handleGetPushConfig(A, live);
  assert.deepEqual(config, { available: true, publicKey: live.vapid!.publicKey });
  assert.ok(!JSON.stringify(config).includes(live.vapid!.privateKey));

  const unavailable = { available: false, publicKey: null };
  assert.deepEqual(await handleGetPushConfig(B, live), unavailable);
  assert.deepEqual(await handleGetPushConfig(A, loadPushSettings(() => undefined)), unavailable);
  assert.deepEqual(
    await handleGetPushConfig(A, await settingsFor({ OTUGE_PUSH_LIVE_USER_IDS: A })),
    unavailable,
    "mode unset is off",
  );
  assert.deepEqual(
    await handleGetPushConfig(A, await settingsFor({ OTUGE_PUSH_MODE: "live", OTUGE_PUSH_LIVE_USER_IDS: "bad" })),
    unavailable,
  );
  assert.deepEqual(
    await handleGetPushConfig(
      A,
      await settingsFor({ OTUGE_PUSH_MODE: "live", OTUGE_PUSH_LIVE_USER_IDS: A, OTUGE_VAPID_SUBJECT: "" }),
    ),
    unavailable,
  );
  const everyone = await settingsFor({ OTUGE_PUSH_MODE: "mock", OTUGE_PUSH_LIVE_USER_IDS: "ALL" });
  assert.deepEqual(await handleGetPushConfig(C, everyone), {
    available: true,
    publicKey: everyone.vapid!.publicKey,
  });
});

Deno.test("POST /push/subscriptions: register, repeat (same id), several devices, conflict across users", async () => {
  const settings = await settingsFor({ OTUGE_PUSH_MODE: "live", OTUGE_PUSH_LIVE_USER_IDS: `${A},${B}` });
  const { rows, store } = memoryStore();
  const phone = await generateBrowserSubscription("https://web.push.apple.com/phone-0001");
  const tablet = await generateBrowserSubscription("https://fcm.googleapis.com/fcm/send/tablet-0001");

  const first = await handlePostPushSubscription(post(phone.json), A, store, settings);
  assert.equal(first.enabled, true);
  assert.match(first.subscriptionId!, /^[0-9a-f-]{36}$/);
  const again = await handlePostPushSubscription(post(phone.json), A, store, settings);
  assert.deepEqual(again, first, "same endpoint, same user: idempotent");
  const second = await handlePostPushSubscription(post(tablet.json), A, store, settings);
  assert.notEqual(second.subscriptionId, first.subscriptionId);
  assert.equal(rows.length, 2);

  // B presents A's endpoint (same browser, A never unsubscribed): refused, A's row untouched.
  await rejects(handlePostPushSubscription(post(phone.json), B, store, settings), 409, "push_subscription_conflict");
  assert.equal(rows.find((r) => r.id === first.subscriptionId)?.userId, A);
});

Deno.test("POST /push/subscriptions: per-user limit keeps the newest devices", async () => {
  const settings = await settingsFor({ OTUGE_PUSH_MODE: "mock", OTUGE_PUSH_LIVE_USER_IDS: A });
  const { rows, store } = memoryStore();
  const ids: string[] = [];
  for (let i = 0; i < MAX_PUSH_SUBSCRIPTIONS_PER_USER + 2; i++) {
    const browser = await generateBrowserSubscription(`https://fcm.googleapis.com/fcm/send/device-${i}`);
    ids.push((await handlePostPushSubscription(post(browser.json), A, store, settings)).subscriptionId!);
  }
  assert.equal(rows.length, MAX_PUSH_SUBSCRIPTIONS_PER_USER);
  assert.deepEqual(new Set(rows.map((r) => r.id)), new Set(ids.slice(2)));
});

Deno.test("POST /push/subscriptions: refused when off, misconfigured or not listed; bad input is 422", async () => {
  const { rows, store } = memoryStore();
  const browser = await generateBrowserSubscription();
  for (
    const settings of [
      loadPushSettings(() => undefined),
      await settingsFor({ OTUGE_PUSH_MODE: "live", OTUGE_PUSH_LIVE_USER_IDS: B }),
      await settingsFor({ OTUGE_PUSH_MODE: "live" }),
      await settingsFor({ OTUGE_PUSH_MODE: "live", OTUGE_PUSH_LIVE_USER_IDS: A, OTUGE_VAPID_PRIVATE_KEY: "x" }),
    ]
  ) {
    await rejects(handlePostPushSubscription(post(browser.json), A, store, settings), 409, "push_unavailable");
  }
  assert.equal(rows.length, 0);

  const live = await settingsFor({ OTUGE_PUSH_MODE: "live", OTUGE_PUSH_LIVE_USER_IDS: A });
  const invalid: Array<[unknown, Record<string, string>]> = [
    ["{bad", { body: "invalid_json" }],
    [[browser.json], { body: "invalid_json" }],
    [{ ...browser.json, endpoint: "http://fcm.googleapis.com/fcm/send/x" }, { endpoint: "unsupported_push_service" }],
    [{ ...browser.json, endpoint: "https://10.0.0.1/push" }, { endpoint: "unsupported_push_service" }],
    [{ ...browser.json, keys: { p256dh: "BAAA", auth: browser.json.keys.auth } }, { "keys.p256dh": "invalid" }],
    [{ ...browser.json, padding: "x".repeat(5000) }, { body: "too_large" }],
  ];
  for (const [body, fieldErrors] of invalid) {
    await assert.rejects(
      handlePostPushSubscription(post(body), A, store, live),
      (error: unknown) =>
        error instanceof ApiError && error.status === 422 && error.code === "invalid_input" &&
        JSON.stringify(error.fieldErrors) === JSON.stringify(fieldErrors),
      JSON.stringify(fieldErrors),
    );
  }
  assert.equal(rows.length, 0);
});

Deno.test("status and DELETE: own rows only, idempotent, and still work after notifications are turned off", async () => {
  const live = await settingsFor({ OTUGE_PUSH_MODE: "live", OTUGE_PUSH_LIVE_USER_IDS: `${A},${B}` });
  const { rows, store } = memoryStore();
  const phone = await generateBrowserSubscription("https://web.push.apple.com/phone-0002");
  const { subscriptionId } = await handlePostPushSubscription(post(phone.json), A, store, live);
  const statusOf = (user: string, endpoint: unknown) =>
    handlePostPushSubscriptionStatus(post({ endpoint }), user, store);

  assert.deepEqual(await statusOf(A, phone.json.endpoint), { subscriptionId, enabled: true });
  const none = { subscriptionId: null, enabled: false };
  assert.deepEqual(await statusOf(B, phone.json.endpoint), none, "another user's endpoint looks unregistered");
  assert.deepEqual(await statusOf(A, "https://fcm.googleapis.com/fcm/send/unknown"), none);
  await rejects(statusOf(A, undefined), 422, "invalid_input");
  await rejects(statusOf(A, "x".repeat(3000)), 422, "invalid_input");

  // B cannot delete A's row; the answer is the same as for an unknown id.
  assert.deepEqual(await handleDeletePushSubscription(subscriptionId!, B, store), { enabled: false });
  assert.equal(rows.length, 1);
  await rejects(handleDeletePushSubscription("not-a-uuid", A, store), 404, "not_found");

  // Notifications switched off (no settings involved): status and delete still work.
  assert.deepEqual(await statusOf(A, phone.json.endpoint), { subscriptionId, enabled: true });
  assert.deepEqual(await handleDeletePushSubscription(subscriptionId!.toUpperCase(), A, store), { enabled: false });
  assert.equal(rows.length, 0);
  assert.deepEqual(await handleDeletePushSubscription(subscriptionId!, A, store), { enabled: false }, "repeat is fine");
  assert.deepEqual(await statusOf(A, phone.json.endpoint), none);
});

Deno.test("push handlers never log endpoints, keys or the VAPID private key", async () => {
  const lines: string[] = [];
  const original = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (...args: unknown[]) => lines.push(args.join(" "));
  const live = await settingsFor({ OTUGE_PUSH_MODE: "live", OTUGE_PUSH_LIVE_USER_IDS: A });
  const broken = await settingsFor({ OTUGE_PUSH_MODE: "live", OTUGE_PUSH_LIVE_USER_IDS: A });
  broken.vapid = { ...broken.vapid!, privateKey: live.vapid!.privateKey };
  const browser = await generateBrowserSubscription("https://fcm.googleapis.com/fcm/send/secret-endpoint-xyz");
  try {
    const { store } = memoryStore();
    await handleGetPushConfig(A, live);
    await handleGetPushConfig(A, broken);
    await handlePostPushSubscription(post(browser.json), A, store, live);
    await handlePostPushSubscription(post({ ...browser.json, endpoint: "https://evil.example/" }), A, store, live)
      .catch(() => {});
    await handlePostPushSubscriptionStatus(post({ endpoint: browser.json.endpoint }), A, store);
  } finally {
    Object.assign(console, original);
  }
  const output = lines.join("\n");
  for (const secret of [browser.json.endpoint, "secret-endpoint-xyz", browser.json.keys.p256dh, browser.json.keys.auth, live.vapid!.privateKey, "evil.example"]) {
    assert.ok(!output.includes(secret), `leaked into logs: ${secret.slice(0, 12)}…`);
  }
});
