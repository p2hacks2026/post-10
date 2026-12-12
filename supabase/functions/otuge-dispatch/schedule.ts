// Daily fortune schedule (T017): the batch steps otuge-dispatch runs on every Cron call.
// All time rules, locking and generation checks live in the DB (0007_daily_fortune_schedule.sql);
// this module only orders the calls and keeps one user's failure from stopping the others.
import type { FortuneInput, FortuneProfile, FortuneResult } from "./fortune-provider.ts";

export interface RpcResult {
  data: unknown;
  error: unknown;
}
export type Rpc = (
  fn: string,
  args?: Record<string, unknown>,
) => PromiseLike<RpcResult>;

/**
 * Generates one body for the slot owner. Production wires this to generateFortuneForUser, so the
 * per-user OpenAI opt-in (OTUGE_LLM_LIVE_USER_IDS) is decided exactly as for the initial run.
 */
export type Generate = (
  userId: string,
  input: FortuneInput,
) => Promise<FortuneResult | null>;

export interface StorageRemover {
  remove(bucket: string, keys: string[]): Promise<{ error: unknown }>;
}

export interface ScheduleOptions {
  rpc: Rpc;
  generate: Generate;
  storage: StorageRemover;
  consent: { noticeVersion: string; fieldsVersion: string };
  /** Simulated clock (local tests only). Omitted in production so the DB clock is used. */
  now?: string;
  limits?: { claim?: number; maintenance?: number; garbage?: number; storage?: number };
}

export interface DailyReport {
  maintenance: { published: number; discarded: number; reserved: number } | null;
  generated: number;
  publishedOnComplete: number;
  collectedUsers: number;
  removedFiles: number;
  errors: number;
}

type DailyClaim = { claimed: false; reason?: string } | {
  claimed: true;
  slot_id: string;
  generation: number;
  run_token: string;
  profile_snapshot: FortuneProfile;
  pose_description: string;
  draft_body: string;
  target_date: string;
  target_time: string;
};

const clock = (now?: string) => (now ? { p_now: now } : {});

async function call(rpc: Rpc, fn: string, args: Record<string, unknown>) {
  const result = await rpc(fn, args);
  if (result.error) throw new Error(`${fn}_failed`);
  return result.data;
}

/**
 * One daily run for one user: claim -> pre-send check -> generate -> confirm (publishes if due).
 * Returns "published", "ready" or "skipped". A run that throws after the claim is marked failed and
 * is never sent again (the DB discards the day's slot).
 */
export async function dispatchDaily(
  userId: string,
  options: ScheduleOptions,
): Promise<"published" | "ready" | "skipped"> {
  const { rpc, generate, now } = options;
  const consent = {
    p_required_notice_version: options.consent.noticeVersion,
    p_required_fields_version: options.consent.fieldsVersion,
  };
  const claim = await call(rpc, "claim_daily_fortune_slot", {
    p_user_id: userId,
    ...consent,
    ...clock(now),
  }) as DailyClaim;
  if (!claim.claimed) return "skipped";

  const run = {
    p_slot_id: claim.slot_id,
    p_user_id: userId,
    p_run_token: claim.run_token,
    p_generation: claim.generation,
  };
  const markFailed = async () => {
    const failed = await rpc("fail_daily_fortune_slot", run);
    if (failed.error) console.error("[otuge-dispatch] daily_mark_failed_error");
  };

  try {
    const gate = await call(rpc, "daily_fortune_can_generate", {
      ...run,
      ...consent,
      ...clock(now),
    });
    const fortune = await generate(userId, {
      slotKind: "daily",
      consentValid: gate === true,
      profile: claim.profile_snapshot,
      poseDescription: claim.pose_description,
      draftBody: claim.draft_body,
      targetDate: claim.target_date,
      targetTime: claim.target_time,
    });
    if (fortune) {
      const completed = await call(rpc, "complete_daily_fortune_slot", {
        ...run,
        ...consent,
        p_body: fortune.body,
        p_body_source: fortune.bodySource,
        p_llm_error_code: fortune.llmErrorCode,
        ...clock(now),
      }) as { completed: boolean; published?: boolean };
      if (completed.completed) return completed.published ? "published" : "ready";
      return "skipped";
    }
  } catch (error) {
    await markFailed();
    throw error;
  }
  // Not allowed to send (stopped, consent changed, deadline passed): drop this run.
  await markFailed();
  return "skipped";
}

/** Removes queued files through the Storage API, then acknowledges them in the DB. */
export async function removeQueuedFiles(options: ScheduleOptions): Promise<number> {
  const { rpc, storage } = options;
  const rows = await call(rpc, "list_safe_storage_deletions", {
    p_limit: options.limits?.storage ?? 100,
  }) as { id: number; bucket_id: string; object_key: string }[];
  if (!rows?.length) return 0;

  const byBucket = new Map<string, { ids: number[]; keys: string[] }>();
  for (const row of rows) {
    const entry = byBucket.get(row.bucket_id) ?? { ids: [], keys: [] };
    entry.ids.push(row.id);
    entry.keys.push(row.object_key);
    byBucket.set(row.bucket_id, entry);
  }

  let removed = 0;
  for (const [bucket, entry] of byBucket) {
    // Missing objects are not an error for the Storage API, so a repeated removal is harmless.
    const { error } = await storage.remove(bucket, entry.keys);
    if (error) {
      console.error("[otuge-dispatch] storage_remove_failed");
      continue;
    }
    await call(rpc, "ack_storage_deletions", { p_ids: entry.ids });
    removed += entry.ids.length;
  }
  return removed;
}

/**
 * Batch mode daily steps, run after the initial-slot recovery:
 * 1. publish due / discard expired / reserve today's slots (one DB call)
 * 2. start generation for slots in their start window
 * 3. collect replaced results and unreferenced files
 */
export async function runDailyBatch(options: ScheduleOptions): Promise<DailyReport> {
  const { rpc, now } = options;
  const report: DailyReport = {
    maintenance: null,
    generated: 0,
    publishedOnComplete: 0,
    collectedUsers: 0,
    removedFiles: 0,
    errors: 0,
  };

  try {
    report.maintenance = await call(rpc, "run_daily_fortune_maintenance", {
      p_required_notice_version: options.consent.noticeVersion,
      p_required_fields_version: options.consent.fieldsVersion,
      p_limit: options.limits?.maintenance ?? 500,
      ...clock(now),
    }) as DailyReport["maintenance"];
  } catch {
    console.error("[otuge-dispatch] daily_maintenance_failed");
    report.errors++;
  }

  try {
    // Users who cannot be generated (old consent, incomplete profile) are filtered in the DB before
    // the limit, so they never occupy the batch.
    const userIds = await call(rpc, "list_claimable_daily_fortune_users", {
      p_required_notice_version: options.consent.noticeVersion,
      p_required_fields_version: options.consent.fieldsVersion,
      p_limit: options.limits?.claim ?? 20,
      ...clock(now),
    }) as string[];
    const results = await Promise.allSettled(
      (userIds ?? []).map((id) => dispatchDaily(id, options)),
    );
    for (const result of results) {
      if (result.status === "rejected") report.errors++;
      else if (result.value !== "skipped") {
        report.generated++;
        if (result.value === "published") report.publishedOnComplete++;
      }
    }
  } catch {
    console.error("[otuge-dispatch] daily_claim_list_failed");
    report.errors++;
  }

  try {
    report.collectedUsers = await call(rpc, "collect_fortune_garbage", {
      p_limit: options.limits?.garbage ?? 100,
      ...clock(now),
    }) as number;
    report.removedFiles = await removeQueuedFiles(options);
  } catch {
    console.error("[otuge-dispatch] garbage_collection_failed");
    report.errors++;
  }

  if (report.errors) console.error(`[otuge-dispatch] daily_errors:${report.errors}`);
  return report;
}
