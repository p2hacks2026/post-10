/**
 * Developer-only Web Push reception test (Issue #9). The rules live in handler.ts; this file only
 * wires the environment, the service-role DB client (used internally, never accepted from callers)
 * and the transport. Independent of the daily Cron and of fortune generation.
 */
import { loadConfig } from "../_shared/config.ts";
import { loadPushSettings } from "../_shared/push-config.ts";
import { fetchTransport, mockTransport } from "../_shared/push-sender.ts";
import { createStatelessClient } from "../otuge-api/http.ts";
import { handlePushTest, type PushTestStore, type TestSubscriptionRow } from "./handler.ts";

Deno.serve(async (req) => {
  try {
    const config = loadConfig();
    const admin = createStatelessClient(config.supabaseUrl, config.supabaseServiceRoleKey);
    const store: PushTestStore = {
      async list(userId, subscriptionId, limit) {
        let query = admin
          .from("push_subscriptions")
          .select("id, endpoint, p256dh, auth, expiration_time")
          .eq("user_id", userId)
          .order("updated_at", { ascending: false })
          .limit(limit);
        if (subscriptionId) query = query.eq("id", subscriptionId);
        const { data, error } = await query;
        if (error) throw new Error("query_failed");
        return (data ?? []) as TestSubscriptionRow[];
      },
      async remove(userId, subscriptionId) {
        const { error } = await admin
          .from("push_subscriptions")
          .delete()
          .eq("id", subscriptionId)
          .eq("user_id", userId);
        if (error) throw new Error("query_failed");
      },
    };
    return await handlePushTest(req, {
      testToken: Deno.env.get("OTUGE_INTERNAL_PUSH_TEST_TOKEN"),
      dispatchToken: Deno.env.get("OTUGE_INTERNAL_DISPATCH_TOKEN"),
      serviceRoleKey: config.supabaseServiceRoleKey,
      settings: loadPushSettings(),
      store,
      transportFor: (mode) => mode === "live" ? fetchTransport : mockTransport,
    });
  } catch {
    console.error("[otuge-push-test] request_failed");
    return Response.json({ code: "service_unavailable" }, {
      status: 503,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
});
