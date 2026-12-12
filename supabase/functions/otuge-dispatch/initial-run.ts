import { type SupabaseClient } from "npm:@supabase/supabase-js@2";
import type { OtugeConfig } from "../_shared/config.ts";
import type { FortuneProfile } from "./fortune-provider.ts";
import { generateFortuneForUser } from "./generate-for-user.ts";

type Claim = { claimed: false } | {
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

export interface InitialRunDeps {
  apiKey?: string;
  fetcher?: typeof fetch;
  /** Simulated clock (local tests only); omitted in production so the DB clock is used. */
  now?: string;
}

/**
 * One initial run: claim (DB re-checks delivery, consent version, profile and avatar), preflight,
 * generate through generateFortuneForUser, then publish or mark failed.
 * Returns true when the fortune was published.
 */
export async function dispatchInitial(
  admin: Pick<SupabaseClient, "rpc">,
  userId: string,
  config: OtugeConfig,
  deps: InitialRunDeps = {},
): Promise<boolean> {
  const consent = {
    p_required_notice_version: config.consent.noticeVersion,
    p_required_fields_version: config.consent.fieldsVersion,
  };
  const clock = deps.now ? { p_now: deps.now } : {};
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

    const fortune = await generateFortuneForUser({
      slotKind: "initial",
      consentValid: gate.data === true,
      profile: claim.profile_snapshot,
      poseDescription: claim.pose_description,
      draftBody: claim.draft_body,
      targetDate: claim.target_date,
      targetTime: claim.target_time,
    }, {
      llm: config.llm,
      userId,
      apiKey: deps.apiKey ?? Deno.env.get("OPENAI_API_KEY"),
      fetcher: deps.fetcher,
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
