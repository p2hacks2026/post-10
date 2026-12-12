import assert from "node:assert/strict";
import { parseTestSendInput } from "./input.ts";
import { PushInputError } from "../_shared/push-subscription.ts";

const USER = "11111111-1111-4111-8111-111111111111";
const SUB = "22222222-2222-4222-8222-222222222222";

function errorsOf(body: Record<string, unknown>): Record<string, string> {
  try {
    parseTestSendInput(body);
  } catch (error) {
    assert.ok(error instanceof PushInputError);
    return error.fieldErrors;
  }
  throw new Error("expected PushInputError");
}

Deno.test("parseTestSendInput: dryRun defaults to true; a real send needs dryRun:false and subscriptionId", () => {
  assert.deepEqual(parseTestSendInput({ userId: USER }), {
    userId: USER,
    subscriptionId: null,
    dryRun: true,
  });
  assert.deepEqual(parseTestSendInput({ userId: USER, subscriptionId: SUB }), {
    userId: USER,
    subscriptionId: SUB,
    dryRun: true,
  });
  assert.deepEqual(parseTestSendInput({ userId: USER, dryRun: true }).dryRun, true);
  assert.deepEqual(
    parseTestSendInput({ userId: USER.toUpperCase(), subscriptionId: SUB.toUpperCase(), dryRun: false }),
    { userId: USER, subscriptionId: SUB, dryRun: false },
  );
  assert.deepEqual(errorsOf({ userId: USER, dryRun: false }), { subscriptionId: "required_for_send" });
});

Deno.test("parseTestSendInput: no custom text, URL, endpoint or bulk targets", () => {
  for (const key of ["title", "body", "url", "endpoint", "payload", "userIds", "all", "subscriptionIds"]) {
    assert.equal(errorsOf({ userId: USER, [key]: "x" })[key], "not_allowed", key);
  }
  assert.deepEqual(errorsOf({}), { userId: "required" });
  assert.deepEqual(errorsOf({ userId: "ALL" }), { userId: "required" });
  assert.deepEqual(errorsOf({ userId: [USER] }), { userId: "required" });
  assert.deepEqual(errorsOf({ userId: USER, subscriptionId: "x" }), { subscriptionId: "invalid" });
  assert.deepEqual(errorsOf({ userId: USER, subscriptionId: [SUB], dryRun: false }), {
    subscriptionId: "invalid",
  });
  assert.deepEqual(errorsOf({ userId: USER, dryRun: "false" }), { dryRun: "invalid" });
  assert.deepEqual(errorsOf({ userId: USER, dryRun: 0 }), { dryRun: "invalid" });
});
