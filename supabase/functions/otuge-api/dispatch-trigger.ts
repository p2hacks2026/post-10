import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import type { OtugeConfig } from "../_shared/config.ts";

/**
 * Placeholder hook for initial fortune slot reservation & dispatch.
 * Connected to reserve_initial_fortune_slot RPC and otuge-dispatch in Unit 3.
 */
export async function tryReserveAndTriggerInitial(
  _adminClient: SupabaseClient,
  _ownerUserId: string,
  _config: OtugeConfig,
): Promise<void> {
  return;
}
