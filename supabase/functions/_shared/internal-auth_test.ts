import assert from "node:assert/strict";
import { bearerMatchesAny, extractInternalBearer, sameSecret } from "./internal-auth.ts";

const req = (authorization?: string) =>
  new Request("http://local/", { headers: authorization === undefined ? {} : { authorization } });

Deno.test("extractInternalBearer: same parsing as the original otuge-dispatch check", () => {
  assert.equal(extractInternalBearer(req("Bearer abc")), "abc");
  assert.equal(extractInternalBearer(req("bearer abc")), "abc");
  for (const bad of [undefined, "", "Bearer", "Bearer ", "Bearer a b", "Basic abc", "Bearer  abc"]) {
    assert.equal(extractInternalBearer(req(bad)), null, String(bad));
  }
});

Deno.test("bearerMatchesAny: accepts only listed secrets", async () => {
  assert.equal(await bearerMatchesAny(req("Bearer one"), ["one", "two"]), true);
  assert.equal(await bearerMatchesAny(req("Bearer two"), ["one", "two"]), true);
  assert.equal(await bearerMatchesAny(req("Bearer three"), ["one", "two"]), false);
  assert.equal(await bearerMatchesAny(req("Bearer one"), []), false);
  assert.equal(await bearerMatchesAny(req(), ["one"]), false);
  assert.equal(await bearerMatchesAny(req("Bearer on"), ["one"]), false);
});

Deno.test("dispatch semantics are unchanged: service role always, internal token when set", async () => {
  // otuge-dispatch passes [serviceRole, internal || serviceRole].
  const dispatchAccepts = (token: string, serviceRole: string, internal?: string) =>
    bearerMatchesAny(req(`Bearer ${token}`), [serviceRole, internal || serviceRole]);
  assert.equal(await dispatchAccepts("sr", "sr"), true);
  assert.equal(await dispatchAccepts("sr", "sr", "internal"), true);
  assert.equal(await dispatchAccepts("internal", "sr", "internal"), true);
  assert.equal(await dispatchAccepts("push-test-token", "sr", "internal"), false);
  assert.equal(await dispatchAccepts("internal", "sr"), false);
});

Deno.test("sameSecret", async () => {
  assert.equal(await sameSecret("a", "a"), true);
  assert.equal(await sameSecret("a", "b"), false);
});
