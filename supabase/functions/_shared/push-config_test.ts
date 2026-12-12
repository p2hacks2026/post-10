import assert from "node:assert/strict";
import {
  isTestTarget,
  loadPushSettings,
  parseTestUsers,
  parsePushMode,
  parseVapidKeys,
  resolvePushAccess,
  usablePushSettings,
  verifyVapidKeyPair,
} from "./push-config.ts";
import { generateVapidKeys } from "./push-test-helpers.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

function envOf(values: Record<string, string>) {
  return (name: string) => values[name];
}

Deno.test("parsePushMode: off unless exactly 'mock' or 'live'", () => {
  assert.equal(parsePushMode(undefined), "off");
  assert.equal(parsePushMode(""), "off");
  assert.equal(parsePushMode("LIVE"), "off");
  assert.equal(parsePushMode("on"), "off");
  assert.equal(parsePushMode("true"), "off");
  assert.equal(parsePushMode(" live "), "live");
  assert.equal(parsePushMode("mock"), "mock");
});

Deno.test("loadPushSettings: nothing set means off and nobody allowed", () => {
  const settings = loadPushSettings(envOf({}));
  assert.equal(settings.mode, "off");
  assert.deepEqual(settings.users, { kind: "none" });
  assert.equal(settings.vapid, null);
  assert.equal(resolvePushAccess(settings, A), "off");
});

Deno.test("parseVapidKeys: reports missing and malformed values without echoing them", async () => {
  const keys = await generateVapidKeys();
  assert.deepEqual(parseVapidKeys(keys.publicKey, keys.privateKey, keys.subject).problems, []);
  assert.deepEqual(parseVapidKeys(undefined, undefined, undefined).problems, [
    "vapid_public_key_missing",
    "vapid_private_key_missing",
    "vapid_subject_missing",
  ]);
  const bad = parseVapidKeys("AAAA", keys.publicKey, "admin@example.test");
  assert.deepEqual(bad.problems, [
    "vapid_public_key_invalid",
    "vapid_private_key_invalid",
    "vapid_subject_invalid",
  ]);
  assert.equal(bad.vapid, null);
  for (const subject of ["mailto:ops@example.test", "https://example.test/contact"]) {
    assert.deepEqual(parseVapidKeys(keys.publicKey, keys.privateKey, subject).problems, [], subject);
  }
  for (const subject of ["http://example.test", "mailto:", "https://u:p@example.test", "x".repeat(300)]) {
    assert.deepEqual(parseVapidKeys(keys.publicKey, keys.privateKey, subject).problems, [
      "vapid_subject_invalid",
    ], subject);
  }
});

Deno.test("resolvePushAccess: explicit list, ALL, invalid list and missing keys", async () => {
  const keys = await generateVapidKeys();
  const base = {
    OTUGE_VAPID_PUBLIC_KEY: keys.publicKey,
    OTUGE_VAPID_PRIVATE_KEY: keys.privateKey,
    OTUGE_VAPID_SUBJECT: keys.subject,
  };
  const live = (ids: string | undefined, extra: Record<string, string> = {}) =>
    loadPushSettings(envOf({
      ...base,
      OTUGE_PUSH_MODE: "live",
      ...(ids === undefined ? {} : { OTUGE_PUSH_LIVE_USER_IDS: ids }),
      ...extra,
    }));

  assert.equal(resolvePushAccess(live(undefined), A), "not_allowed");
  assert.equal(resolvePushAccess(live(""), A), "not_allowed");
  assert.equal(resolvePushAccess(live(A), A), "allowed");
  assert.equal(resolvePushAccess(live(A.toUpperCase()), A), "allowed");
  assert.equal(resolvePushAccess(live(A), B), "not_allowed");
  assert.equal(resolvePushAccess(live(`${A},${B}`), B), "allowed");
  assert.equal(resolvePushAccess(live("ALL"), B), "allowed");
  for (const invalid of ["all", `ALL,${A}`, `${A},`, "not-a-uuid"]) {
    const settings = live(invalid);
    assert.equal(resolvePushAccess(settings, A), "misconfigured", invalid);
    assert.ok(settings.problems.includes("push_live_user_ids_invalid"));
  }
  assert.equal(
    resolvePushAccess(live(A, { OTUGE_VAPID_PRIVATE_KEY: "" }), A),
    "misconfigured",
  );
  assert.equal(
    resolvePushAccess(loadPushSettings(envOf({ ...base, OTUGE_PUSH_LIVE_USER_IDS: A })), A),
    "off",
  );
});

Deno.test("parseTestUsers: UUID list only; ALL, empty entries and junk are invalid", () => {
  assert.deepEqual(parseTestUsers(undefined), { kind: "none" });
  assert.deepEqual(parseTestUsers(" "), { kind: "none" });
  assert.deepEqual(parseTestUsers(`${A}, ${B.toUpperCase()}`), { kind: "list", ids: [A, B] });
  for (const bad of ["ALL", "all", `ALL,${A}`, `${A},`, "x"]) {
    assert.deepEqual(parseTestUsers(bad), { kind: "invalid" }, bad);
  }
});

Deno.test("isTestTarget: needs the test list AND normal access; LIVE=ALL never widens it", async () => {
  const keys = await generateVapidKeys();
  const settings = (values: Record<string, string>) =>
    loadPushSettings(envOf({
      OTUGE_VAPID_PUBLIC_KEY: keys.publicKey,
      OTUGE_VAPID_PRIVATE_KEY: keys.privateKey,
      OTUGE_VAPID_SUBJECT: keys.subject,
      OTUGE_PUSH_MODE: "live",
      ...values,
    }));
  // Normal notifications for everyone, test list with A only: B is not a test target.
  const all = settings({ OTUGE_PUSH_LIVE_USER_IDS: "ALL", OTUGE_PUSH_TEST_USER_IDS: A });
  assert.equal(resolvePushAccess(all, B), "allowed");
  assert.equal(isTestTarget(all, A), true);
  assert.equal(isTestTarget(all, B), false);
  // Unset, empty, ALL or invalid test list: nobody.
  for (const testIds of [undefined, "", "ALL", "all", `${A},`]) {
    const s = settings({
      OTUGE_PUSH_LIVE_USER_IDS: "ALL",
      ...(testIds === undefined ? {} : { OTUGE_PUSH_TEST_USER_IDS: testIds }),
    });
    assert.equal(isTestTarget(s, A), false, String(testIds));
    assert.equal(resolvePushAccess(s, A), "allowed", "the test list never affects normal access");
  }
  // In the test list but not allowed normal notifications, or notifications off: not a target.
  assert.equal(isTestTarget(settings({ OTUGE_PUSH_LIVE_USER_IDS: B, OTUGE_PUSH_TEST_USER_IDS: A }), A), false);
  assert.equal(
    isTestTarget(settings({ OTUGE_PUSH_MODE: "off", OTUGE_PUSH_LIVE_USER_IDS: A, OTUGE_PUSH_TEST_USER_IDS: A }), A),
    false,
  );
  assert.equal(isTestTarget(settings({ OTUGE_PUSH_LIVE_USER_IDS: A, OTUGE_PUSH_TEST_USER_IDS: A }), A), true);
});

Deno.test("verifyVapidKeyPair / usablePushSettings: a mismatched pair is unusable and the log has no key", async () => {
  const one = await generateVapidKeys();
  const two = await generateVapidKeys();
  assert.equal(await verifyVapidKeyPair(one), true);
  const mixed = { ...one, privateKey: two.privateKey };
  assert.equal(await verifyVapidKeyPair(mixed), false);

  const logs: string[] = [];
  const settings = loadPushSettings(envOf({
    OTUGE_PUSH_MODE: "live",
    OTUGE_PUSH_LIVE_USER_IDS: A,
    OTUGE_VAPID_PUBLIC_KEY: one.publicKey,
    OTUGE_VAPID_PRIVATE_KEY: two.privateKey,
    OTUGE_VAPID_SUBJECT: one.subject,
  }));
  const usable = await usablePushSettings(settings, (line) => logs.push(line));
  assert.equal(usable.usable, false);
  assert.equal(resolvePushAccess(usable, A), "misconfigured");
  assert.deepEqual(logs, ["[OTUGE_PUSH] config_invalid:vapid_key_pair_mismatch"]);
  for (const secret of [one.privateKey, two.privateKey, one.publicKey]) {
    assert.ok(!logs.join("\n").includes(secret));
  }
  // Logged once per isolate, not on every request.
  await usablePushSettings(settings, (line) => logs.push(line));
  assert.equal(logs.length, 1);

  const off = await usablePushSettings(loadPushSettings(envOf({})), (line) => logs.push(line));
  assert.equal(off.usable, false);
  assert.equal(logs.length, 1, "off is the default and is not an error");
});
