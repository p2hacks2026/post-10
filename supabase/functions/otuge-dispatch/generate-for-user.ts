import { type OtugeConfig, resolveLlmRoute } from "../_shared/config.ts";
import {
  type FortuneInput,
  type FortuneResult,
  generateFortune,
} from "./fortune-provider.ts";

export interface GenerateForUserContext {
  llm: OtugeConfig["llm"];
  /** The owner of the slot being generated (auth user id). */
  userId: string;
  /** OPENAI_API_KEY. Only handed to the adapter on the "live" route. */
  apiKey?: string;
  /** Test seam for the HTTP call; defaults to the global fetch. */
  fetcher?: typeof fetch;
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
  if (!input.consentValid) return null;

  const route = resolveLlmRoute(ctx.llm, ctx.userId);
  if (route === "misconfigured") {
    // Never widen access on a bad setting: no request, draft fallback ("configuration") + alert.
    console.error(JSON.stringify({
      tag: "[OTUGE_ALERT]",
      event: "llm_live_users_invalid",
      slotKind: input.slotKind,
    }));
    return generateFortune(input, {
      mode: "live",
      model: ctx.llm.model,
      apiKey: undefined,
      fetcher: ctx.fetcher,
    });
  }
  return generateFortune(input, {
    mode: route,
    model: ctx.llm.model,
    apiKey: route === "live" ? ctx.apiKey : undefined,
    fetcher: ctx.fetcher,
  });
}
