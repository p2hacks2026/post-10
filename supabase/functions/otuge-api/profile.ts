import type { OtugeConfig } from "../_shared/config.ts";
import { tryReserveAndTriggerInitial } from "./dispatch-trigger.ts";
import {
  ApiError,
  createStatelessClient,
  parseJsonObject,
  type ProfilePayload,
} from "./http.ts";

const MAX_OCCUPATION_LENGTH = 100;
const MAX_ABOUT_LENGTH = 1000;
const MAX_GENDER_LENGTH = 50;
const MIN_BIRTH_DATE = "1900-01-01";
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface LlmConsentDetailResponse {
  version: string;
  provider: string;
  purpose: string;
  fields: string[];
  accepted: boolean;
}

export interface LlmConsentUpdateResponse {
  version: string;
  accepted: true;
}

function validateRequiredText(
  raw: unknown,
  field: string,
  maxCodePoints: number,
  fieldErrors: Record<string, string>,
): string | null {
  if (typeof raw !== "string") {
    fieldErrors[field] = "required";
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    fieldErrors[field] = "required";
    return null;
  }
  if ([...trimmed].length > maxCodePoints) {
    fieldErrors[field] = "too_long";
    return null;
  }
  return trimmed;
}

function validateOptionalGender(
  raw: unknown,
  fieldErrors: Record<string, string>,
): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== "string") {
    fieldErrors.gender = "invalid";
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    fieldErrors.gender = "must_be_null_or_non_empty";
    return null;
  }
  if ([...trimmed].length > MAX_GENDER_LENGTH) {
    fieldErrors.gender = "too_long";
    return null;
  }
  return trimmed;
}

function validateOptionalBirthDate(
  raw: unknown,
  fieldErrors: Record<string, string>,
): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== "string" || raw.length === 0 || !ISO_DATE_RE.test(raw)) {
    fieldErrors.birthDate = "invalid_date";
    return null;
  }
  const parsed = new Date(`${raw}T00:00:00Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== raw ||
    raw < MIN_BIRTH_DATE
  ) {
    fieldErrors.birthDate = "invalid_date";
    return null;
  }
  return raw;
}

export async function handlePutProfile(
  req: Request,
  ownerUserId: string,
  config: OtugeConfig,
): Promise<ProfilePayload> {
  const payload = await parseJsonObject(req);
  const fieldErrors: Record<string, string> = {};

  const occupation = validateRequiredText(
    payload.occupation,
    "occupation",
    MAX_OCCUPATION_LENGTH,
    fieldErrors,
  );
  const about = validateRequiredText(
    payload.about,
    "about",
    MAX_ABOUT_LENGTH,
    fieldErrors,
  );
  const gender = validateOptionalGender(payload.gender, fieldErrors);
  const birthDate = validateOptionalBirthDate(payload.birthDate, fieldErrors);

  if (Object.keys(fieldErrors).length > 0 || !occupation || !about) {
    throw new ApiError(422, "invalid_input", fieldErrors);
  }

  const adminClient = createStatelessClient(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
  );

  // Do not pass active_avatar_version_id so any existing active avatar stays intact.
  const { error } = await adminClient
    .from("profiles")
    .upsert(
      {
        user_id: ownerUserId,
        occupation,
        about,
        gender,
        birth_date: birthDate,
      },
      { onConflict: "user_id" },
    );

  if (error) {
    console.error(
      `[otuge-api] upsert_failed:profiles:${error.code ?? "unknown"}`,
    );
    throw new ApiError(503, "service_unavailable");
  }

  await tryReserveAndTriggerInitial(adminClient, ownerUserId, config);

  return {
    occupation,
    about,
    gender,
    birthDate,
  };
}

export async function handleGetLlmConsent(
  ownerUserId: string,
  config: OtugeConfig,
): Promise<LlmConsentDetailResponse> {
  const adminClient = createStatelessClient(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
  );

  const { data, error } = await adminClient
    .from("llm_consents")
    .select("notice_version, allowed_fields_version")
    .eq("user_id", ownerUserId)
    .maybeSingle();

  if (error) {
    console.error(
      `[otuge-api] query_failed:llm_consents:${error.code ?? "unknown"}`,
    );
    throw new ApiError(503, "service_unavailable");
  }

  const accepted = Boolean(
    data &&
      data.notice_version === config.consent.noticeVersion &&
      data.allowed_fields_version === config.consent.fieldsVersion,
  );

  return {
    version: config.consent.noticeVersion,
    provider: config.consent.provider,
    purpose: config.consent.purpose,
    fields: [...config.consent.fields],
    accepted,
  };
}

export async function handlePutLlmConsent(
  req: Request,
  ownerUserId: string,
  config: OtugeConfig,
): Promise<LlmConsentUpdateResponse> {
  const payload = await parseJsonObject(req);
  const fieldErrors: Record<string, string> = {};

  const version =
    typeof payload.version === "string" ? payload.version.trim() : "";
  if (version.length === 0) {
    fieldErrors.version = "required";
  }
  if (payload.accepted !== true) {
    fieldErrors.accepted = "must_be_true";
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new ApiError(422, "invalid_input", fieldErrors);
  }

  if (version !== config.consent.noticeVersion) {
    throw new ApiError(409, "consent_version_mismatch");
  }

  const adminClient = createStatelessClient(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
  );

  const { error } = await adminClient
    .from("llm_consents")
    .upsert(
      {
        user_id: ownerUserId,
        notice_version: config.consent.noticeVersion,
        allowed_fields_version: config.consent.fieldsVersion,
        allowed_fields: [...config.consent.fields],
        consented_at: new Date().toISOString(),
      },
      { onConflict: "user_id" },
    );

  if (error) {
    console.error(
      `[otuge-api] upsert_failed:llm_consents:${error.code ?? "unknown"}`,
    );
    throw new ApiError(503, "service_unavailable");
  }

  await tryReserveAndTriggerInitial(adminClient, ownerUserId, config);

  return {
    version: config.consent.noticeVersion,
    accepted: true,
  };
}
