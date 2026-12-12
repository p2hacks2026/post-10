import assert from "node:assert/strict";
import { type LiveUsers, parseLiveUsers } from "../_shared/config.ts";
import type { FortuneInput } from "./fortune-provider.ts";
import { generateFortuneForUser } from "./generate-for-user.ts";

const tester = "0f0e0d0c-0b0a-4908-8706-050403020100";
const other = "99999999-8888-4777-8666-555555555555";

// Fictional input; the body returned by the fake OpenAI is not one of the mock bodies.
const input: FortuneInput = {
  slotKind: "initial",
  consentValid: true,
  profile: { occupation: "架空の研究職", about: "散歩が好き", gender: "その他", age: 34 },
  poseDescription: "片手を上げて足元を見る",
  draftBody: "駅の改札で、誰かに手を振っている。",
  targetDate: "2026-12-11",
  targetTime: "13:25",
};
const LIVE_BODY = "改札の前で、手を振る相手を探している。";

/** Fake OpenAI: counts requests and answers like the Responses API. */
function fakeOpenAi() {
  const calls: string[] = [];
  const fetcher: typeof fetch = (url) => {
    calls.push(String(url));
    return Promise.resolve(Response.json({
      status: "completed",
      output: [{
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: JSON.stringify({ fortune: LIVE_BODY }) }],
      }],
    }));
  };
  return { calls, fetcher };
}

async function run(
  mode: "mock" | "live",
  liveUsers: LiveUsers,
  userId: string,
  overrides: Partial<FortuneInput> = {},
) {
  const openai = fakeOpenAi();
  const result = await generateFortuneForUser({ ...input, ...overrides }, {
    llm: { mode, model: "gpt-6-luna", liveUsers },
    userId,
    apiKey: "fixture-key",
    fetcher: openai.fetcher,
  });
  return { result, requests: openai.calls.length };
}

Deno.test("mock mode never calls OpenAI, for any user list", async () => {
  for (
    const raw of [undefined, "", tester, `${tester},${other}`, "ALL", ",", `ALL,${tester}`]
  ) {
    const { result, requests } = await run("mock", parseLiveUsers(raw), tester);
    assert.equal(requests, 0, String(raw));
    assert.equal(result?.bodySource, "llm", String(raw));
    assert.notEqual(result?.body, LIVE_BODY, String(raw));
  }
});

Deno.test("live mode without a user list: zero requests for everyone", async () => {
  for (const raw of [undefined, "", "   "]) {
    for (const userId of [tester, other]) {
      const { result, requests } = await run("live", parseLiveUsers(raw), userId);
      assert.equal(requests, 0, `${String(raw)} ${userId}`);
      assert.notEqual(result?.body, LIVE_BODY);
    }
  }
});

Deno.test("live mode with UUIDs: only listed users reach OpenAI", async () => {
  const second = "11111111-2222-4333-8444-555555555555";
  const list = parseLiveUsers(`${tester}, ${second}`);
  for (const userId of [tester, second]) {
    const listed = await run("live", list, userId);
    assert.equal(listed.requests, 1, userId);
    assert.deepEqual(listed.result, { body: LIVE_BODY, bodySource: "llm", llmErrorCode: null });
  }
  const unlisted = await run("live", list, other);
  assert.equal(unlisted.requests, 0);
  assert.notEqual(unlisted.result?.body, LIVE_BODY);
});

Deno.test("live mode with ALL: any eligible user reaches OpenAI", async () => {
  for (const userId of [tester, other]) {
    const { result, requests } = await run("live", parseLiveUsers("ALL"), userId);
    assert.equal(requests, 1);
    assert.equal(result?.body, LIVE_BODY);
  }
});

Deno.test("no valid consent (e.g. old consent version): nothing is sent even with ALL or a listed user", async () => {
  for (const raw of ["ALL", tester]) {
    const { result, requests } = await run("live", parseLiveUsers(raw), tester, {
      consentValid: false,
    });
    assert.equal(requests, 0, raw);
    assert.equal(result, null, raw);
  }
});

Deno.test("malformed user list in live mode: zero requests, draft fallback as configuration error", async () => {
  const alerts: string[] = [];
  const original = console.error;
  console.error = (line: string) => alerts.push(line);
  try {
    for (const raw of [",", `ALL,${tester}`, "all", `${tester},,${other}`, "bad"]) {
      const { result, requests } = await run("live", parseLiveUsers(raw), tester);
      assert.equal(requests, 0, raw);
      assert.deepEqual(result, {
        body: input.draftBody,
        bodySource: "fallback_draft",
        llmErrorCode: "configuration",
      }, raw);
    }
  } finally {
    console.error = original;
  }
  assert.ok(alerts.some((line) => line.includes("llm_live_users_invalid")));
  // Alerts carry no user id, key or profile value.
  for (const line of alerts) {
    for (const secret of [tester, other, "fixture-key", "架空の研究職"]) {
      assert.ok(!line.includes(secret), line);
    }
  }
});

Deno.test("the API key is never handed to the adapter on the mock route", async () => {
  const seen: (string | null)[] = [];
  const fetcher: typeof fetch = (_url, init) => {
    seen.push(new Headers(init?.headers).get("authorization"));
    return Promise.reject(new Error("unexpected"));
  };
  await generateFortuneForUser(input, {
    llm: { mode: "live", model: "gpt-6-luna", liveUsers: { kind: "list", ids: [tester] } },
    userId: other,
    apiKey: "fixture-key",
    fetcher,
  });
  assert.deepEqual(seen, []);
});

Deno.test("generation code calls the adapter only through generateFortuneForUser", async () => {
  // Guard for new runs (e.g. daily generation): calling generateFortune directly would skip the
  // per-user OpenAI opt-in.
  const dir = new URL(".", import.meta.url);
  const allowed = new Set(["fortune-provider.ts", "generate-for-user.ts"]);
  for await (const entry of Deno.readDir(dir)) {
    if (!entry.isFile || !entry.name.endsWith(".ts") || entry.name.endsWith("_test.ts")) continue;
    if (allowed.has(entry.name)) continue;
    const source = await Deno.readTextFile(new URL(entry.name, dir));
    // Covers generateFortune and generateFortuneWithTelemetry, not generateFortuneForUser.
    assert.doesNotMatch(source, /\bgenerateFortune(?!ForUser\b)\w*\s*\(/, entry.name);
  }
});
