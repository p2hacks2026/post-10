import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import {
  ConfigError,
  getJstDateString,
  loadConfig,
  type OtugeConfig,
} from "../_shared/config.ts";

const ALLOWED_CORS_HEADERS =
  "authorization, x-client-info, apikey, content-type";
const ALLOWED_CORS_METHODS = "GET, POST, PUT, DELETE, OPTIONS";
const CACHE_CONTROL_NO_STORE = "private, no-store";

type InitialStatus =
  | "missing_requirements"
  | "processing"
  | "failed"
  | "paused"
  | "completed";

interface ProfileResponse {
  occupation: string | null;
  about: string | null;
  gender: string | null;
  birthDate: string | null;
}

interface ConsentSummaryResponse {
  version: string;
  accepted: boolean;
}

interface AvatarSummaryResponse {
  id: string;
}

interface DeliveryResponse {
  enabled: boolean;
  resumeOn: string | null;
}

interface MeResponse {
  profile: ProfileResponse;
  consent: ConsentSummaryResponse;
  avatar: AvatarSummaryResponse | null;
  delivery: DeliveryResponse;
  initialStatus: InitialStatus;
}

class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fieldErrors?: Record<string, string>;

  constructor(
    status: number,
    code: string,
    fieldErrors?: Record<string, string>,
  ) {
    super(code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

function buildCorsHeaders(
  req: Request,
  corsAllowedOrigins: "*" | string[],
): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": ALLOWED_CORS_HEADERS,
    "Access-Control-Allow-Methods": ALLOWED_CORS_METHODS,
  };

  if (corsAllowedOrigins === "*") {
    headers["Access-Control-Allow-Origin"] = "*";
    return headers;
  }

  const requestOrigin = req.headers.get("origin");
  if (requestOrigin && corsAllowedOrigins.includes(requestOrigin)) {
    headers["Access-Control-Allow-Origin"] = requestOrigin;
  } else {
    headers["Access-Control-Allow-Origin"] = corsAllowedOrigins[0];
  }
  headers["Vary"] = "Origin";
  return headers;
}

function readCorsOriginsForError(): "*" | string[] {
  const raw = Deno.env.get("OTUGE_CORS_ORIGINS")?.trim();
  if (!raw || raw === "*") {
    return "*";
  }
  const parsed = raw
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  return parsed.length > 0 ? parsed : "*";
}

function jsonResponse(
  status: number,
  body: unknown,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Cache-Control": CACHE_CONTROL_NO_STORE,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function errorResponse(
  error: ApiError,
  corsHeaders: Record<string, string>,
): Response {
  const payload: { code: string; fieldErrors?: Record<string, string> } = {
    code: error.code,
  };
  if (error.fieldErrors && Object.keys(error.fieldErrors).length > 0) {
    payload.fieldErrors = error.fieldErrors;
  }
  return jsonResponse(error.status, payload, corsHeaders);
}

function normalizeRoutePath(url: URL): string {
  let path = url.pathname;
  for (const prefix of ["/functions/v1/otuge-api", "/otuge-api"]) {
    if (path === prefix) {
      path = "/";
      break;
    }
    if (path.startsWith(`${prefix}/`)) {
      path = path.slice(prefix.length);
      break;
    }
  }

  if (path.length > 1 && path.endsWith("/")) {
    path = path.replace(/\/+$/, "");
  }
  return path || "/";
}

function extractBearerToken(req: Request): string {
  const authorization = req.headers.get("authorization");
  if (!authorization) {
    throw new ApiError(401, "unauthenticated");
  }
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  if (!token) {
    throw new ApiError(401, "unauthenticated");
  }
  return token;
}

function createStatelessClient(
  supabaseUrl: string,
  supabaseKey: string,
): SupabaseClient {
  return createClient(supabaseUrl, supabaseKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

async function authenticateOwner(
  req: Request,
  config: OtugeConfig,
): Promise<string> {
  const token = extractBearerToken(req);
  const authClient = createStatelessClient(
    config.supabaseUrl,
    config.supabaseAnonKey,
  );
  const { data, error } = await authClient.auth.getUser(token);
  if (error || !data?.user?.id) {
    throw new ApiError(401, "unauthenticated");
  }
  return data.user.id;
}

function computeInitialStatus(params: {
  profile: ProfileResponse;
  consentAccepted: boolean;
  avatar: AvatarSummaryResponse | null;
  delivery: DeliveryResponse;
  initialCompletedDate: string | null;
  initialSlotStatus: string | null;
  currentJstDate: string;
}): InitialStatus {
  const {
    profile,
    consentAccepted,
    avatar,
    delivery,
    initialCompletedDate,
    initialSlotStatus,
    currentJstDate,
  } = params;

  if (initialCompletedDate !== null || initialSlotStatus === "published") {
    return "completed";
  }

  const isDeliverySuspended =
    !delivery.enabled ||
    (delivery.resumeOn !== null && delivery.resumeOn > currentJstDate);

  const hasAllRequirements = Boolean(
    profile.occupation?.trim() &&
      profile.about?.trim() &&
      consentAccepted &&
      avatar !== null,
  );

  if (initialSlotStatus !== null) {
    if (isDeliverySuspended) {
      return "paused";
    }
    if (initialSlotStatus === "paused") {
      return hasAllRequirements ? "paused" : "missing_requirements";
    }
    if (initialSlotStatus === "failed") {
      return "failed";
    }
    return "processing";
  }

  if (!hasAllRequirements) {
    return "missing_requirements";
  }
  if (isDeliverySuspended) {
    return "paused";
  }
  return "processing";
}

async function handleGetMe(
  ownerUserId: string,
  config: OtugeConfig,
): Promise<MeResponse> {
  const adminClient = createStatelessClient(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
  );

  const [profileRes, consentRes, deliveryRes, initialSlotRes] =
    await Promise.all([
      adminClient
        .from("profiles")
        .select("occupation, about, gender, birth_date, active_avatar_version_id")
        .eq("user_id", ownerUserId)
        .maybeSingle(),
      adminClient
        .from("llm_consents")
        .select("notice_version, allowed_fields_version")
        .eq("user_id", ownerUserId)
        .maybeSingle(),
      adminClient
        .from("user_delivery_states")
        .select("delivery_enabled, resume_on, initial_completed_date")
        .eq("user_id", ownerUserId)
        .maybeSingle(),
      // Select only status so unpublished body/pose/image references never enter this handler
      adminClient
        .from("fortune_slots")
        .select("status")
        .eq("user_id", ownerUserId)
        .eq("slot_kind", "initial")
        .maybeSingle(),
    ]);

  for (const [label, res] of [
    ["profiles", profileRes],
    ["llm_consents", consentRes],
    ["user_delivery_states", deliveryRes],
    ["fortune_slots", initialSlotRes],
  ] as const) {
    if (res.error) {
      console.error(`[otuge-api] query_failed:${label}:${res.error.code ?? "unknown"}`);
      throw new ApiError(503, "service_unavailable");
    }
  }

  let avatar: AvatarSummaryResponse | null = null;
  const activeAvatarId = profileRes.data?.active_avatar_version_id ?? null;
  if (activeAvatarId) {
    const avatarRes = await adminClient
      .from("avatar_versions")
      .select("id")
      .eq("id", activeAvatarId)
      .eq("user_id", ownerUserId)
      .eq("status", "ready")
      .maybeSingle();

    if (avatarRes.error) {
      console.error(
        `[otuge-api] query_failed:avatar_versions:${avatarRes.error.code ?? "unknown"}`,
      );
      throw new ApiError(503, "service_unavailable");
    }

    if (avatarRes.data?.id) {
      avatar = { id: avatarRes.data.id };
    }
  }

  const profile: ProfileResponse = {
    occupation: profileRes.data?.occupation ?? null,
    about: profileRes.data?.about ?? null,
    gender: profileRes.data?.gender ?? null,
    birthDate: profileRes.data?.birth_date ?? null,
  };

  const consentAccepted = Boolean(
    consentRes.data &&
      consentRes.data.notice_version === config.consent.noticeVersion &&
      consentRes.data.allowed_fields_version === config.consent.fieldsVersion,
  );

  const delivery: DeliveryResponse = {
    enabled: deliveryRes.data?.delivery_enabled ?? true,
    resumeOn: deliveryRes.data?.resume_on ?? null,
  };

  const initialStatus = computeInitialStatus({
    profile,
    consentAccepted,
    avatar,
    delivery,
    initialCompletedDate: deliveryRes.data?.initial_completed_date ?? null,
    initialSlotStatus: initialSlotRes.data?.status ?? null,
    currentJstDate: getJstDateString(),
  });

  return {
    profile,
    consent: {
      version: config.consent.noticeVersion,
      accepted: consentAccepted,
    },
    avatar,
    delivery,
    initialStatus,
  };
}

Deno.serve(async (req: Request): Promise<Response> => {
  let config: OtugeConfig;
  try {
    config = loadConfig();
  } catch (err) {
    const fallbackCors = buildCorsHeaders(req, readCorsOriginsForError());
    if (req.method === "OPTIONS") {
      return new Response("ok", { status: 200, headers: fallbackCors });
    }
    const code = err instanceof ConfigError ? err.code : "service_unavailable";
    console.error(`[otuge-api] config_error:${code}`);
    return errorResponse(new ApiError(503, "service_unavailable"), fallbackCors);
  }

  const corsHeaders = buildCorsHeaders(req, config.corsAllowedOrigins);

  if (req.method === "OPTIONS") {
    return new Response("ok", { status: 200, headers: corsHeaders });
  }

  try {
    const routePath = normalizeRoutePath(new URL(req.url));
    const ownerUserId = await authenticateOwner(req, config);

    if (routePath === "/me") {
      if (req.method !== "GET") {
        throw new ApiError(405, "method_not_allowed");
      }
      const me = await handleGetMe(ownerUserId, config);
      return jsonResponse(200, me, corsHeaders);
    }

    throw new ApiError(404, "not_found");
  } catch (err) {
    if (err instanceof ApiError) {
      return errorResponse(err, corsHeaders);
    }
    console.error("[otuge-api] unexpected_error");
    return errorResponse(new ApiError(500, "internal_error"), corsHeaders);
  }
});
