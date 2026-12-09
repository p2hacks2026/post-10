import type { OtugeConfig } from "../_shared/config.ts";
import { initialRpcArgs, triggerInitial } from "./dispatch-trigger.ts";
import { ApiError, createStatelessClient } from "./http.ts";

export async function handlePostInitialRetry(
  ownerUserId: string,
  config: OtugeConfig,
): Promise<{ initialStatus: "processing" }> {
  const admin = createStatelessClient(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
  );
  const { data, error } = await admin.rpc(
    "retry_failed_initial_fortune_slot",
    initialRpcArgs(ownerUserId, config),
  );
  if (error) {
    console.error(`[otuge-api] initial_retry_failed:${error.code}`);
    throw new ApiError(503, "service_unavailable");
  }
  if (!data.ok) throw new ApiError(409, "initial_retry_unavailable");
  if (data.should_dispatch) await triggerInitial(ownerUserId, config);
  return { initialStatus: "processing" };
}
