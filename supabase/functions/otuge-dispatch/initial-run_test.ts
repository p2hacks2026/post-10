import assert from "node:assert/strict";
import {
  CONSENT_FIELDS_VERSION,
  CONSENT_NOTICE_VERSION,
  type LlmMode,
  type OtugeConfig,
  parseLiveUsers,
} from "../_shared/config.ts";
import { dispatchInitial } from "./initial-run.ts";

// Fictional users. "current" agreed to the current consent version, "old" only to 2026-12-08.v1.
const tester = "0f0e0d0c-0b0a-4908-8706-050403020100";
const other = "99999999-8888-4777-8666-555555555555";
const oldConsent = "22222222-3333-4444-8555-666666666666";
const LIVE_BODY = "改札の前で、手を振る相手を探している。";

/**
 * Fake DB with the same contract as the 0006 RPCs: the claim and the preflight refuse a user whose
 * consent is not the required version (no claim means the adapter is never reached).
 */
function fakeDb(consentVersions: Record<string, string>) {
  const published: Record<string, { body: string; source: string }> = {};
  const rpcs: string[] = [];
  const valid = (userId: string, args: Record<string, unknown>) =>
    consentVersions[userId] === args.p_required_notice_version &&
    args.p_required_fields_version === CONSENT_FIELDS_VERSION;
  const admin = {
    rpc(name: string, args: Record<string, unknown>) {
      rpcs.push(name);
      const userId = String(args.p_user_id);
      switch (name) {
        case "claim_initial_fortune_slot":
          return Promise.resolve({
            error: null,
            data: valid(userId, args)
              ? {
                claimed: true,
                slot_id: `slot-${userId}`,
                generation: 1,
                run_token: `token-${userId}`,
                profile_snapshot: {
                  occupation: "架空の研究職",
                  about: "散歩が好き",
                  gender: "その他",
                  age: 34,
                },
                pose_description: "片手を上げて足元を見る",
                draft_body: "駅の改札で、誰かに手を振っている。",
                target_date: "2026-12-11",
                target_time: "13:25",
              }
              : { claimed: false, reason: "consent_invalid" },
          });
        case "initial_fortune_can_generate":
          return Promise.resolve({ error: null, data: valid(userId, args) });
        case "complete_initial_fortune_slot":
          published[userId] = { body: String(args.p_body), source: String(args.p_body_source) };
          return Promise.resolve({ error: null, data: { completed: true } });
        default:
          return Promise.resolve({ error: null, data: null });
      }
    },
  };
  return { admin, published, rpcs };
}

function config(mode: LlmMode, raw: string | undefined): OtugeConfig {
  return {
    consent: { noticeVersion: CONSENT_NOTICE_VERSION, fieldsVersion: CONSENT_FIELDS_VERSION },
    llm: { mode, model: "gpt-6-luna", liveUsers: parseLiveUsers(raw) },
  } as unknown as OtugeConfig;
}

async function dispatchAll(mode: LlmMode, raw: string | undefined) {
  const db = fakeDb({
    [tester]: CONSENT_NOTICE_VERSION,
    [other]: CONSENT_NOTICE_VERSION,
    [oldConsent]: "2026-12-08.v1",
  });
  const requests: string[] = [];
  const fetcher: typeof fetch = (_url, init) => {
    // Record which user's run reached the fake OpenAI (by the frozen draft in the request).
    requests.push(String(init?.body));
    return Promise.resolve(Response.json({
      status: "completed",
      output: [{
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: JSON.stringify({ fortune: LIVE_BODY }) }],
      }],
    }));
  };
  const results: Record<string, boolean> = {};
  for (const userId of [tester, other, oldConsent]) {
    results[userId] = await dispatchInitial(
      db.admin as never,
      userId,
      config(mode, raw),
      { apiKey: "fixture-key", fetcher },
    );
  }
  return { ...db, requests, results };
}

Deno.test("dispatch, mock mode: zero OpenAI requests; old consent is not generated", async () => {
  for (const raw of [undefined, tester, "ALL", ","]) {
    const run = await dispatchAll("mock", raw);
    assert.equal(run.requests.length, 0, String(raw));
    assert.deepEqual(Object.keys(run.published).sort(), [other, tester].sort(), String(raw));
    assert.equal(run.results[oldConsent], false);
  }
});

Deno.test("dispatch, live without a list: zero OpenAI requests", async () => {
  const run = await dispatchAll("live", "  ");
  assert.equal(run.requests.length, 0);
  assert.notEqual(run.published[tester]?.body, LIVE_BODY);
});

Deno.test("dispatch, live with one UUID: exactly one request, for that user only", async () => {
  const run = await dispatchAll("live", tester);
  assert.equal(run.requests.length, 1);
  assert.deepEqual(run.published[tester], { body: LIVE_BODY, source: "llm" });
  assert.notEqual(run.published[other]?.body, LIVE_BODY, "unlisted user stays on the mock");
  assert.equal(run.published[oldConsent], undefined);
});

Deno.test("dispatch, live with ALL: every current-consent user, never the old-consent user", async () => {
  const run = await dispatchAll("live", "ALL");
  assert.equal(run.requests.length, 2);
  assert.deepEqual(run.published[tester], { body: LIVE_BODY, source: "llm" });
  assert.deepEqual(run.published[other], { body: LIVE_BODY, source: "llm" });
  assert.equal(run.results[oldConsent], false);
  assert.equal(run.published[oldConsent], undefined);
});

Deno.test("dispatch, live with the old-consent user listed explicitly: still zero requests", async () => {
  const run = await dispatchAll("live", oldConsent);
  assert.equal(run.requests.length, 0);
  assert.equal(run.published[oldConsent], undefined);
});

Deno.test("dispatch, live with a malformed list: zero requests, drafts published as configuration fallback", async () => {
  const original = console.error;
  console.error = () => {};
  try {
    for (const raw of [`ALL,${tester}`, ",", "all"]) {
      const run = await dispatchAll("live", raw);
      assert.equal(run.requests.length, 0, raw);
      assert.equal(run.published[tester]?.source, "fallback_draft", raw);
      assert.equal(run.published[oldConsent], undefined, raw);
    }
  } finally {
    console.error = original;
  }
});
