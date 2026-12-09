import {
  ConfigError,
  getJstDateString,
  loadConfig,
  type OtugeConfig,
} from "../_shared/config.ts";
import {
  ApiError,
  authenticateOwner,
  buildCorsHeaders,
  createStatelessClient,
  errorResponse,
  jsonResponse,
  normalizeRoutePath,
  type ProfilePayload,
  readCorsOriginsForError,
} from "./http.ts";
import {
  handlePostAvatarUpload,
  handlePostAvatarUploadFinish,
} from "./avatar.ts";
import {
  handleGetLlmConsent,
  handlePutLlmConsent,
  handlePutProfile,
} from "./profile.ts";

import { handleGetLatestFortune } from "./fortune.ts";
import { handlePostInitialRetry } from "./initial.ts";

type InitialStatus =
  | "missing_requirements"
  | "processing"
  | "failed"
  | "paused"
  | "completed";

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
  profile: ProfilePayload;
  consent: ConsentSummaryResponse;
  avatar: AvatarSummaryResponse | null;
  delivery: DeliveryResponse;
  initialStatus: InitialStatus;
}

function computeInitialStatus(params: {
  profile: ProfilePayload;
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

  const isDeliverySuspended = !delivery.enabled ||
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

  const [profileRes, consentRes, deliveryRes, initialSlotRes] = await Promise
    .all([
      adminClient
        .from("profiles")
        .select(
          "occupation, about, gender, birth_date, active_avatar_version_id",
        )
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
        .select("status, run_token_expires_at")
        .eq("user_id", ownerUserId)
        .eq("slot_kind", "initial")
        .maybeSingle(),
    ]);

  for (
    const [label, res] of [
      ["profiles", profileRes],
      ["llm_consents", consentRes],
      ["user_delivery_states", deliveryRes],
      ["fortune_slots", initialSlotRes],
    ] as const
  ) {
    if (res.error) {
      console.error(
        `[otuge-api] query_failed:${label}:${res.error.code ?? "unknown"}`,
      );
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
        `[otuge-api] query_failed:avatar_versions:${
          avatarRes.error.code ?? "unknown"
        }`,
      );
      throw new ApiError(503, "service_unavailable");
    }

    if (avatarRes.data?.id) {
      avatar = { id: avatarRes.data.id };
    }
  }

  const profile: ProfilePayload = {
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

  const initialSlot = initialSlotRes.data;
  const leaseExpired = initialSlot?.status === "generating" &&
    Date.parse(initialSlot.run_token_expires_at) <= Date.now();
  const initialStatus = computeInitialStatus({
    profile,
    consentAccepted,
    avatar,
    delivery,
    initialCompletedDate: deliveryRes.data?.initial_completed_date ?? null,
    initialSlotStatus: leaseExpired ? "failed" : initialSlot?.status ?? null,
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
    return errorResponse(
      new ApiError(503, "service_unavailable"),
      fallbackCors,
    );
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

    if (routePath === "/profile") {
      if (req.method !== "PUT") {
        throw new ApiError(405, "method_not_allowed");
      }
      const profile = await handlePutProfile(req, ownerUserId, config);
      return jsonResponse(200, profile, corsHeaders);
    }

    if (routePath === "/llm-consent") {
      if (req.method === "GET") {
        const consent = await handleGetLlmConsent(ownerUserId, config);
        return jsonResponse(200, consent, corsHeaders);
      }
      if (req.method === "PUT") {
        const consent = await handlePutLlmConsent(req, ownerUserId, config);
        return jsonResponse(200, consent, corsHeaders);
      }
      throw new ApiError(405, "method_not_allowed");
    }

    if (routePath === "/avatars/uploads") {
      if (req.method !== "POST") {
        throw new ApiError(405, "method_not_allowed");
      }
      const upload = await handlePostAvatarUpload(req, ownerUserId, config);
      return jsonResponse(200, upload, corsHeaders);
    }

    const avatarFinishMatch = routePath.match(
      /^\/avatars\/uploads\/([^/]+)\/finish$/,
    );
    if (avatarFinishMatch) {
      if (req.method !== "POST") {
        throw new ApiError(405, "method_not_allowed");
      }
      const finished = await handlePostAvatarUploadFinish(
        avatarFinishMatch[1],
        ownerUserId,
        config,
      );
      return jsonResponse(200, finished, corsHeaders);
    }

    if (routePath === "/fortunes/latest") {
      if (req.method !== "GET") {
        throw new ApiError(405, "method_not_allowed");
      }
      const result = await handleGetLatestFortune(ownerUserId, config);
      return jsonResponse(200, result, corsHeaders);
    }

    if (routePath === "/initial/retry") {
      if (req.method !== "POST") {
        throw new ApiError(405, "method_not_allowed");
      }
      const result = await handlePostInitialRetry(ownerUserId, config);
      return jsonResponse(202, result, corsHeaders);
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
