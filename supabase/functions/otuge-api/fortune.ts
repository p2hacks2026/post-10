import type { OtugeConfig } from "../_shared/config.ts";
import { ApiError, createStatelessClient } from "./http.ts";

export async function handleGetLatestFortune(
  ownerUserId: string,
  config: OtugeConfig,
): Promise<unknown> {
  const admin = createStatelessClient(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
  );
  const { data, error } = await admin.rpc("get_latest_fortune", {
    p_user_id: ownerUserId,
  });
  if (error) {
    console.error(`[otuge-api] latest_fortune_failed:${error.code}`);
    throw new ApiError(503, "service_unavailable");
  }
  return data;
}
