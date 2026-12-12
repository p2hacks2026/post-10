/**
 * Developer-only Web Push reception test (Issue #9, Phase 1). Not a user API.
 *
 *   POST /functions/v1/otuge-push-test
 *   Authorization: Bearer <service role key>        (nothing else is accepted)
 *   { "userId": "<uuid>", "subscriptionId"?: "<uuid>", "dryRun"?: true }
 *
 * Sends the fixed test message (PUSH_MESSAGES.test) to the subscriptions of ONE user who is listed
 * by UUID in OTUGE_PUSH_LIVE_USER_IDS ("ALL" does not count). The request cannot choose the text,
 * the URL or the endpoint; any other property is refused. At most MAX_PUSH_SUBSCRIPTIONS_PER_USER
 * requests per call. Independent of the daily Cron and of fortune generation.
 */
import { timingSafeEqual } from "node:crypto";
import { loadConfig } from "../_shared/config.ts";
import {
  isExplicitTestUser,
  loadPushSettings,
  usablePushSettings,
} from "../_shared/push-config.ts";
import { PUSH_MESSAGES } from "../_shared/push-messages.ts";
import {
  fetchTransport,
  mockTransport,
  type PushOutcome,
  type PushTransport,
  sendPushNotification,
} from "../_shared/push-sender.ts";
import { PushInputError, readJsonObjectLimited } from "../_shared/push-subscription.ts";
import { parseTestSendInput, type TestSendInput } from "./input.ts";
import { createStatelessClient } from "../otuge-api/http.ts";
import { MAX_PUSH_SUBSCRIPTIONS_PER_USER } from "../otuge-api/push.ts";

function json(status: number, payload: unknown): Response {
  return Response.json(payload, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

async function isServiceRole(req: Request, serviceRoleKey: string): Promise<boolean> {
  const token = req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return false;
  const digest = (value: string) =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  const [provided, expected] = await Promise.all([digest(token), digest(serviceRoleKey)]);
  return timingSafeEqual(new Uint8Array(provided), new Uint8Array(expected));
}

interface SubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  expiration_time: string | null;
}

Deno.serve(async (req) => {
  try {
    const config = loadConfig();
    if (!await isServiceRole(req, config.supabaseServiceRoleKey)) {
      await req.body?.cancel();
      return json(401, { code: "unauthenticated" });
    }
    if (req.method !== "POST") {
      await req.body?.cancel();
      return json(405, { code: "method_not_allowed" });
    }

    let input: TestSendInput;
    try {
      input = parseTestSendInput(await readJsonObjectLimited(req, 1024));
    } catch (error) {
      if (error instanceof PushInputError) {
        return json(422, { code: "invalid_input", fieldErrors: error.fieldErrors });
      }
      throw error;
    }

    const settings = await usablePushSettings(loadPushSettings());
    if (settings.mode === "off") return json(409, { code: "push_disabled" });
    if (!settings.usable || !settings.vapid) {
      return json(503, { code: "push_misconfigured", problems: settings.problems });
    }
    if (!isExplicitTestUser(settings, input.userId)) {
      return json(403, { code: "not_test_user" });
    }

    const admin = createStatelessClient(config.supabaseUrl, config.supabaseServiceRoleKey);
    let query = admin
      .from("push_subscriptions")
      .select("id, endpoint, p256dh, auth, expiration_time")
      .eq("user_id", input.userId)
      .order("updated_at", { ascending: false })
      .limit(MAX_PUSH_SUBSCRIPTIONS_PER_USER);
    if (input.subscriptionId) query = query.eq("id", input.subscriptionId);
    const { data, error } = await query;
    if (error) {
      console.error(`[otuge-push-test] query_failed:${error.code ?? "unknown"}`);
      return json(503, { code: "service_unavailable" });
    }
    const rows = (data ?? []) as SubscriptionRow[];
    if (rows.length === 0) return json(404, { code: "no_subscription" });
    if (input.dryRun) {
      return json(200, {
        mode: settings.mode,
        dryRun: true,
        subscriptionIds: rows.map((row) => row.id),
      });
    }

    const transport: PushTransport = settings.mode === "live" ? fetchTransport : mockTransport;
    const message = PUSH_MESSAGES.test;
    const results: Array<{
      subscriptionId: string;
      outcome: PushOutcome | "expired";
      status: number | null;
      service: string | null;
    }> = [];
    // One at a time: at most a handful of requests, and a failure never stops the others.
    for (const row of rows) {
      if (row.expiration_time && Date.parse(row.expiration_time) <= Date.now()) {
        await admin.from("push_subscriptions").delete().eq("id", row.id).eq("user_id", input.userId);
        results.push({ subscriptionId: row.id, outcome: "expired", status: null, service: null });
        continue;
      }
      const result = await sendPushNotification(
        row,
        { ...message.payload },
        { ...message.options },
        settings.vapid,
        transport,
      );
      console.log(
        `[OTUGE_PUSH] test_send mode=${settings.mode} service=${result.service ?? "unknown"} ` +
          `status=${result.status ?? "none"} outcome=${result.outcome}`,
      );
      if (result.outcome === "gone") {
        await admin.from("push_subscriptions").delete().eq("id", row.id).eq("user_id", input.userId);
      }
      results.push({ subscriptionId: row.id, ...result });
    }
    return json(200, { mode: settings.mode, dryRun: false, results });
  } catch {
    console.error("[otuge-push-test] request_failed");
    return json(503, { code: "service_unavailable" });
  }
});
