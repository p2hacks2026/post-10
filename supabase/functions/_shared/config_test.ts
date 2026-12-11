import assert from "node:assert/strict";
import { ConfigError, llmModeForUser, parseLiveUserIds } from "./config.ts";

const tester = "0f0e0d0c-0b0a-4908-8706-050403020100";
const other = "11111111-2222-4333-8444-555555555555";

Deno.test("OTUGE_LLM_LIVE_USER_IDS: unset or empty means no restriction", () => {
  assert.equal(parseLiveUserIds(undefined), null);
  assert.equal(parseLiveUserIds(""), null);
  assert.equal(parseLiveUserIds(" , "), null);
});

Deno.test("OTUGE_LLM_LIVE_USER_IDS: UUIDs only, normalized to lower case", () => {
  assert.deepEqual(parseLiveUserIds(` ${tester.toUpperCase()} ,${other}`), [tester, other]);
  assert.throws(() => parseLiveUserIds(`${tester},not-a-uuid`), ConfigError);
});

Deno.test("only listed users go live; mock mode never goes live", () => {
  assert.equal(llmModeForUser({ mode: "live", liveUserIds: [tester] }, tester), "live");
  assert.equal(llmModeForUser({ mode: "live", liveUserIds: [tester] }, tester.toUpperCase()), "live");
  assert.equal(llmModeForUser({ mode: "live", liveUserIds: [tester] }, other), "mock");
  assert.equal(llmModeForUser({ mode: "live", liveUserIds: null }, other), "live");
  assert.equal(llmModeForUser({ mode: "mock", liveUserIds: [tester] }, tester), "mock");
  assert.equal(llmModeForUser({ mode: "mock", liveUserIds: null }, other), "mock");
});
