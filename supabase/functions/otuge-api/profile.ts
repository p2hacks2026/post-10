import { getJstDateString, type OtugeConfig } from "../_shared/config.ts";
import { triggerInitial } from "./dispatch-trigger.ts";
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
  contextFields: string[];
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

// Gender and birth date are required (team decision 2026-12-12, D-13).
function validateGender(
  raw: unknown,
  fieldErrors: Record<string, string>,
): string | null {
  if (raw === undefined || raw === null) {
    fieldErrors.gender = "required";
    return null;
  }
  if (typeof raw !== "string") {
    fieldErrors.gender = "invalid";
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    fieldErrors.gender = "required";
    return null;
  }
  if ([...trimmed].length > MAX_GENDER_LENGTH) {
    fieldErrors.gender = "too_long";
    return null;
  }
  return trimmed;
}

export function validateBirthDate(
  raw: unknown,
  fieldErrors: Record<string, string>,
  todayJst: string = getJstDateString(),
): string | null {
  if (raw === undefined || raw === null || raw === "") {
    fieldErrors.birthDate = "required";
    return null;
  }
  if (typeof raw !== "string" || !ISO_DATE_RE.test(raw)) {
    fieldErrors.birthDate = "invalid_date";
    return null;
  }
  const parsed = new Date(`${raw}T00:00:00Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== raw ||
    raw < MIN_BIRTH_DATE ||
    raw > todayJst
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
  const gender = validateGender(payload.gender, fieldErrors);
  const birthDate = validateBirthDate(payload.birthDate, fieldErrors);

  if (
    Object.keys(fieldErrors).length > 0 || !occupation || !about || !gender ||
    !birthDate
  ) {
    throw new ApiError(422, "invalid_input", fieldErrors);
  }

  const adminClient = createStatelessClient(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
  );

  const { data, error } = await adminClient.rpc(
    "save_profile_and_reserve_initial",
    {
      p_user_id: ownerUserId,
      p_occupation: occupation,
      p_about: about,
      p_gender: gender,
      p_birth_date: birthDate,
      p_required_notice_version: config.consent.noticeVersion,
      p_required_fields_version: config.consent.fieldsVersion,
    },
  );

  if (error) {
    console.error(
      `[otuge-api] upsert_failed:profiles:${error.code ?? "unknown"}`,
    );
    throw new ApiError(503, "service_unavailable");
  }

  if (data?.should_dispatch === true) {
    await triggerInitial(ownerUserId, config);
  }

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
    contextFields: [...config.consent.contextFields],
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

  const { data, error } = await adminClient.rpc(
    "save_llm_consent_and_reserve_initial",
    {
      p_user_id: ownerUserId,
      p_notice_version: config.consent.noticeVersion,
      p_fields_version: config.consent.fieldsVersion,
      p_allowed_fields: [...config.consent.fields],
    },
  );

  if (error) {
    console.error(
      `[otuge-api] upsert_failed:llm_consents:${error.code ?? "unknown"}`,
    );
    throw new ApiError(503, "service_unavailable");
  }

  if (data?.should_dispatch === true) {
    await triggerInitial(ownerUserId, config);
  }

  return {
    version: config.consent.noticeVersion,
    accepted: true,
  };
}
