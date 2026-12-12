// Structured LLM route log ([OTUGE_LLM]): every route is identifiable, and no line carries a user
// id, key, profile value, prompt, input or generated body. Fake fetch and fictional data only.
import assert from "node:assert/strict";
import {
  CONSENT_FIELDS_VERSION,
  CONSENT_NOTICE_VERSION,
  type LiveUsers,
  type OtugeConfig,
  parseLiveUsers,
} from "../_shared/config.ts";
import { FORTUNE_INSTRUCTIONS, type FortuneInput } from "./fortune-provider.ts";
import { generateFortuneForUser } from "./generate-for-user.ts";
import { dispatchInitial } from "./initial-run.ts";
import { formatLlmLog, LLM_LOG_TAG, LOGGABLE_MODELS } from "./llm-log.ts";
import { runDailyBatch } from "./schedule.ts";

const tester = "0f0e0d0c-0b0a-4908-8706-050403020100";
const other = "99999999-8888-4777-8666-555555555555";
const API_KEY = "sk-fixture-not-a-real-key-123456";
const LIVE_BODY = "改札の前で、手を振る相手を探している。";

const input: FortuneInput = {
  slotKind: "initial",
  consentValid: true,
  profile: {
    occupation: "架空の灯台守",
    about: "週末は架空の島で凧を揚げている",
    gender: "その他",
    age: 41,
  },
  poseDescription: "架空ポーズ: 両手で四角を作る",
  draftBody: "架空の原案: 窓辺で空を見上げている。",
  targetDate: "2026-12-14",
  targetTime: "13:25",
};

// Strings that must never appear in any log line.
const FORBIDDEN = [
  tester,
  other,
  API_KEY,
  "Bearer",
  "authorization",
  input.profile.occupation,
  input.profile.about,
  input.poseDescription,
  input.draftBody,
  LIVE_BODY,
  FORTUNE_INSTRUCTIONS.slice(0, 20),
  input.targetDate,
  input.targetTime,
  "その他",
  "private upstream echo",
  "fixture-user-email@example.test",
  "fixture/avatar.gvrm",
];
const ALLOWED_KEYS = new Set([
  "tag",
  "event",
  "slotKind",
  "route",
  "result",
  "model",
  "sent",
  "durationMs",
  "errorCode",
  "httpStatus",
  "inputTokens",
  "outputTokens",
]);

function completed(fortune: string, usage?: Record<string, unknown>) {
  return Response.json({
    status: "completed",
    output: [{
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: JSON.stringify({ fortune }) }],
    }],
    ...(usage ? { usage } : {}),
  });
}

type Fetcher = typeof fetch;
const fetchers: Record<string, Fetcher> = {
  ok: () =>
    Promise.resolve(completed(LIVE_BODY, { input_tokens: 812, output_tokens: 23, total_tokens: 835 })),
  okNoUsage: () => Promise.resolve(completed(LIVE_BODY)),
  invalid: () =>
    Promise.resolve(completed("明日のあなたは、小さな発見をするでしょう。", {
      input_tokens: 800,
      output_tokens: 30,
    })),
  http500: () => Promise.resolve(new Response("private upstream echo", { status: 500 })),
  http401: () => Promise.resolve(new Response("private upstream echo", { status: 401 })),
  network: () => Promise.reject(new Error(`private upstream echo ${API_KEY}`)),
  hang: (_url, init) =>
    new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error("no abort")), 1000);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(init.signal?.reason);
      }, { once: true });
    }),
};

/** Lines of the capture in progress (lets a fake fetch see what was logged before the request). */
let currentLogs: string[] = [];

/** Captures console.log / console.error while fn runs. */
async function capture<T>(fn: () => Promise<T>) {
  const logs: string[] = [];
  currentLogs = logs;
  const alerts: string[] = [];
  const { log, error } = console;
  console.log = (line: unknown) => logs.push(String(line));
  console.error = (line: unknown) => alerts.push(String(line));
  try {
    const value = await fn();
    return { value, logs, alerts };
  } finally {
    console.log = log;
    console.error = error;
  }
}

function assertClean(lines: string[]) {
  for (const line of lines) {
    for (const secret of FORBIDDEN) {
      assert.ok(!line.includes(secret), `log line leaks "${secret}": ${line}`);
    }
  }
}

function llmLines(logs: string[]) {
  const lines = logs.filter((line) => line.includes(LLM_LOG_TAG));
  for (const line of lines) {
    for (const key of Object.keys(JSON.parse(line))) {
      assert.ok(ALLOWED_KEYS.has(key), `unexpected key ${key}: ${line}`);
    }
  }
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function generate(
  mode: "mock" | "live",
  liveUsers: LiveUsers,
  options: {
    userId?: string;
    fetcher?: Fetcher;
    apiKey?: string;
    overrides?: Partial<FortuneInput>;
    timeoutMs?: number;
  } = {},
) {
  let requests = 0;
  const fetcher: Fetcher = (url, init) => {
    requests++;
    return (options.fetcher ?? fetchers.ok)(url, init);
  };
  // Extra fields that a careless caller might attach must not reach the log either.
  const sloppy = {
    ...input,
    ...options.overrides,
    profile: { ...input.profile, email: "fixture-user-email@example.test" },
    avatarObjectKey: "fixture/avatar.gvrm",
  } as FortuneInput;
  const run = await capture(() =>
    generateFortuneForUser(sloppy, {
      llm: { mode, model: "gpt-6-luna", liveUsers },
      userId: options.userId ?? tester,
      apiKey: "apiKey" in options ? options.apiKey : API_KEY,
      fetcher,
      timeoutMs: options.timeoutMs,
    })
  );
  assertClean([...run.logs, ...run.alerts]);
  return { ...run, requests, lines: llmLines(run.logs) };
}

const listed = () => parseLiveUsers(tester);

function summary(lines: Record<string, unknown>[]) {
  const found = lines.filter((line) => line.event === "llm_generation");
  assert.equal(found.length, 1, JSON.stringify(lines));
  const { durationMs, ...rest } = found[0];
  if (durationMs !== undefined) {
    assert.ok(Number.isInteger(durationMs) && (durationMs as number) >= 0);
  }
  return { line: rest, durationMs };
}
const attempts = (lines: Record<string, unknown>[]) =>
  lines.filter((line) => line.event === "llm_live_attempt");

Deno.test("mock: one llm_generation line, no attempt, no request, no model or tokens", async () => {
  for (const raw of [undefined, tester, "ALL"]) {
    const run = await generate("mock", parseLiveUsers(raw));
    assert.equal(run.requests, 0);
    assert.equal(attempts(run.lines).length, 0);
    const { line, durationMs } = summary(run.lines);
    assert.deepEqual(line, {
      tag: LLM_LOG_TAG,
      event: "llm_generation",
      slotKind: "initial",
      route: "mock",
      result: "mock_generated",
      sent: false,
    });
    assert.equal(durationMs, undefined);
    assert.deepEqual(run.alerts, []);
  }
});

Deno.test("live accepted: attempt line before the request, then live_accepted with API token counts", async () => {
  const order: string[] = [];
  const run = await generate("live", listed(), {
    fetcher: (url, init) => {
      // The attempt line is already written when the request starts.
      order.push(`attempts logged: ${currentLogs.filter((l) => l.includes("llm_live_attempt")).length}`);
      return fetchers.ok(url, init);
    },
  });
  assert.equal(run.requests, 1);
  assert.deepEqual(run.value, { body: LIVE_BODY, bodySource: "llm", llmErrorCode: null });
  assert.deepEqual(attempts(run.lines), [{
    tag: LLM_LOG_TAG,
    event: "llm_live_attempt",
    slotKind: "initial",
    route: "live",
    model: "gpt-6-luna",
  }]);
  const { line, durationMs } = summary(run.lines);
  assert.deepEqual(line, {
    tag: LLM_LOG_TAG,
    event: "llm_generation",
    slotKind: "initial",
    route: "live",
    result: "live_accepted",
    model: "gpt-6-luna",
    sent: true,
    inputTokens: 812,
    outputTokens: 23,
  });
  assert.equal(typeof durationMs, "number");
  assert.deepEqual(run.alerts, []);
  assert.deepEqual(order, ["attempts logged: 1"]);
});
Deno.test("live accepted without usage: token counts are left out, never invented", async () => {
  const run = await generate("live", listed(), { fetcher: fetchers.okNoUsage });
  const { line } = summary(run.lines);
  assert.equal(line.result, "live_accepted");
  assert.ok(!("inputTokens" in line) && !("outputTokens" in line), JSON.stringify(line));
});

const failures: {
  name: string;
  fetcher: Fetcher;
  errorCode: string;
  httpStatus?: number;
  tokens?: boolean;
}[] = [
  { name: "timeout", fetcher: fetchers.hang, errorCode: "timeout" },
  { name: "HTTP 500", fetcher: fetchers.http500, errorCode: "upstream", httpStatus: 500 },
  { name: "HTTP 401", fetcher: fetchers.http401, errorCode: "upstream_auth", httpStatus: 401 },
  { name: "network error", fetcher: fetchers.network, errorCode: "upstream" },
  { name: "invalid output", fetcher: fetchers.invalid, errorCode: "invalid_output", tokens: true },
];

for (const { name, fetcher, errorCode, httpStatus, tokens } of failures) {
  Deno.test(`live ${name}: attempt + fallback_draft (sent: true) + existing alert`, async () => {
    const run = await generate("live", listed(), { fetcher, timeoutMs: 20 });
    assert.equal(run.requests, 1);
    assert.equal(run.value?.bodySource, "fallback_draft");
    assert.equal(attempts(run.lines).length, 1);
    const { line, durationMs } = summary(run.lines);
    assert.deepEqual(line, {
      tag: LLM_LOG_TAG,
      event: "llm_generation",
      slotKind: "initial",
      route: "live",
      result: "fallback_draft",
      model: "gpt-6-luna",
      sent: true,
      errorCode,
      ...(httpStatus ? { httpStatus } : {}),
      ...(tokens ? { inputTokens: 800, outputTokens: 30 } : {}),
    });
    assert.equal(typeof durationMs, "number");
    assert.deepEqual(run.alerts.map((alert) => JSON.parse(alert).event), ["llm_fallback"]);
  });
}

Deno.test("live without API key: configuration fallback, sent: false, zero requests", async () => {
  for (const apiKey of [undefined, "", "   "]) {
    const run = await generate("live", listed(), { apiKey });
    assert.equal(run.requests, 0);
    assert.equal(attempts(run.lines).length, 0);
    const { line, durationMs } = summary(run.lines);
    assert.deepEqual(line, {
      tag: LLM_LOG_TAG,
      event: "llm_generation",
      slotKind: "initial",
      route: "live",
      result: "fallback_draft",
      model: "gpt-6-luna",
      sent: false,
      errorCode: "configuration",
    });
    assert.equal(durationMs, undefined);
  }
});

Deno.test("live, user not listed: mock route, zero requests, the key never leaves", async () => {
  const run = await generate("live", listed(), { userId: other });
  assert.equal(run.requests, 0);
  assert.equal(summary(run.lines).line.route, "mock");
  assert.equal(summary(run.lines).line.result, "mock_generated");
});

Deno.test("live with an empty list: everyone stays on the mock route", async () => {
  const run = await generate("live", parseLiveUsers(""));
  assert.equal(run.requests, 0);
  assert.equal(summary(run.lines).line.route, "mock");
});

Deno.test("invalid list: misconfigured route, configuration fallback, zero requests", async () => {
  const run = await generate("live", parseLiveUsers(`ALL,${tester}`));
  assert.equal(run.requests, 0);
  const { line } = summary(run.lines);
  assert.deepEqual(line, {
    tag: LLM_LOG_TAG,
    event: "llm_generation",
    slotKind: "initial",
    route: "misconfigured",
    result: "fallback_draft",
    model: "gpt-6-luna",
    sent: false,
    errorCode: "configuration",
  });
  assert.deepEqual(
    run.alerts.map((alert) => JSON.parse(alert).event),
    ["llm_live_users_invalid", "llm_fallback"],
  );
});

Deno.test("consent invalid: consent_invalid line, nothing generated, nothing sent", async () => {
  for (const [mode, raw] of [["live", "ALL"], ["live", tester], ["mock", undefined]] as const) {
    const run = await generate(mode, parseLiveUsers(raw), { overrides: { consentValid: false } });
    assert.equal(run.requests, 0);
    assert.equal(run.value, null);
    assert.equal(attempts(run.lines).length, 0);
    const { line } = summary(run.lines);
    assert.equal(line.result, "consent_invalid");
    assert.equal(line.sent, false);
    assert.ok(!("errorCode" in line));
  }
});

Deno.test("daily slot kind is logged as daily", async () => {
  const run = await generate("live", listed(), { overrides: { slotKind: "daily" } });
  assert.equal(attempts(run.lines)[0].slotKind, "daily");
  assert.equal(summary(run.lines).line.slotKind, "daily");
});

// ---- Both production paths (initial run and daily batch) through the real wiring ----

const claim = {
  claimed: true,
  slot_id: "slot-fixture",
  generation: 1,
  run_token: "token-fixture",
  profile_snapshot: input.profile,
  pose_description: input.poseDescription,
  draft_body: input.draftBody,
  target_date: input.targetDate,
  target_time: input.targetTime,
};

function llmConfig(raw: string | undefined): OtugeConfig {
  return {
    consent: { noticeVersion: CONSENT_NOTICE_VERSION, fieldsVersion: CONSENT_FIELDS_VERSION },
    llm: { mode: "live", model: "gpt-6-luna", liveUsers: parseLiveUsers(raw) },
  } as unknown as OtugeConfig;
}

Deno.test("initial run (dispatchInitial) logs initial live attempt and acceptance", async () => {
  let requests = 0;
  const saved: string[] = [];
  const admin = {
    rpc(name: string, args: Record<string, unknown>) {
      if (name === "claim_initial_fortune_slot") return Promise.resolve({ data: claim, error: null });
      if (name === "initial_fortune_can_generate") return Promise.resolve({ data: true, error: null });
      if (name === "complete_initial_fortune_slot") {
        saved.push(String(args.p_body_source));
        return Promise.resolve({ data: { completed: true }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
  };
  const run = await capture(() =>
    dispatchInitial(admin as never, tester, llmConfig(tester), {
      apiKey: API_KEY,
      fetcher: (url, init) => {
        requests++;
        return fetchers.ok(url, init);
      },
    })
  );
  assertClean([...run.logs, ...run.alerts]);
  assert.equal(run.value, true);
  assert.equal(requests, 1);
  assert.deepEqual(saved, ["llm"]);
  const lines = llmLines(run.logs);
  assert.deepEqual(lines.map((line) => [line.event, line.slotKind, line.result]), [
    ["llm_live_attempt", "initial", undefined],
    ["llm_generation", "initial", "live_accepted"],
  ]);
});

Deno.test("daily batch (runDailyBatch + generateFortuneForUser) logs daily lines; idle Cron logs nothing", async () => {
  const rpcFor = (claimable: string[]) => (fn: string) => {
    switch (fn) {
      case "run_daily_fortune_maintenance":
        return Promise.resolve({ data: { published: 0, discarded: 0, reserved: 0 }, error: null });
      case "list_claimable_daily_fortune_users":
        return Promise.resolve({ data: claimable, error: null });
      case "claim_daily_fortune_slot":
        return Promise.resolve({ data: claim, error: null });
      case "daily_fortune_can_generate":
        return Promise.resolve({ data: true, error: null });
      case "complete_daily_fortune_slot":
        return Promise.resolve({ data: { completed: true, published: false }, error: null });
      case "collect_fortune_garbage":
        return Promise.resolve({ data: 0, error: null });
      case "list_safe_storage_deletions":
        return Promise.resolve({ data: [], error: null });
      default:
        return Promise.resolve({ data: null, error: { message: fn } });
    }
  };
  let requests = 0;
  const config = llmConfig(tester);
  const batch = (claimable: string[]) =>
    capture(() =>
      runDailyBatch({
        rpc: rpcFor(claimable),
        generate: (userId, fortuneInput) =>
          generateFortuneForUser(fortuneInput, {
            llm: config.llm,
            userId,
            apiKey: API_KEY,
            fetcher: (url, init) => {
              requests++;
              return fetchers.ok(url, init);
            },
          }),
        storage: { remove: () => Promise.resolve({ error: null }) },
        consent: config.consent,
      })
    );

  // Cron tick with nobody due: no LLM line at all.
  const idle = await batch([]);
  assert.equal(idle.value.errors, 0);
  assert.deepEqual(llmLines(idle.logs), []);
  assert.deepEqual(idle.alerts, []);

  // One listed (live) user and one unlisted (mock) user.
  const busy = await batch([tester, other]);
  assertClean([...busy.logs, ...busy.alerts]);
  assert.equal(busy.value.generated, 2);
  assert.equal(requests, 1);
  const lines = llmLines(busy.logs);
  assert.ok(lines.every((line) => line.slotKind === "daily"));
  assert.deepEqual(
    lines.filter((line) => line.event === "llm_generation").map((line) => line.result).sort(),
    ["live_accepted", "mock_generated"],
  );
  assert.equal(attempts(lines).length, 1);
});

Deno.test("formatLlmLog drops unknown fields and values outside the allow-list", () => {
  const line = formatLlmLog({
    event: "llm_generation",
    slotKind: "daily",
    route: "live",
    result: "live_accepted",
    model: `Bearer ${API_KEY} with spaces`,
    errorCode: "something_else" as never,
    httpStatus: 42,
    inputTokens: -1,
    outputTokens: 1.5,
    durationMs: Number.NaN,
    // Not part of the type: must be ignored even if forced in.
    ...({ userId: tester, body: LIVE_BODY, profile: input.profile } as object),
  });
  assert.ok(line);
  assert.deepEqual(JSON.parse(line), {
    tag: LLM_LOG_TAG,
    event: "llm_generation",
    slotKind: "daily",
    route: "live",
    result: "live_accepted",
    model: "unrecognized",
  });
  assertClean([line]);
  assert.equal(
    formatLlmLog({ event: "other" as never, slotKind: "initial", route: "mock" }),
    undefined,
  );
});

Deno.test("model names are logged only from the allow-list; anything else is unrecognized", () => {
  assert.deepEqual([...LOGGABLE_MODELS], ["gpt-6-luna"]);
  const logged = (model: string) =>
    JSON.parse(formatLlmLog({ event: "llm_live_attempt", slotKind: "initial", route: "live", model })!)
      .model;
  assert.equal(logged("gpt-6-luna"), "gpt-6-luna");
  for (
    const model of [
      tester, // UUID
      "sk-abc123", // short secret-looking value
      "sk-proj-AbCdEf0123456789",
      "a1b2c3d4e5f6",
      "gpt-6-luna-2026-12-01", // unregistered variant
      "GPT-6-LUNA",
      " gpt-6-luna",
      "gpt-4.1-mini", // withdrawn
      "anything at all",
      "",
    ]
  ) {
    assert.equal(logged(model), "unrecognized", JSON.stringify(model));
  }
});

Deno.test("an unregistered model is still requested from OpenAI as configured, only the log hides it", async () => {
  const configured = "custom-model-0f0e0d0c";
  let requested: unknown;
  const run = await capture(() =>
    generateFortuneForUser(input, {
      llm: { mode: "live", model: configured, liveUsers: parseLiveUsers(tester) },
      userId: tester,
      apiKey: API_KEY,
      fetcher: (url, init) => {
        requested = JSON.parse(String(init?.body)).model;
        return fetchers.invalid(url, init);
      },
    })
  );
  assert.equal(requested, configured);
  assert.deepEqual(run.alerts.map((alert) => JSON.parse(alert).model), ["unrecognized"]);
  const lines = llmLines(run.logs);
  assert.equal(lines.length, 2);
  for (const line of lines) assert.equal(line.model, "unrecognized");
  // Neither [OTUGE_LLM] nor [OTUGE_ALERT] lines carry the unregistered name.
  for (const line of [...run.logs, ...run.alerts]) assert.ok(!line.includes(configured), line);
});
