export type LlmMode = "mock" | "live";

/**
 * LLM consent. The versions are fixed in code, not read from the environment: they must change
 * together with the field list and the request the adapter builds (fortune-provider.ts), so an old
 * setting left in the Secrets can never label the new field list with an old version.
 * Bump both versions whenever a sent item is added or changed.
 */
export const CONSENT_NOTICE_VERSION = "2026-12-12.v2";
export const CONSENT_FIELDS_VERSION = "2026-12-12.v2";
/** gender is not sent when it is "回答しない". age is computed in the DB; the birth date is not sent. */
export const CONSENT_FIELDS = ["occupation", "about", "gender", "age"] as const;
export const CONSENT_CONTEXT_FIELDS = [
  "poseDescription",
  "draftBody",
  "targetDateTime",
] as const;

export interface OtugeConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  corsAllowedOrigins: "*" | string[];
  timezone: "Asia/Tokyo";
  storage: {
    avatarsBucket: "avatars";
    fortuneImagesBucket: "fortune-images";
    maxAvatarBytes: number;
  };
  consent: {
    noticeVersion: string;
    fieldsVersion: string;
    provider: string;
    purpose: string;
    /** Profile-derived items sent to the LLM (stored in llm_consents.allowed_fields). */
    fields: typeof CONSENT_FIELDS;
    /** Items the app adds to the same request (not taken from the profile). */
    contextFields: typeof CONSENT_CONTEXT_FIELDS;
  };
  llm: {
    mode: LlmMode;
    model: string;
    /** Who may reach the real OpenAI API in "live" mode (OTUGE_LLM_LIVE_USER_IDS). */
    liveUsers: LiveUsers;
  };
}

/**
 * Non-secret configuration error raised when required runtime variables are missing or malformed.
 */
export class ConfigError extends Error {
  readonly code: "configuration_missing" | "configuration_invalid";

  constructor(
    code: "configuration_missing" | "configuration_invalid",
    message: string,
  ) {
    super(message);
    this.name = "ConfigError";
    this.code = code;
  }
}

function readRequiredEnv(names: readonly string[]): string {
  for (const name of names) {
    const value = Deno.env.get(name)?.trim();
    if (value) {
      return value;
    }
  }
  throw new ConfigError(
    "configuration_missing",
    `Missing required environment variable (${names[0]})`,
  );
}

function parseCorsAllowedOrigins(raw: string | undefined): "*" | string[] {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed === "*") {
    return "*";
  }

  const origins = trimmed
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  return origins.length > 0 ? origins : "*";
}

/**
 * Loads validated runtime configuration for OTUGE Edge Functions from environment variables.
 */
export function loadConfig(): OtugeConfig {
  const supabaseUrl = readRequiredEnv(["SUPABASE_URL"]);
  const supabaseAnonKey = readRequiredEnv([
    "SUPABASE_ANON_KEY",
    "SUPABASE_PUBLISHABLE_KEY",
  ]);
  const supabaseServiceRoleKey = readRequiredEnv([
    "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_SECRET_KEY",
  ]);

  const rawLlmMode = Deno.env.get("OTUGE_LLM_MODE")?.trim();
  const llmMode: LlmMode = rawLlmMode === "live" ? "live" : "mock";

  return {
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    corsAllowedOrigins: parseCorsAllowedOrigins(
      Deno.env.get("OTUGE_CORS_ORIGINS"),
    ),
    timezone: "Asia/Tokyo",
    storage: {
      avatarsBucket: "avatars",
      fortuneImagesBucket: "fortune-images",
      maxAvatarBytes: 50 * 1024 * 1024,
    },
    consent: {
      noticeVersion: CONSENT_NOTICE_VERSION,
      fieldsVersion: CONSENT_FIELDS_VERSION,
      // The adapter only calls the OpenAI Responses API, so the provider is fixed too.
      provider: "OpenAI",
      purpose:
        "あなた向けのオツゲ本文（約50文字）を生成するため。登録されたプロフィールと、アプリが選んだポーズの説明・予言の原案・予言の対象日時をもとに作ります",
      fields: CONSENT_FIELDS,
      contextFields: CONSENT_CONTEXT_FIELDS,
    },
    llm: {
      mode: llmMode,
      model: Deno.env.get("OTUGE_OPENAI_MODEL")?.trim() || "gpt-6-luna",
      liveUsers: parseLiveUsers(Deno.env.get("OTUGE_LLM_LIVE_USER_IDS")),
    },
  };
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * OTUGE_LLM_LIVE_USER_IDS, parsed. The real OpenAI API is opt-in per user:
 *  - none:    unset, empty or blank. Nobody goes live (everyone gets the mock).
 *  - list:    comma-separated auth user UUIDs. Only these users go live.
 *  - all:     exactly "ALL", alone. Every user who meets the generation requirements goes live.
 *  - invalid: anything else (a malformed UUID, "ALL" mixed with UUIDs, empty entries such as ","
 *             or "a,,b", lower-case "all"). Treated as a configuration error in live mode: nobody
 *             goes live and the run falls back to the draft with an [OTUGE_ALERT].
 * Parsing never throws, so a typo here cannot take the user API down; it can only narrow, never
 * widen, who reaches OpenAI.
 */
export type LiveUsers =
  | { kind: "none" }
  | { kind: "all" }
  | { kind: "list"; ids: readonly string[] }
  | { kind: "invalid" };

export const LIVE_USERS_ALL = "ALL";

export function parseLiveUsers(raw: string | undefined): LiveUsers {
  if (raw === undefined || raw.trim() === "") return { kind: "none" };
  const entries = raw.split(",").map((entry) => entry.trim());
  if (entries.some((entry) => entry === "")) return { kind: "invalid" };
  if (entries.length === 1 && entries[0] === LIVE_USERS_ALL) {
    return { kind: "all" };
  }
  if (!entries.every((entry) => UUID_RE.test(entry))) {
    return { kind: "invalid" };
  }
  return {
    kind: "list",
    ids: [...new Set(entries.map((id) => id.toLowerCase()))],
  };
}

/**
 * Route of one user's run. Call this only after the generation requirements (profile, current
 * consent, delivery state, run token) were checked; it never grants anything by itself.
 *  - "mock":          the built-in mock, no external request.
 *  - "live":          the real OpenAI API.
 *  - "misconfigured": live mode with an invalid OTUGE_LLM_LIVE_USER_IDS; no external request.
 */
export type LlmRoute = "mock" | "live" | "misconfigured";

export function resolveLlmRoute(
  llm: Pick<OtugeConfig["llm"], "mode" | "liveUsers">,
  userId: string,
): LlmRoute {
  if (llm.mode !== "live") return "mock";
  switch (llm.liveUsers.kind) {
    case "none":
      return "mock";
    case "all":
      return "live";
    case "list":
      return llm.liveUsers.ids.includes(userId.toLowerCase()) ? "live" : "mock";
    default:
      return "misconfigured";
  }
}

/**
 * Formats a Date as a JST (Asia/Tokyo) calendar date string (YYYY-MM-DD).
 */
export function getJstDateString(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}
