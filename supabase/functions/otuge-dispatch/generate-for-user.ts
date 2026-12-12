import { type LlmRoute, type OtugeConfig, resolveLlmRoute } from "../_shared/config.ts";
import {
  type FortuneInput,
  type FortuneResult,
  generateFortuneWithTelemetry,
  type ObservedFortune,
} from "./fortune-provider.ts";
import { type LlmLogResult, logLlmEvent } from "./llm-log.ts";

export interface GenerateForUserContext {
  llm: OtugeConfig["llm"];
  /** The owner of the slot being generated (auth user id). */
  userId: string;
  /** OPENAI_API_KEY. Only handed to the adapter on the "live" route. */
  apiKey?: string;
  /** Test seam for the HTTP call; defaults to the global fetch. */
  fetcher?: typeof fetch;
  /** Test seam; defaults to the adapter's per-slot timeout (initial 8 s, daily 15 s). */
  timeoutMs?: number;
}

/**
 * The only entry point for generating a fortune body (initial and daily runs alike).
 * Applies the per-user OpenAI opt-in (OTUGE_LLM_LIVE_USER_IDS) on top of the generation
 * requirements, which the caller must already have checked in the DB and passed as
 * input.consentValid. Without valid consent nothing is generated and nothing is sent, whatever
 * the LLM settings say. Do not call generateFortune directly with config.llm.mode.
 */
export async function generateFortuneForUser(
  input: FortuneInput,
  ctx: GenerateForUserContext,
): Promise<FortuneResult | null> {
  const route = resolveLlmRoute(ctx.llm, ctx.userId);
  if (!input.consentValid) {
    logGeneration(input, route, ctx, { result: null, telemetry: { sent: false } });
    return null;
  }

  let observed: ObservedFortune;
  if (route === "misconfigured") {
    // Never widen access on a bad setting: no request, draft fallback ("configuration") + alert.
    console.error(JSON.stringify({
      tag: "[OTUGE_ALERT]",
      event: "llm_live_users_invalid",
      slotKind: input.slotKind,
    }));
    observed = await generateFortuneWithTelemetry(input, {
      mode: "live",
      model: ctx.llm.model,
      apiKey: undefined,
      fetcher: ctx.fetcher,
      timeoutMs: ctx.timeoutMs,
    });
  } else {
    observed = await generateFortuneWithTelemetry(input, {
      mode: route,
      model: ctx.llm.model,
      apiKey: route === "live" ? ctx.apiKey : undefined,
      fetcher: ctx.fetcher,
      timeoutMs: ctx.timeoutMs,
    });
  }
  logGeneration(input, route, ctx, observed);
  return observed.result;
}

/** One [OTUGE_LLM] "llm_generation" line per generation (no user id, input or body). */
function logGeneration(
  input: FortuneInput,
  route: LlmRoute,
  ctx: GenerateForUserContext,
  { result, telemetry }: ObservedFortune,
): void {
  let outcome: LlmLogResult;
  if (!result) outcome = "consent_invalid";
  else if (result.bodySource === "fallback_draft") outcome = "fallback_draft";
  else outcome = route === "live" ? "live_accepted" : "mock_generated";
  logLlmEvent({
    event: "llm_generation",
    slotKind: input.slotKind,
    route,
    result: outcome,
    ...(route === "mock" ? {} : { model: ctx.llm.model }),
    sent: telemetry.sent,
    durationMs: telemetry.durationMs,
    errorCode: result?.llmErrorCode ?? undefined,
    httpStatus: telemetry.httpStatus,
    inputTokens: telemetry.inputTokens,
    outputTokens: telemetry.outputTokens,
  });
}
