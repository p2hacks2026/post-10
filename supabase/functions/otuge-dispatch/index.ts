import { timingSafeEqual } from "node:crypto";
import { type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { loadConfig, type OtugeConfig } from "../_shared/config.ts";
import { createStatelessClient } from "../otuge-api/http.ts";
import { generateFortune } from "./fortune-provider.ts";
import { runDailyBatch } from "./schedule.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Claim = { claimed: false } | {
  claimed: true;
  slot_id: string;
  generation: number;
  run_token: string;
  profile_snapshot: { occupation: string; about: string };
  pose_description: string;
  draft_body: string;
  target_date: string;
  target_time: string;
};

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

// A simulated clock is accepted only when the local test runner enables it (never in the cloud).
function testClockEnabled(): boolean {
  return Deno.env.get("OTUGE_DISPATCH_TEST_CLOCK")?.trim() === "1";
}

async function dispatchInitial(
  admin: SupabaseClient,
  userId: string,
  config: OtugeConfig,
  now?: string,
): Promise<boolean> {
  const consent = {
    p_required_notice_version: config.consent.noticeVersion,
    p_required_fields_version: config.consent.fieldsVersion,
  };
  const clock = now ? { p_now: now } : {};
  const { data, error } = await admin.rpc("claim_initial_fortune_slot", {
    p_user_id: userId,
    ...consent,
    ...clock,
  });
  if (error) throw new Error("claim_failed");

  const claim = data as Claim;
  if (!claim.claimed) return false;

  const run = {
    p_slot_id: claim.slot_id,
    p_user_id: userId,
    p_run_token: claim.run_token,
    p_generation: claim.generation,
  };
  try {
    const gate = await admin.rpc("initial_fortune_can_generate", {
      ...run,
      ...consent,
      ...clock,
    });
    if (gate.error) throw new Error("preflight_failed");

    const fortune = await generateFortune({
      slotKind: "initial",
      consentValid: gate.data === true,
      profile: claim.profile_snapshot,
      poseDescription: claim.pose_description,
      draftBody: claim.draft_body,
      targetDate: claim.target_date,
      targetTime: claim.target_time,
    }, {
      ...config.llm,
      apiKey: Deno.env.get("OPENAI_API_KEY"),
    });

    if (fortune) {
      const completed = await admin.rpc("complete_initial_fortune_slot", {
        ...run,
        ...consent,
        p_body: fortune.body,
        p_body_source: fortune.bodySource,
        p_llm_error_code: fortune.llmErrorCode,
        ...clock,
      });
      if (completed.error) throw new Error("publish_failed");
      if (completed.data.completed) return true;
    }
  } catch (error) {
    // The request may have reached the provider. An explicit retry is required.
    const failed = await admin.rpc("fail_initial_fortune_slot", run);
    if (failed.error) console.error("[otuge-dispatch] mark_failed_error");
    throw error;
  }

  const failed = await admin.rpc("fail_initial_fortune_slot", run);
  if (failed.error) throw new Error("mark_failed_error");
  return false;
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
    const { userId, now } = input as Record<string, unknown>;
    if (
      userId !== undefined &&
      (typeof userId !== "string" || !UUID_RE.test(userId))
    ) {
      return json(422, { code: "invalid_input" });
    }
    if (
      now !== undefined &&
      (!testClockEnabled() || typeof now !== "string" ||
        Number.isNaN(Date.parse(now)))
    ) {
      return json(422, { code: "invalid_input" });
    }
    const clockNow = typeof now === "string" ? new Date(now).toISOString() : undefined;

    const admin = createStatelessClient(
      config.supabaseUrl,
      config.supabaseServiceRoleKey,
    );
    let userIds: string[];
    if (typeof userId === "string") {
      userIds = [userId];
    } else {
      // Batch mode (Cron): first return paused initial slots whose resume day has come to
      // "scheduled" (requirements are re-checked in the DB), then run every due initial slot
      // (including ones whose immediate dispatch from otuge-api never arrived). Daily slots follow.
      const resumed = await admin.rpc("resume_due_initial_fortune_slots", {
        p_required_notice_version: config.consent.noticeVersion,
        p_required_fields_version: config.consent.fieldsVersion,
        ...(clockNow ? { p_now: clockNow } : {}),
      });
      if (resumed.error) throw new Error("resume_due_failed");

      const { data, error } = await admin.rpc(
        "list_scheduled_initial_fortune_users",
      );
      if (error) throw new Error("list_scheduled_failed");
      userIds = data;
    }

    const results = await Promise.allSettled(
      userIds.map((id) => dispatchInitial(admin, id, config, clockNow)),
    );
    const published = results.filter((result) =>
      result.status === "fulfilled" && result.value
    ).length;
    let errors = results.filter((result) =>
      result.status === "rejected"
    ).length;
    if (errors) console.error(`[otuge-dispatch] failed_runs:${errors}`);
    if (typeof userId === "string") {
      return json(errors ? 503 : 200, { published, errors });
    }

    const daily = await runDailyBatch({
      rpc: (fn, args) => admin.rpc(fn, args),
      generate: (fortuneInput) =>
        generateFortune(fortuneInput, {
          ...config.llm,
          apiKey: Deno.env.get("OPENAI_API_KEY"),
        }),
      storage: {
        remove: (bucket, keys) => admin.storage.from(bucket).remove(keys),
      },
      consent: config.consent,
      now: clockNow,
    });
    errors += daily.errors;
    return json(errors ? 503 : 200, { published, errors, daily });
  } catch {
    console.error("[otuge-dispatch] request_failed");
    return json(503, { code: "service_unavailable" });
  }
});
