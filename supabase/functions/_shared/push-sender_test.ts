import assert from "node:assert/strict";
import {
  classifyPushStatus,
  fetchTransport,
  mockTransport,
  type PushHttpRequest,
  type PushNotificationPayload,
  type PushTransport,
  sendPushNotification,
} from "./push-sender.ts";
import { PUSH_MESSAGES } from "./push-messages.ts";
import {
  decryptAes128gcm,
  generateBrowserSubscription,
  generateVapidKeys,
  verifyVapidAuthorization,
} from "./push-test-helpers.ts";

function recordingTransport(status: number) {
  const calls: PushHttpRequest[] = [];
  const transport: PushTransport = (request) => {
    calls.push(request);
    return Promise.resolve({ status });
  };
  return { calls, transport };
}

const target = (browser: Awaited<ReturnType<typeof generateBrowserSubscription>>) => ({
  endpoint: browser.json.endpoint,
  p256dh: browser.json.keys.p256dh,
  auth: browser.json.keys.auth,
});

Deno.test("sendPushNotification: RFC 8291 payload decrypts to the fixed test message, VAPID JWT verifies", async () => {
  const vapid = await generateVapidKeys();
  const browser = await generateBrowserSubscription();
  const { calls, transport } = recordingTransport(201);
  const message = PUSH_MESSAGES.test;

  const result = await sendPushNotification(
    target(browser),
    { ...message.payload },
    { ...message.options },
    vapid,
    transport,
  );
  assert.deepEqual(result, { outcome: "delivered", status: 201, service: "fcm" });
  assert.equal(calls.length, 1);
  const [request] = calls;
  assert.equal(request.url, browser.json.endpoint);
  assert.equal(request.headers["content-encoding"], "aes128gcm");
  assert.equal(request.headers["ttl"], "600");
  assert.equal(request.headers["urgency"], "high");
  assert.equal(request.headers["topic"], "otuge-test");

  const plaintext = await decryptAes128gcm(request.body, browser);
  assert.deepEqual(JSON.parse(plaintext), {
    title: "オツゲ",
    body: "通知の受信テストです。",
    url: "/fortune",
  });

  const { header, claims } = await verifyVapidAuthorization(
    request.headers["authorization"],
    vapid.publicKey,
  );
  assert.equal(header.alg, "ES256");
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.equal(claims.sub, "mailto:push-test@example.test");
  // Push services refuse a JWT that expires more than 24 hours ahead.
  const now = Math.floor(Date.now() / 1000);
  assert.ok(claims.exp > now && claims.exp <= now + 24 * 3600, String(claims.exp));
});

Deno.test("sendPushNotification: the VAPID audience follows the endpoint's push service (Apple)", async () => {
  const vapid = await generateVapidKeys();
  const browser = await generateBrowserSubscription("https://web.push.apple.com/QAbc-def_123");
  const { calls, transport } = recordingTransport(201);
  const result = await sendPushNotification(
    target(browser),
    { ...PUSH_MESSAGES.test.payload },
    { ...PUSH_MESSAGES.test.options },
    vapid,
    transport,
  );
  assert.equal(result.service, "apple");
  const { claims } = await verifyVapidAuthorization(calls[0].headers["authorization"], vapid.publicKey);
  assert.equal(claims.aud, "https://web.push.apple.com");
});

Deno.test("classifyPushStatus: 2xx delivered, 404/410 gone, 429/5xx retryable, others rejected", () => {
  for (const s of [200, 201, 202]) assert.equal(classifyPushStatus(s), "delivered");
  for (const s of [404, 410]) assert.equal(classifyPushStatus(s), "gone");
  for (const s of [429, 500, 502, 503]) assert.equal(classifyPushStatus(s), "retryable");
  for (const s of [301, 302, 307, 308, 400, 401, 403, 413]) {
    assert.equal(classifyPushStatus(s), "rejected", String(s));
  }
});

Deno.test("sendPushNotification: transport errors and timeouts are retryable, never thrown", async () => {
  const vapid = await generateVapidKeys();
  const browser = await generateBrowserSubscription();
  const failing: PushTransport = () => Promise.reject(new Error(`boom ${browser.json.endpoint}`));
  assert.deepEqual(
    await sendPushNotification(target(browser), { ...PUSH_MESSAGES.test.payload }, { ttl: 60 }, vapid, failing),
    { outcome: "retryable", status: null, service: "fcm" },
  );
  const hanging: PushTransport = (_req, signal) =>
    new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  assert.deepEqual(
    await sendPushNotification(target(browser), { ...PUSH_MESSAGES.test.payload }, { ttl: 60 }, vapid, hanging, 20),
    { outcome: "retryable", status: null, service: "fcm" },
  );
});

Deno.test("sendPushNotification: refuses before any request for bad endpoints, payloads or options", async () => {
  const vapid = await generateVapidKeys();
  const browser = await generateBrowserSubscription();
  const { calls, transport } = recordingTransport(201);
  const payload: PushNotificationPayload = { ...PUSH_MESSAGES.test.payload };
  const cases: Array<[Parameters<typeof sendPushNotification>[0], typeof payload, { ttl: number; topic?: string }]> = [
    [{ ...target(browser), endpoint: "http://fcm.googleapis.com/fcm/send/x" }, payload, { ttl: 60 }],
    [{ ...target(browser), endpoint: "https://127.0.0.1/fcm/send/x" }, payload, { ttl: 60 }],
    [{ ...target(browser), endpoint: "https://example.com/push" }, payload, { ttl: 60 }],
    [target(browser), { ...payload, url: "https://evil.example/" }, { ttl: 60 }],
    [target(browser), { ...payload, url: "//evil.example/" }, { ttl: 60 }],
    [target(browser), { ...payload, url: "javascript:alert(1)" }, { ttl: 60 }],
    [target(browser), { ...payload, body: "" }, { ttl: 60 }],
    [target(browser), payload, { ttl: 0 }],
    [target(browser), payload, { ttl: 86_401 }],
    [target(browser), payload, { ttl: 60, topic: "has space" }],
    [{ ...target(browser), p256dh: "AAAA" }, payload, { ttl: 60 }],
  ];
  for (const [t, p, o] of cases) {
    const result = await sendPushNotification(t, p, o, vapid, transport);
    assert.equal(result.outcome, "invalid", JSON.stringify(o) + p.url);
  }
  assert.equal(calls.length, 0);
});

Deno.test("fetchTransport never follows redirects and discards the response body", async () => {
  const original = globalThis.fetch;
  let init: RequestInit | undefined;
  let cancelled = false;
  globalThis.fetch = ((_url: string, requestInit: RequestInit) => {
    init = requestInit;
    const body = new ReadableStream({ cancel() { cancelled = true; } });
    return Promise.resolve(new Response(body, { status: 302, headers: { location: "http://10.0.0.1/" } }));
  }) as typeof fetch;
  try {
    const result = await fetchTransport(
      { url: "https://fcm.googleapis.com/fcm/send/x", headers: {}, body: new Uint8Array(1) },
      AbortSignal.timeout(1000),
    );
    assert.equal(result.status, 302);
    assert.equal(init?.redirect, "manual");
    assert.equal(init?.method, "POST");
    assert.ok(cancelled);
    assert.equal(classifyPushStatus(result.status), "rejected");
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test("mockTransport accepts a real encrypted request and refuses a malformed one, without network", async () => {
  const vapid = await generateVapidKeys();
  const browser = await generateBrowserSubscription();
  const result = await sendPushNotification(
    target(browser),
    { ...PUSH_MESSAGES.test.payload },
    { ...PUSH_MESSAGES.test.options },
    vapid,
    mockTransport,
  );
  assert.deepEqual(result, { outcome: "delivered", status: 201, service: "fcm" });
  const refused = await mockTransport(
    { url: "https://fcm.googleapis.com/x", headers: {}, body: new Uint8Array(0) },
    AbortSignal.timeout(1000),
  );
  assert.equal(refused.status, 400);
});
