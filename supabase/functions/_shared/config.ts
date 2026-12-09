export type LlmMode = "mock" | "live";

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
    fields: readonly ["occupation", "about"];
  };
  llm: {
    mode: LlmMode;
    model: string;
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
      noticeVersion:
        Deno.env.get("OTUGE_CONSENT_NOTICE_VERSION")?.trim() ||
        "2026-12-08.v1",
      fieldsVersion:
        Deno.env.get("OTUGE_CONSENT_FIELDS_VERSION")?.trim() ||
        "2026-12-08.v1",
      provider: Deno.env.get("OTUGE_LLM_PROVIDER_NAME")?.trim() || "OpenAI",
      purpose:
        "本人のプロフィールと選択されたポーズ・予言原案をもとに約50文字のオツゲ本文を生成するため",
      fields: ["occupation", "about"] as const,
    },
    llm: {
      mode: llmMode,
      model: Deno.env.get("OTUGE_OPENAI_MODEL")?.trim() || "gpt-6-luna",
    },
  };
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
