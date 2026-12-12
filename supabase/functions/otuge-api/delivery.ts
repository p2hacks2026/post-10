import type { OtugeConfig } from "../_shared/config.ts";
import {
  ApiError,
  createStatelessClient,
  parseJsonObject,
  type ProfilePayload,
} from "./http.ts";

export type InitialStatus =
  | "missing_requirements"
  | "processing"
  | "failed"
  | "paused"
  | "completed";

export interface AvatarSummaryResponse {
  id: string;
}

/** `Delivery` in contracts/api.md. `resumeOn` is set only while the resume day is still ahead. */
export interface DeliveryResponse {
  enabled: boolean;
  resumeOn: string | null;
}

/**
 * Converts the stored delivery row into the API shape for the given JST date.
 * Same rule as public.otuge_delivery_view / otuge_delivery_is_active in the DB:
 *  - stopped:        enabled=false, resumeOn=null
 *  - waiting resume: enabled=true,  resumeOn=<future JST date>
 *  - active:         enabled=true,  resumeOn=null (a past resume_on is no longer reported)
 */
export function toDeliveryResponse(
  row: { delivery_enabled?: boolean | null; resume_on?: string | null } | null,
  todayJst: string,
): DeliveryResponse {
  const enabled = row?.delivery_enabled ?? true;
  const resumeOn = row?.resume_on ?? null;
  return {
    enabled,
    resumeOn: enabled && resumeOn !== null && resumeOn > todayJst
      ? resumeOn
      : null,
  };
}

/** True while the latest fortune is hidden and no generation may start (stopped or waiting). */
export function isDeliverySuspended(delivery: DeliveryResponse): boolean {
  return !delivery.enabled || delivery.resumeOn !== null;
}

export function parseDeliveryInput(
  payload: Record<string, unknown>,
): { enabled: boolean } {
  if (typeof payload.enabled !== "boolean") {
    throw new ApiError(422, "invalid_input", { enabled: "required" });
  }
  return { enabled: payload.enabled };
}

/** initialStatus of GET /me. Consistent with GET /fortunes/latest and the DB reservation rules. */
export function computeInitialStatus(params: {
  profile: ProfilePayload;
  consentAccepted: boolean;
  avatar: AvatarSummaryResponse | null;
  delivery: DeliveryResponse;
  initialCompletedDate: string | null;
  initialSlotStatus: string | null;
}): InitialStatus {
  const {
    profile,
    consentAccepted,
    avatar,
    delivery,
    initialCompletedDate,
    initialSlotStatus,
  } = params;

  if (initialCompletedDate !== null || initialSlotStatus === "published") {
    return "completed";
  }

  // Same rule as GET /fortunes/latest returning "stopped" (stopped or waiting to resume).
  const deliverySuspended = isDeliverySuspended(delivery);

  const hasAllRequirements = Boolean(
    profile.occupation?.trim() &&
      profile.about?.trim() &&
      profile.gender?.trim() &&
      profile.birthDate &&
      consentAccepted &&
      avatar !== null,
  );

  if (initialSlotStatus !== null) {
    if (deliverySuspended) {
      return "paused";
    }
    if (initialSlotStatus === "paused") {
      // The resume day has come. The same slot goes back to "scheduled" once the requirements
      // are re-checked (resume_due_initial_fortune_slots or the next registration save).
      return hasAllRequirements ? "processing" : "missing_requirements";
    }
    if (initialSlotStatus === "failed") {
      return "failed";
    }
    return "processing";
  }

  if (!hasAllRequirements) {
    return "missing_requirements";
  }
  if (deliverySuspended) {
    return "paused";
  }
  return "processing";
}

/** PUT /delivery. Stop is immediate; resume only registers the next JST day. Never dispatches. */
export async function handlePutDelivery(
  req: Request,
  ownerUserId: string,
  config: OtugeConfig,
): Promise<DeliveryResponse> {
  const { enabled } = parseDeliveryInput(await parseJsonObject(req));

  const adminClient = createStatelessClient(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
  );
  const { data, error } = await adminClient.rpc("set_delivery_enabled", {
    p_user_id: ownerUserId,
    p_enabled: enabled,
  });

  if (error || !data || typeof data.enabled !== "boolean") {
    console.error(
      `[otuge-api] delivery_update_failed:${error?.code ?? "invalid_result"}`,
    );
    throw new ApiError(503, "service_unavailable");
  }

  return {
    enabled: data.enabled,
    resumeOn: typeof data.resumeOn === "string" ? data.resumeOn : null,
  };
}
