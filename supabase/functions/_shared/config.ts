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
    /**
     * OTUGE_LLM_LIVE_USER_IDS: when set with mode "live", only these users' runs call OpenAI; the
     * others use the mock. null (unset or empty) means every eligible user goes live.
     * For a one-account check in the shared dev project; leave unset in production.
     */
    liveUserIds: readonly string[] | null;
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
      liveUserIds: parseLiveUserIds(Deno.env.get("OTUGE_LLM_LIVE_USER_IDS")),
    },
  };
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Parses OTUGE_LLM_LIVE_USER_IDS (comma-separated UUIDs). Any malformed entry is a config error. */
export function parseLiveUserIds(raw: string | undefined): string[] | null {
  const ids = (raw ?? "").split(",").map((id) => id.trim().toLowerCase())
    .filter((id) => id.length > 0);
  if (ids.length === 0) return null;
  if (!ids.every((id) => UUID_RE.test(id))) {
    throw new ConfigError(
      "configuration_invalid",
      "OTUGE_LLM_LIVE_USER_IDS must be comma-separated UUIDs",
    );
  }
  return ids;
}

/** The LLM mode for one user's run (see OtugeConfig.llm.liveUserIds). */
export function llmModeForUser(
  llm: Pick<OtugeConfig["llm"], "mode" | "liveUserIds">,
  userId: string,
): LlmMode {
  if (llm.mode !== "live") return "mock";
  if (llm.liveUserIds === null) return "live";
  return llm.liveUserIds.includes(userId.toLowerCase()) ? "live" : "mock";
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
