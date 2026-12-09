import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import type { OtugeConfig } from "../_shared/config.ts";
import { ApiError } from "./http.ts";

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };

export function initialRpcArgs(ownerUserId: string, config: OtugeConfig) {
  return {
    p_user_id: ownerUserId,
    p_required_notice_version: config.consent.noticeVersion,
    p_required_fields_version: config.consent.fieldsVersion,
  };
}

export async function triggerInitial(
  ownerUserId: string,
  config: OtugeConfig,
): Promise<void> {
  const dispatch = async () => {
    try {
      const response = await fetch(
        new URL("/functions/v1/otuge-dispatch", config.supabaseUrl),
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${
              Deno.env.get("OTUGE_INTERNAL_DISPATCH_TOKEN")?.trim() ||
              config.supabaseServiceRoleKey
            }`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ userId: ownerUserId }),
          signal: AbortSignal.timeout(30_000),
        },
      );
      await response.body?.cancel();
      if (!response.ok) {
        console.error(`[otuge-api] dispatch_failed:${response.status}`);
      }
    } catch {
      console.error("[otuge-api] dispatch_unreachable");
    }
  };

  if (typeof EdgeRuntime !== "undefined") {
    EdgeRuntime.waitUntil(dispatch());
  } else {
    await dispatch();
  }
}

export async function tryReserveAndTriggerInitial(
  adminClient: SupabaseClient,
  ownerUserId: string,
  config: OtugeConfig,
): Promise<void> {
  const { data, error } = await adminClient.rpc(
    "reserve_initial_fortune_slot",
    initialRpcArgs(ownerUserId, config),
  );

  if (error) {
    console.error(`[otuge-api] initial_reservation_failed:${error.code}`);
    throw new ApiError(503, "service_unavailable");
  }
  if (data.should_dispatch) await triggerInitial(ownerUserId, config);
}
