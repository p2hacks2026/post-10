/**
 * Web Push subscription API (Issue #9, Phase 1). The owner always comes from the verified JWT.
 *
 *   GET    /push/config                -> { available, publicKey }
 *   POST   /push/subscriptions         -> { subscriptionId, enabled: true }   (PushSubscription.toJSON())
 *   POST   /push/subscriptions/status  -> { subscriptionId, enabled }         ({ endpoint })
 *   DELETE /push/subscriptions/{id}    -> { enabled: false }
 *
 * Only registration needs the feature to be on for the user. Status and delete always work, so a
 * user can still unsubscribe after notifications were turned off or the user left the test list.
 * Endpoints and keys are never logged and never returned.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import {
  loadPushSettings,
  type PushSettings,
  resolvePushAccess,
  usablePushSettings,
} from "../_shared/push-config.ts";
import {
  MAX_ENDPOINT_LENGTH,
  MAX_SUBSCRIPTION_BODY_BYTES,
  parsePushSubscription,
  PushInputError,
  type PushSubscriptionInput,
  readJsonObjectLimited,
} from "../_shared/push-subscription.ts";
import { ApiError } from "./http.ts";

/** Browsers/devices kept per user. A new one beyond this drops the least recently registered. */
export const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 5;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RegisterResult =
  | { status: "registered"; subscriptionId: string }
  | { status: "conflict" };

export interface PushSubscriptionStore {
  register(
    userId: string,
    input: PushSubscriptionInput,
    maxPerUser: number,
  ): Promise<RegisterResult>;
  findIdByEndpoint(userId: string, endpoint: string): Promise<string | null>;
  remove(userId: string, subscriptionId: string): Promise<void>;
}

export interface PushConfigResponse {
  available: boolean;
  publicKey: string | null;
}

export interface PushSubscriptionStateResponse {
  subscriptionId: string | null;
  enabled: boolean;
}

function toInputError(error: unknown): never {
  if (error instanceof PushInputError) {
    throw new ApiError(422, "invalid_input", error.fieldErrors);
  }
  throw error;
}

export async function handleGetPushConfig(
  ownerUserId: string,
  settings: PushSettings = loadPushSettings(),
): Promise<PushConfigResponse> {
  const usable = await usablePushSettings(settings);
  if (resolvePushAccess(usable, ownerUserId) !== "allowed") {
    return { available: false, publicKey: null };
  }
  return { available: true, publicKey: usable.vapid!.publicKey };
}

export async function handlePostPushSubscription(
  req: Request,
  ownerUserId: string,
  store: PushSubscriptionStore,
  settings: PushSettings = loadPushSettings(),
): Promise<PushSubscriptionStateResponse> {
  const usable = await usablePushSettings(settings);
  if (resolvePushAccess(usable, ownerUserId) !== "allowed") {
    await req.body?.cancel();
    throw new ApiError(409, "push_unavailable");
  }
  let input: PushSubscriptionInput;
  try {
    const body = await readJsonObjectLimited(req, MAX_SUBSCRIPTION_BODY_BYTES);
    input = await parsePushSubscription(body);
  } catch (error) {
    toInputError(error);
  }
  const result = await store.register(ownerUserId, input, MAX_PUSH_SUBSCRIPTIONS_PER_USER);
  if (result.status === "conflict") {
    // The endpoint is registered to another account. Never move it; the browser must subscribe again.
    throw new ApiError(409, "push_subscription_conflict");
  }
  return { subscriptionId: result.subscriptionId, enabled: true };
}

export async function handlePostPushSubscriptionStatus(
  req: Request,
  ownerUserId: string,
  store: PushSubscriptionStore,
): Promise<PushSubscriptionStateResponse> {
  let endpoint: unknown;
  try {
    ({ endpoint } = await readJsonObjectLimited(req, MAX_SUBSCRIPTION_BODY_BYTES));
  } catch (error) {
    toInputError(error);
  }
  if (typeof endpoint !== "string" || endpoint.length === 0) {
    throw new ApiError(422, "invalid_input", { endpoint: "required" });
  }
  if (endpoint.length > MAX_ENDPOINT_LENGTH) {
    throw new ApiError(422, "invalid_input", { endpoint: "invalid" });
  }
  // Another user's endpoint answers exactly like an unknown one.
  const subscriptionId = await store.findIdByEndpoint(ownerUserId, endpoint);
  return { subscriptionId, enabled: subscriptionId !== null };
}

/**
 * Idempotent: deleting an unknown id, an already deleted one or another user's one all answer
 * { enabled: false } and change nothing else, so retries after a lost response are safe and the
 * answer does not reveal whether another user's id exists. A malformed id is 404.
 */
export async function handleDeletePushSubscription(
  subscriptionIdParam: string,
  ownerUserId: string,
  store: PushSubscriptionStore,
): Promise<{ enabled: false }> {
  if (!UUID_RE.test(subscriptionIdParam)) {
    throw new ApiError(404, "not_found");
  }
  await store.remove(ownerUserId, subscriptionIdParam.toLowerCase());
  return { enabled: false };
}

function queryFailed(code: string | undefined): never {
  console.error(`[otuge-api] query_failed:push_subscriptions:${code ?? "unknown"}`);
  throw new ApiError(503, "service_unavailable");
}

/** Store backed by the service-role client (the only role with access to push_subscriptions). */
export function createPushSubscriptionStore(admin: SupabaseClient): PushSubscriptionStore {
  return {
    async register(userId, input, maxPerUser) {
      const { data, error } = await admin.rpc("register_push_subscription", {
        p_user_id: userId,
        p_endpoint: input.endpoint,
        p_p256dh: input.p256dh,
        p_auth: input.auth,
        p_expiration_time: input.expirationTime?.toISOString() ?? null,
        p_max_per_user: maxPerUser,
      });
      if (error) queryFailed(error.code);
      if (data?.status === "conflict") return { status: "conflict" };
      if (data?.status !== "registered" || typeof data.subscription_id !== "string") {
        queryFailed("unexpected_result");
      }
      if (data.evicted > 0) {
        console.log(`[OTUGE_PUSH] subscriptions_evicted:${data.evicted}`);
      }
      return { status: "registered", subscriptionId: data.subscription_id };
    },
    async findIdByEndpoint(userId, endpoint) {
      const { data, error } = await admin
        .from("push_subscriptions")
        .select("id")
        .eq("user_id", userId)
        .eq("endpoint", endpoint)
        .maybeSingle();
      if (error) queryFailed(error.code);
      return data?.id ?? null;
    },
    async remove(userId, subscriptionId) {
      const { error } = await admin
        .from("push_subscriptions")
        .delete()
        .eq("id", subscriptionId)
        .eq("user_id", userId);
      if (error) queryFailed(error.code);
    },
  };
}
