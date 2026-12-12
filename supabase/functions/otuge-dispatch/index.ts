import { timingSafeEqual } from "node:crypto";
import { loadConfig, type OtugeConfig } from "../_shared/config.ts";
import { createStatelessClient } from "../otuge-api/http.ts";
import { dispatchInitial } from "./initial-run.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function authorized(req: Request, config: OtugeConfig): Promise<boolean> {
  const token = req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return false;

  const encoder = new TextEncoder();
  const digest = (secret: string) =>
    crypto.subtle.digest("SHA-256", encoder.encode(secret));
  const internalToken = Deno.env.get("OTUGE_INTERNAL_DISPATCH_TOKEN")?.trim();
  const [provided, serviceRole, internal] = await Promise.all([
    digest(token),
    digest(config.supabaseServiceRoleKey),
    digest(internalToken || config.supabaseServiceRoleKey),
  ]);
  const matchesRole = timingSafeEqual(
    new Uint8Array(provided),
    new Uint8Array(serviceRole),
  );
  const matchesInternal = timingSafeEqual(
    new Uint8Array(provided),
    new Uint8Array(internal),
  );
  return matchesRole || matchesInternal;
}

function json(status: number, payload: unknown): Response {
  return Response.json(payload, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

Deno.serve(async (req) => {
  try {
    const config = loadConfig();
    if (!await authorized(req, config)) {
      return json(401, { code: "unauthenticated" });
    }
    if (req.method !== "POST") {
      return json(405, { code: "method_not_allowed" });
    }

    const body = await req.text();
    let input: unknown;
    try {
      input = body.trim() ? JSON.parse(body) : {};
    } catch {
      return json(422, { code: "invalid_input" });
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return json(422, { code: "invalid_input" });
    }
    const { userId } = input as Record<string, unknown>;
    if (
      userId !== undefined &&
      (typeof userId !== "string" || !UUID_RE.test(userId))
    ) {
      return json(422, { code: "invalid_input" });
    }

    const admin = createStatelessClient(
      config.supabaseUrl,
      config.supabaseServiceRoleKey,
    );
    let userIds: string[];
    if (typeof userId === "string") {
      userIds = [userId];
    } else {
      // Batch mode (future Cron): first return paused initial slots whose resume day has come to
      // "scheduled" (requirements are re-checked in the DB), then run every due initial slot.
      const resumed = await admin.rpc("resume_due_initial_fortune_slots", {
        p_required_notice_version: config.consent.noticeVersion,
        p_required_fields_version: config.consent.fieldsVersion,
      });
      if (resumed.error) throw new Error("resume_due_failed");

      const { data, error } = await admin.rpc(
        "list_scheduled_initial_fortune_users",
      );
      if (error) throw new Error("list_scheduled_failed");
      userIds = data;
    }

    const results = await Promise.allSettled(
      userIds.map((id) => dispatchInitial(admin, id, config)),
    );
    const published = results.filter((result) =>
      result.status === "fulfilled" && result.value
    ).length;
    const errors = results.filter((result) =>
      result.status === "rejected"
    ).length;
    if (errors) console.error(`[otuge-dispatch] failed_runs:${errors}`);
    return json(errors ? 503 : 200, { published, errors });
  } catch {
    console.error("[otuge-dispatch] request_failed");
    return json(503, { code: "service_unavailable" });
  }
});
