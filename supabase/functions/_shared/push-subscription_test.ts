import assert from "node:assert/strict";
import {
  base64UrlToBytes,
  classifyPushEndpoint,
  parsePushSubscription,
  PushInputError,
  readJsonObjectLimited,
} from "./push-subscription.ts";
import { bytesToBase64Url } from "./push-config.ts";
import { generateBrowserSubscription } from "./push-test-helpers.ts";

Deno.test("classifyPushEndpoint: allow-listed push services over HTTPS only", () => {
  const allowed: Array<[string, string]> = [
    ["https://fcm.googleapis.com/fcm/send/abc:APA91bExample", "fcm"],
    ["https://fcm.googleapis.com/wp/abc123", "fcm"],
    ["https://web.push.apple.com/QGxExample-_", "apple"],
    ["https://updates.push.services.mozilla.com/wpush/v2/gAAAAExample", "mozilla"],
    ["https://wns2-par02p.notify.windows.com/w/?token=BQYAAAExample", "wns"],
  ];
  for (const [url, service] of allowed) assert.equal(classifyPushEndpoint(url), service, url);

  const refused = [
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com:8443/fcm/send/abc",
    "https://user:pass@fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com.evil.example/fcm/send/abc",
    "https://evilfcm.googleapis.com/fcm/send/abc",
    "https://evilpush.apple.com/abc",
    "https://push.apple.com/abc",
    "https://web.push.apple.com./abc",
    "https://FCM.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com/",
    "https://fcm.googleapis.com/fcm/send/abc#frag",
    "https://fcm.googleapis.com/fcm/send/a b",
    "https://fcm.googleapis.com/fcm/send/abc\n",
    "https://127.0.0.1/fcm/send/abc",
    "https://[::1]/fcm/send/abc",
    "https://localhost/fcm/send/abc",
    "https://169.254.169.254/latest/meta-data",
    "https://supabase_kong_otuge:8000/rest/v1/",
    "ftp://fcm.googleapis.com/fcm/send/abc",
    "javascript:alert(1)",
    "not a url",
    "",
    "https://fcm.googleapis.com/fcm/send/" + "a".repeat(2048),
  ];
  for (const url of refused) assert.equal(classifyPushEndpoint(url), null, url);
  assert.equal(classifyPushEndpoint(42), null);
  assert.equal(classifyPushEndpoint(null), null);
});

Deno.test("base64UrlToBytes: strict base64url, optional padding, canonical only", () => {
  assert.deepEqual(base64UrlToBytes("AQID"), new Uint8Array([1, 2, 3]));
  assert.deepEqual(base64UrlToBytes("AQ"), new Uint8Array([1]));
  assert.deepEqual(base64UrlToBytes("AQ=="), new Uint8Array([1]));
  assert.deepEqual(base64UrlToBytes("-_8"), new Uint8Array([0xfb, 0xff]));
  for (const bad of ["A", "AQ+/", "AQ==x", "A Q", "AR", "@@@@"]) {
    assert.equal(base64UrlToBytes(bad), null, bad);
  }
});

Deno.test("parsePushSubscription: accepts PushSubscription.toJSON() and normalises padding", async () => {
  const browser = await generateBrowserSubscription();
  const parsed = await parsePushSubscription({ ...browser.json, extra: "ignored" });
  assert.equal(parsed.endpoint, browser.json.endpoint);
  assert.equal(parsed.p256dh, browser.json.keys.p256dh);
  assert.equal(parsed.auth, browser.json.keys.auth);
  assert.equal(parsed.expirationTime, null);
  assert.match(parsed.p256dh, /^B[A-Za-z0-9_-]{86}$/);
  assert.match(parsed.auth, /^[A-Za-z0-9_-]{21}[AQgw]$/);

  const padded = await parsePushSubscription({
    ...browser.json,
    keys: { p256dh: browser.json.keys.p256dh + "=", auth: browser.json.keys.auth + "==" },
  });
  assert.equal(padded.p256dh, browser.json.keys.p256dh);
  assert.equal(padded.auth, browser.json.keys.auth);

  const future = Date.now() + 86_400_000;
  const withExpiry = await parsePushSubscription({ ...browser.json, expirationTime: future });
  assert.equal(withExpiry.expirationTime?.getTime(), Math.floor(future));
});

async function fieldErrors(body: Record<string, unknown>): Promise<Record<string, string>> {
  try {
    await parsePushSubscription(body);
  } catch (error) {
    assert.ok(error instanceof PushInputError);
    return error.fieldErrors;
  }
  throw new Error("expected PushInputError");
}

Deno.test("parsePushSubscription: refuses bad endpoints, keys and expiration with field reasons", async () => {
  const browser = await generateBrowserSubscription();
  const { endpoint, keys } = browser.json;

  assert.deepEqual(await fieldErrors({ keys }), { endpoint: "required" });
  assert.deepEqual(await fieldErrors({ endpoint: "https://evil.example/x", keys }), {
    endpoint: "unsupported_push_service",
  });
  assert.deepEqual(await fieldErrors({ endpoint }), { keys: "required" });
  assert.deepEqual(await fieldErrors({ endpoint, keys: [] }), { keys: "required" });
  assert.deepEqual(await fieldErrors({ endpoint, keys: { auth: keys.auth } }), {
    "keys.p256dh": "required",
  });

  // Right length but not a point on P-256 (x = y = 0), compressed form, wrong prefix, too short.
  const offCurve = bytesToBase64Url(new Uint8Array([4, ...new Uint8Array(64)]));
  const compressed = bytesToBase64Url(new Uint8Array([2, ...browser.publicRaw.slice(1, 33)]));
  const wrongPrefix = bytesToBase64Url(new Uint8Array([5, ...browser.publicRaw.slice(1)]));
  for (const p256dh of [offCurve, compressed, wrongPrefix, "BAAA", keys.p256dh + "AAAA", 123]) {
    const errors = await fieldErrors({ endpoint, keys: { p256dh, auth: keys.auth } });
    assert.deepEqual(errors, { "keys.p256dh": typeof p256dh === "string" ? "invalid" : "required" }, String(p256dh));
  }
  const auth15 = bytesToBase64Url(new Uint8Array(15));
  const auth17 = bytesToBase64Url(new Uint8Array(17));
  for (const auth of [auth15, auth17, "!!!!!!!!!!!!!!!!!!!!!!", "x".repeat(200)]) {
    assert.deepEqual(await fieldErrors({ endpoint, keys: { p256dh: keys.p256dh, auth } }), {
      "keys.auth": "invalid",
    }, auth);
  }
  for (const expirationTime of ["2030-01-01", -1, Number.NaN, Infinity, 1e20]) {
    assert.deepEqual(await fieldErrors({ endpoint, keys, expirationTime }), {
      expirationTime: "invalid",
    }, String(expirationTime));
  }
  assert.deepEqual(
    await fieldErrors({ endpoint, keys, expirationTime: Date.now() - 1000 }),
    { expirationTime: "expired" },
  );
});

Deno.test("readJsonObjectLimited: refuses oversized, non-object and malformed bodies", async () => {
  const req = (body: string, headers: Record<string, string> = {}) =>
    new Request("http://local/x", { method: "POST", body, headers });
  assert.deepEqual(await readJsonObjectLimited(req('{"a":1}'), 100), { a: 1 });

  const reasons: string[] = [];
  for (
    const request of [
      req("x".repeat(101)),
      req('{"a":1}', { "content-length": "5000" }),
      req("[1,2]"),
      req("null"),
      req("{bad"),
      req(""),
    ]
  ) {
    try {
      await readJsonObjectLimited(request, 100);
      reasons.push("accepted");
    } catch (error) {
      assert.ok(error instanceof PushInputError);
      reasons.push(error.fieldErrors.body);
    }
  }
  assert.deepEqual(reasons, [
    "too_large",
    "too_large",
    "invalid_json",
    "invalid_json",
    "invalid_json",
    "invalid_json",
  ]);
});
