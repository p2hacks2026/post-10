import assert from "node:assert/strict";
import {
  CONSENT_FIELDS_VERSION,
  CONSENT_NOTICE_VERSION,
  type LlmMode,
  type OtugeConfig,
  parseLiveUsers,
} from "../_shared/config.ts";
import type { FortuneInput } from "./fortune-provider.ts";
import { generateFortuneForUser } from "./generate-for-user.ts";
import {
  dispatchDaily,
  type Generate,
  removeQueuedFiles,
  type RpcResult,
  runDailyBatch,
  type ScheduleOptions,
} from "./schedule.ts";

type Handler = (args: Record<string, unknown>) => RpcResult | Error;

function fakeRpc(handlers: Record<string, Handler>) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const rpc = (fn: string, args: Record<string, unknown> = {}) => {
    calls.push({ fn, args });
    const handler = handlers[fn];
    if (!handler) return Promise.resolve({ data: null, error: { message: `unexpected ${fn}` } });
    const result = handler(args);
    return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
  };
  return { rpc, calls, names: () => calls.map((call) => call.fn) };
}

const claim = {
  claimed: true,
  slot_id: "slot-1",
  generation: 3,
  run_token: "token-1",
  profile_snapshot: { occupation: "架空の研究職", about: "散歩が好き", gender: "その他", age: 34 },
  pose_description: "足元を見る",
  draft_body: "駅の階段で、ふと足元を見つめている。",
  target_date: "2026-12-13",
  target_time: "18:05",
};

function options(
  rpc: ScheduleOptions["rpc"],
  generate: Generate,
  extra: Partial<ScheduleOptions> = {},
): ScheduleOptions {
  return {
    rpc,
    generate,
    storage: { remove: () => Promise.resolve({ error: null }) },
    consent: { noticeVersion: CONSENT_NOTICE_VERSION, fieldsVersion: CONSENT_FIELDS_VERSION },
    ...extra,
  };
}

const mockLlm = () => {
  const inputs: FortuneInput[] = [];
  const users: string[] = [];
  const generate: Generate = (userId, input) => {
    users.push(userId);
    inputs.push(input);
    return Promise.resolve(
      input.consentValid
        ? { body: "帰り道で看板を見上げている。", bodySource: "llm", llmErrorCode: null }
        : null,
    );
  };
  return { generate, inputs, users };
};

Deno.test("daily run: claim, pre-send check, mock LLM, confirm with the simulated clock", async () => {
  const { rpc, calls, names } = fakeRpc({
    claim_daily_fortune_slot: () => ({ data: claim, error: null }),
    daily_fortune_can_generate: () => ({ data: true, error: null }),
    complete_daily_fortune_slot: () => ({ data: { completed: true, published: false }, error: null }),
  });
  const llm = mockLlm();
  const now = "2026-12-12T08:20:00.000Z";
  const result = await dispatchDaily("user-1", options(rpc, llm.generate, { now }));

  assert.equal(result, "ready");
  assert.deepEqual(names(), [
    "claim_daily_fortune_slot",
    "daily_fortune_can_generate",
    "complete_daily_fortune_slot",
  ]);
  for (const call of calls) assert.equal(call.args.p_now, now);
  assert.equal(llm.inputs.length, 1);
  assert.equal(llm.inputs[0].slotKind, "daily");
  assert.equal(llm.inputs[0].targetDate, "2026-12-13");
  assert.equal(llm.inputs[0].targetTime, "18:05");
  assert.deepEqual(llm.users, ["user-1"], "the slot owner is passed to the generator");
  assert.deepEqual(llm.inputs[0].profile, claim.profile_snapshot, "gender and age reach the generator");
  const complete = calls[2].args;
  assert.equal(complete.p_run_token, "token-1");
  assert.equal(complete.p_generation, 3);
  assert.equal(complete.p_body_source, "llm");
});

Deno.test("without a simulated clock the DB clock is used (no p_now is sent)", async () => {
  const { rpc, calls } = fakeRpc({
    claim_daily_fortune_slot: () => ({ data: { claimed: false, reason: "too_early" }, error: null }),
  });
  assert.equal(await dispatchDaily("user-1", options(rpc, mockLlm().generate)), "skipped");
  assert.equal("p_now" in calls[0].args, false);
});

Deno.test("no claim (duplicate run, stopped, before start) -> the LLM is never called", async () => {
  const { rpc, names } = fakeRpc({
    claim_daily_fortune_slot: () => ({ data: { claimed: false, reason: "not_scheduled" }, error: null }),
  });
  const llm = mockLlm();
  assert.equal(await dispatchDaily("user-1", options(rpc, llm.generate)), "skipped");
  assert.equal(llm.inputs.length, 0);
  assert.deepEqual(names(), ["claim_daily_fortune_slot"]);
});

Deno.test("pre-send check fails (stopped during the run) -> nothing is sent and the run is failed", async () => {
  const { rpc, names } = fakeRpc({
    claim_daily_fortune_slot: () => ({ data: claim, error: null }),
    daily_fortune_can_generate: () => ({ data: false, error: null }),
    fail_daily_fortune_slot: () => ({ data: { failed: false, reason: "stale_run" }, error: null }),
  });
  let sent = 0;
  const generate: Generate = (_userId, input) => {
    if (input.consentValid) sent++;
    return Promise.resolve(null);
  };
  assert.equal(await dispatchDaily("user-1", options(rpc, generate)), "skipped");
  assert.equal(sent, 0);
  assert.deepEqual(names(), [
    "claim_daily_fortune_slot",
    "daily_fortune_can_generate",
    "fail_daily_fortune_slot",
  ]);
});

Deno.test("a result rejected by the DB (old generation) is not retried or resent", async () => {
  const { rpc, names } = fakeRpc({
    claim_daily_fortune_slot: () => ({ data: claim, error: null }),
    daily_fortune_can_generate: () => ({ data: true, error: null }),
    complete_daily_fortune_slot: () => ({ data: { completed: false, reason: "stale_run" }, error: null }),
  });
  const llm = mockLlm();
  assert.equal(await dispatchDaily("user-1", options(rpc, llm.generate)), "skipped");
  assert.equal(llm.inputs.length, 1);
  assert.equal(names().filter((name) => name === "claim_daily_fortune_slot").length, 1);
});

Deno.test("an error after the claim marks the run failed once and is reported, never resent", async () => {
  const { rpc, names } = fakeRpc({
    claim_daily_fortune_slot: () => ({ data: claim, error: null }),
    daily_fortune_can_generate: () => ({ data: true, error: null }),
    complete_daily_fortune_slot: () => ({ data: null, error: { code: "08006" } }),
    fail_daily_fortune_slot: () => ({ data: { failed: true }, error: null }),
  });
  const llm = mockLlm();
  await assert.rejects(() => dispatchDaily("user-1", options(rpc, llm.generate)));
  assert.equal(llm.inputs.length, 1);
  assert.equal(names().at(-1), "fail_daily_fortune_slot");
});

Deno.test("batch: maintenance, claims, garbage collection and file removal; one user's error does not stop the others", async () => {
  const removed: { bucket: string; keys: string[] }[] = [];
  const { rpc, calls, names } = fakeRpc({
    run_daily_fortune_maintenance: () => ({
      data: { published: 1, discarded: 2, reserved: 3 },
      error: null,
    }),
    list_claimable_daily_fortune_users: () => ({ data: ["user-ok", "user-bad"], error: null }),
    claim_daily_fortune_slot: (args) =>
      args.p_user_id === "user-bad"
        ? { data: null, error: { code: "40001" } }
        : { data: claim, error: null },
    daily_fortune_can_generate: () => ({ data: true, error: null }),
    complete_daily_fortune_slot: () => ({ data: { completed: true, published: true }, error: null }),
    collect_fortune_garbage: () => ({ data: 1, error: null }),
    list_safe_storage_deletions: () => ({
      data: [
        { id: 1, bucket_id: "fortune-images", object_key: "u/old.png" },
        { id: 2, bucket_id: "avatars", object_key: "u/old.gvrm" },
      ],
      error: null,
    }),
    ack_storage_deletions: () => ({ data: 1, error: null }),
  });
  const now = "2026-12-12T09:00:00.000Z";
  const report = await runDailyBatch(options(rpc, mockLlm().generate, {
    now,
    storage: {
      remove: (bucket, keys) => {
        removed.push({ bucket, keys });
        return Promise.resolve({ error: null });
      },
    },
  }));

  assert.deepEqual(report.maintenance, { published: 1, discarded: 2, reserved: 3 });
  assert.equal(report.generated, 1);
  assert.equal(report.publishedOnComplete, 1);
  assert.equal(report.errors, 1);
  assert.equal(report.collectedUsers, 1);
  assert.equal(report.removedFiles, 2);
  assert.deepEqual(removed, [
    { bucket: "fortune-images", keys: ["u/old.png"] },
    { bucket: "avatars", keys: ["u/old.gvrm"] },
  ]);
  assert.equal(names()[0], "run_daily_fortune_maintenance");
  assert.equal(calls.find((call) => call.fn === "run_daily_fortune_maintenance")?.args.p_now, now);
  // The publish step and the batch filter use the same consent version as claim/complete (config.ts).
  for (const fn of ["run_daily_fortune_maintenance", "list_claimable_daily_fortune_users"]) {
    const args = calls.find((call) => call.fn === fn)?.args;
    assert.equal(args?.p_required_notice_version, CONSENT_NOTICE_VERSION, fn);
    assert.equal(args?.p_required_fields_version, CONSENT_FIELDS_VERSION, fn);
  }
});

Deno.test("files are acknowledged only after the Storage API removed them", async () => {
  const { rpc, names } = fakeRpc({
    list_safe_storage_deletions: () => ({
      data: [{ id: 7, bucket_id: "avatars", object_key: "u/a.gvrm" }],
      error: null,
    }),
  });
  const removed = await removeQueuedFiles(options(rpc, mockLlm().generate, {
    storage: { remove: () => Promise.resolve({ error: { message: "down" } }) },
  }));
  assert.equal(removed, 0);
  assert.deepEqual(names(), ["list_safe_storage_deletions"]);
});

Deno.test("a failed maintenance step is counted and the later steps still run", async () => {
  const { rpc, names } = fakeRpc({
    run_daily_fortune_maintenance: () => new Error("network"),
    list_claimable_daily_fortune_users: () => ({ data: [], error: null }),
    collect_fortune_garbage: () => ({ data: 0, error: null }),
    list_safe_storage_deletions: () => ({ data: [], error: null }),
  });
  const report = await runDailyBatch(options(rpc, mockLlm().generate));
  assert.equal(report.errors, 1);
  assert.deepEqual(names(), [
    "run_daily_fortune_maintenance",
    "list_claimable_daily_fortune_users",
    "collect_fortune_garbage",
    "list_safe_storage_deletions",
  ]);
});

// ---------------------------------------------------------------------------
// Per-user OpenAI opt-in (OTUGE_LLM_LIVE_USER_IDS), same entry point as the initial run
// ---------------------------------------------------------------------------

// Fictional users: "listed" is in the live list, "unlisted" is not, "oldConsent" agreed only to
// 2026-12-08.v1, "incomplete" has no gender/birth date. The fake DB follows the 0006/0007 contract:
// the claim refuses old consent and incomplete profiles, so the adapter is never reached for them.
const listed = "0f0e0d0c-0b0a-4908-8706-050403020100";
const unlisted = "99999999-8888-4777-8666-555555555555";
const oldConsent = "22222222-3333-4444-8555-666666666666";
const incomplete = "33333333-4444-4555-8666-777777777777";
const LIVE_BODY = "改札の前で、手を振る相手を探している。";

function dailyDb() {
  const consentOf: Record<string, string> = {
    [listed]: CONSENT_NOTICE_VERSION,
    [unlisted]: CONSENT_NOTICE_VERSION,
    [oldConsent]: "2026-12-08.v1",
    [incomplete]: CONSENT_NOTICE_VERSION,
  };
  const valid = (userId: string, args: Record<string, unknown>) =>
    consentOf[userId] === args.p_required_notice_version &&
    args.p_required_fields_version === CONSENT_FIELDS_VERSION;
  const published: Record<string, { body: string; source: string }> = {};
  const { rpc } = fakeRpc({
    run_daily_fortune_maintenance: () => ({ data: { published: 0, discarded: 0, reserved: 4 }, error: null }),
    // The real list filters old consent / incomplete profiles before the limit (0007); returning them
    // here checks that the claim still refuses them (defence in depth).
    list_claimable_daily_fortune_users: () => ({
      data: [listed, unlisted, oldConsent, incomplete],
      error: null,
    }),
    claim_daily_fortune_slot: (args) => {
      const userId = String(args.p_user_id);
      if (!valid(userId, args)) return { data: { claimed: false, reason: "consent_invalid" }, error: null };
      if (userId === incomplete) {
        return { data: { claimed: false, reason: "missing_requirements" }, error: null };
      }
      return { data: { ...claim, slot_id: `slot-${userId}`, run_token: `token-${userId}` }, error: null };
    },
    daily_fortune_can_generate: (args) => ({ data: valid(String(args.p_user_id), args), error: null }),
    complete_daily_fortune_slot: (args) => {
      published[String(args.p_user_id)] = { body: String(args.p_body), source: String(args.p_body_source) };
      return { data: { completed: true, published: false }, error: null };
    },
    fail_daily_fortune_slot: () => ({ data: { failed: true }, error: null }),
    collect_fortune_garbage: () => ({ data: 0, error: null }),
    list_safe_storage_deletions: () => ({ data: [], error: null }),
  });
  return { rpc, published };
}

async function dailyBatch(mode: LlmMode, raw: string | undefined) {
  const db = dailyDb();
  const requests: Record<string, unknown>[] = [];
  const fetcher: typeof fetch = (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return Promise.resolve(Response.json({
      status: "completed",
      output: [{
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: JSON.stringify({ fortune: LIVE_BODY }) }],
      }],
    }));
  };
  const llm = { mode, model: "gpt-6-luna", liveUsers: parseLiveUsers(raw) } as OtugeConfig["llm"];
  const report = await runDailyBatch(options(db.rpc, (userId, input) =>
    generateFortuneForUser(input, { llm, userId, apiKey: "fixture-key", fetcher })));
  return { ...db, requests, report };
}

Deno.test("daily batch, live with one listed user: exactly one OpenAI request, unlisted users send zero", async () => {
  const run = await dailyBatch("live", listed);
  assert.equal(run.requests.length, 1);
  assert.deepEqual(run.published[listed], { body: LIVE_BODY, source: "llm" });
  // The unlisted user still gets a body, from the mock (no external request).
  assert.equal(run.published[unlisted]?.source, "llm");
  assert.notEqual(run.published[unlisted]?.body, LIVE_BODY);
  // Old consent and an incomplete profile: no claim, no body, no request.
  assert.equal(run.published[oldConsent], undefined);
  assert.equal(run.published[incomplete], undefined);
  assert.equal(run.report.errors, 0);
});

Deno.test("daily batch request carries gender and age but never the birth date", async () => {
  const run = await dailyBatch("live", listed);
  const input = JSON.parse(String(run.requests[0].input));
  assert.equal(input.gender, "その他");
  assert.equal(input.age, 34);
  const raw = JSON.stringify(run.requests[0]).toLowerCase();
  for (const word of ["birth", "1992-", "email", "gvrm"]) assert.ok(!raw.includes(word), word);
});

Deno.test("daily batch, mock mode or live without a list: zero OpenAI requests", async () => {
  for (const [mode, raw] of [["mock", listed], ["mock", "ALL"], ["live", undefined]] as const) {
    const run = await dailyBatch(mode, raw);
    assert.equal(run.requests.length, 0, `${mode} ${raw}`);
  }
});

Deno.test("daily batch, live with ALL: every eligible user, never old consent or incomplete profiles", async () => {
  const run = await dailyBatch("live", "ALL");
  assert.equal(run.requests.length, 2);
  assert.deepEqual(Object.keys(run.published).sort(), [listed, unlisted].sort());
});

Deno.test("daily batch, live with a malformed list: zero requests (draft fallback)", async () => {
  const run = await dailyBatch("live", "not-a-uuid");
  assert.equal(run.requests.length, 0);
  assert.equal(run.published[listed]?.source, "fallback_draft");
});
