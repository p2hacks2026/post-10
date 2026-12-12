import assert from "node:assert/strict";
import { type LiveUsers, parseLiveUsers, resolveLlmRoute } from "./config.ts";

const tester = "0f0e0d0c-0b0a-4908-8706-050403020100";
const second = "11111111-2222-4333-8444-555555555555";
const other = "99999999-8888-4777-8666-555555555555";

Deno.test("OTUGE_LLM_LIVE_USER_IDS unset, empty or blank: nobody", () => {
  for (const raw of [undefined, "", " ", "\t", " \n "]) {
    assert.deepEqual(parseLiveUsers(raw), { kind: "none" }, JSON.stringify(raw));
  }
});

Deno.test("OTUGE_LLM_LIVE_USER_IDS UUIDs: one or several, trimmed, lower-cased, de-duplicated", () => {
  assert.deepEqual(parseLiveUsers(tester), { kind: "list", ids: [tester] });
  assert.deepEqual(parseLiveUsers(` ${tester.toUpperCase()} , ${second} `), {
    kind: "list",
    ids: [tester, second],
  });
  assert.deepEqual(parseLiveUsers(`${tester},${tester.toUpperCase()}`), {
    kind: "list",
    ids: [tester],
  });
});

Deno.test("OTUGE_LLM_LIVE_USER_IDS ALL only when it stands alone", () => {
  assert.deepEqual(parseLiveUsers("ALL"), { kind: "all" });
  assert.deepEqual(parseLiveUsers("  ALL  "), { kind: "all" });
});

Deno.test("OTUGE_LLM_LIVE_USER_IDS malformed values are configuration errors", () => {
  for (
    const raw of [
      ",",
      " , ",
      ",,",
      `${tester},`,
      `,${tester}`,
      `${tester},,${second}`,
      `ALL,${tester}`,
      `${tester},ALL`,
      "ALL,ALL",
      "ALL,",
      "all",
      "All",
      "*",
      "true",
      "not-a-uuid",
      `${tester},not-a-uuid`,
      tester.slice(0, -1),
      `${tester};${second}`,
      `${tester} ${second}`,
    ]
  ) {
    assert.deepEqual(parseLiveUsers(raw), { kind: "invalid" }, raw);
  }
});

Deno.test("routing: mock mode is always mock, whatever the user list says", () => {
  for (
    const liveUsers of [
      { kind: "none" },
      { kind: "all" },
      { kind: "list", ids: [tester] },
      { kind: "invalid" },
    ] satisfies LiveUsers[]
  ) {
    assert.equal(resolveLlmRoute({ mode: "mock", liveUsers }, tester), "mock", liveUsers.kind);
  }
});

Deno.test("routing: live mode opens only what is listed", () => {
  const live = (liveUsers: LiveUsers, userId: string) =>
    resolveLlmRoute({ mode: "live", liveUsers }, userId);
  assert.equal(live({ kind: "none" }, tester), "mock");
  assert.equal(live({ kind: "list", ids: [tester, second] }, tester), "live");
  assert.equal(live({ kind: "list", ids: [tester, second] }, second), "live");
  assert.equal(live({ kind: "list", ids: [tester] }, tester.toUpperCase()), "live");
  assert.equal(live({ kind: "list", ids: [tester, second] }, other), "mock");
  assert.equal(live({ kind: "all" }, other), "live");
  assert.equal(live({ kind: "invalid" }, tester), "misconfigured");
});
