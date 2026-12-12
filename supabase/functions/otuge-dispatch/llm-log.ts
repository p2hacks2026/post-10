// Structured, non-personal log of which LLM route a generation took (docs/llm-live-verification.md).
//
// Role split with [OTUGE_ALERT]:
//  - [OTUGE_LLM]   (console.log)   audit trail: one "llm_generation" line per generation, plus one
//                                  "llm_live_attempt" line immediately before each real OpenAI request.
//  - [OTUGE_ALERT] (console.error) something an operator must act on (fallback, bad settings).
//                                  Unchanged by this module.
//
// Lines are built only from the allow-listed fields below, each checked against a fixed set or a
// numeric range. Never pass a user id, profile value, prompt, generated body, response, error object
// or header here: the type has no field for them and unknown values are dropped.
// A Cron run with nobody to generate writes nothing (lines come only from generateFortuneForUser).

import type { LlmRoute } from "../_shared/config.ts";
import type { LlmErrorCode, SlotKind } from "./fortune-provider.ts";

export const LLM_LOG_TAG = "[OTUGE_LLM]";

export type LlmLogEvent = "llm_live_attempt" | "llm_generation";
/**
 * - mock_generated:  the built-in mock produced the body (no external request).
 * - live_accepted:   OpenAI answered and the answer passed validation; it is the body to save.
 * - fallback_draft:  the draft is used instead (see errorCode and sent).
 * - consent_invalid: the pre-send check failed; nothing was generated or sent.
 */
export type LlmLogResult =
  | "mock_generated"
  | "live_accepted"
  | "fallback_draft"
  | "consent_invalid";

export interface LlmLogFields {
  event: LlmLogEvent;
  slotKind: SlotKind;
  route: LlmRoute;
  result?: LlmLogResult;
  model?: string;
  /** True when an HTTP request to OpenAI was started (it may still have failed). */
  sent?: boolean;
  durationMs?: number;
  errorCode?: LlmErrorCode;
  /** HTTP status of a non-2xx OpenAI response. */
  httpStatus?: number;
  /** Only when the API reported them (usage.input_tokens / usage.output_tokens). Never estimated. */
  inputTokens?: number;
  outputTokens?: number;
}

const EVENTS = new Set<string>(["llm_live_attempt", "llm_generation"]);
const SLOT_KINDS = new Set<string>(["initial", "daily"]);
const ROUTES = new Set<string>(["mock", "live", "misconfigured"]);
const RESULTS = new Set<string>([
  "mock_generated",
  "live_accepted",
  "fallback_draft",
  "consent_invalid",
]);
const ERROR_CODES = new Set<string>([
  "configuration",
  "upstream_auth",
  "rate_limit",
  "timeout",
  "upstream",
  "invalid_output",
]);
/**
 * Model names that may appear in the log, as an explicit allow-list. Any other value of
 * OTUGE_OPENAI_MODEL is logged as "unrecognized", so a UUID, a secret-looking string or any text
 * pasted into that setting by mistake never reaches the log. This limits the log only: the model
 * actually requested from OpenAI is still the configured value. Add a model here when it is adopted
 * (gpt-4.1-mini was withdrawn, research.md D-04).
 */
export const LOGGABLE_MODELS: ReadonlySet<string> = new Set(["gpt-6-luna"]);

/** The model name as it may be logged: an allow-listed name, otherwise "unrecognized". */
export function loggableModel(model: string): string {
  return LOGGABLE_MODELS.has(model) ? model : "unrecognized";
}

const count = (value: unknown, max: number): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max
    ? value
    : undefined;

const member = (value: unknown, allowed: Set<string>): string | undefined =>
  typeof value === "string" && allowed.has(value) ? value : undefined;

/** Builds the log line from the allow-list only. Returns undefined if the event itself is invalid. */
export function formatLlmLog(fields: LlmLogFields): string | undefined {
  const event = member(fields.event, EVENTS);
  const slotKind = member(fields.slotKind, SLOT_KINDS);
  const route = member(fields.route, ROUTES);
  if (!event || !slotKind || !route) return;

  const line: Record<string, string | number | boolean> = {
    tag: LLM_LOG_TAG,
    event,
    slotKind,
    route,
  };
  const result = member(fields.result, RESULTS);
  if (result) line.result = result;
  if (typeof fields.model === "string") {
    line.model = loggableModel(fields.model);
  }
  if (typeof fields.sent === "boolean") line.sent = fields.sent;
  const durationMs = count(fields.durationMs, 600_000);
  if (durationMs !== undefined) line.durationMs = durationMs;
  const errorCode = member(fields.errorCode, ERROR_CODES);
  if (errorCode) line.errorCode = errorCode;
  const httpStatus = count(fields.httpStatus, 599);
  if (httpStatus !== undefined && httpStatus >= 100) line.httpStatus = httpStatus;
  const inputTokens = count(fields.inputTokens, 10_000_000);
  if (inputTokens !== undefined) line.inputTokens = inputTokens;
  const outputTokens = count(fields.outputTokens, 10_000_000);
  if (outputTokens !== undefined) line.outputTokens = outputTokens;
  return JSON.stringify(line);
}

export function logLlmEvent(fields: LlmLogFields): void {
  const line = formatLlmLog(fields);
  if (line) console.log(line);
}
