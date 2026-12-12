/**
 * Developer-only Web Push reception test (Issue #9). Not a user API. See docs/web-push.md section 8.
 *
 *   POST /functions/v1/otuge-push-test
 *   Authorization: Bearer <OTUGE_INTERNAL_PUSH_TEST_TOKEN>
 *   { "userId": "<uuid>" }                                              -> dry run (default)
 *   { "userId": "<uuid>", "subscriptionId": "<uuid>", "dryRun": false } -> one real send
 *
 * Authentication accepts only the dedicated test token. It is refused when unset, shorter than
 * 32 characters, or equal to the service role key or OTUGE_INTERNAL_DISPATCH_TOKEN, and the service
 * role key itself is never accepted as a caller credential (the function still uses it internally
 * for the DB). Targets must be in OTUGE_PUSH_TEST_USER_IDS and allowed normal notifications.
 * The message is fixed (PUSH_MESSAGES.test, opens /fortune). One subscription per real send, and it
 * must belong to the given user. Dry runs and every refusal send nothing.
 */
import { bearerMatchesAny, sameSecret } from "../_shared/internal-auth.ts";
import {
  isTestTarget,
  type PushMode,
  type PushSettings,
  usablePushSettings,
} from "../_shared/push-config.ts";
import { PUSH_MESSAGES } from "../_shared/push-messages.ts";
import {
  type PushOutcome,
  type PushTransport,
  sendPushNotification,
} from "../_shared/push-sender.ts";
import { PushInputError, readJsonObjectLimited } from "../_shared/push-subscription.ts";
import { parseTestSendInput } from "./input.ts";

export const MIN_TEST_TOKEN_LENGTH = 32;
/** Rows a dry run lists (the per-user device limit is 3, so this is never reached in practice). */
const DRY_RUN_LIMIT = 10;

export interface TestSubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  expiration_time: string | null;
}

export interface PushTestStore {
  list(userId: string, subscriptionId: string | null, limit: number): Promise<TestSubscriptionRow[]>;
  remove(userId: string, subscriptionId: string): Promise<void>;
}

export interface PushTestDeps {
  /** OTUGE_INTERNAL_PUSH_TEST_TOKEN */
  testToken: string | undefined;
  /** OTUGE_INTERNAL_DISPATCH_TOKEN (only to refuse reusing it here) */
  dispatchToken: string | undefined;
  /** SUPABASE_SERVICE_ROLE_KEY (only to refuse reusing it here) */
  serviceRoleKey: string;
  settings: PushSettings;
  store: PushTestStore;
  transportFor: (mode: Exclude<PushMode, "off">) => PushTransport;
  log?: (line: string) => void;
}

function json(status: number, payload: unknown): Response {
  return Response.json(payload, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

const loggedTokenProblems = new Set<string>();

/** Why the configured token is unusable, or null. Never includes the token. */
export async function testTokenProblem(
  deps: Pick<PushTestDeps, "testToken" | "dispatchToken" | "serviceRoleKey">,
): Promise<string | null> {
  const token = deps.testToken?.trim() ?? "";
  if (!token) return "token_not_configured";
  if (token.length < MIN_TEST_TOKEN_LENGTH || /\s/.test(token)) return "token_invalid";
  if (await sameSecret(token, deps.serviceRoleKey)) return "token_reuses_service_role_key";
  const dispatch = deps.dispatchToken?.trim();
  if (dispatch && await sameSecret(token, dispatch)) return "token_reuses_dispatch_token";
  return null;
}

export async function handlePushTest(req: Request, deps: PushTestDeps): Promise<Response> {
  const log = deps.log ?? console.error;
  const problem = await testTokenProblem(deps);
  if (problem) {
    const line = `[otuge-push-test] ${problem}`;
    if (!loggedTokenProblems.has(line)) {
      loggedTokenProblems.add(line);
      log(line);
    }
  }
  if (problem || !(await bearerMatchesAny(req, [deps.testToken!.trim()]))) {
    await req.body?.cancel();
    return json(401, { code: "unauthenticated" });
  }
  if (req.method !== "POST") {
    await req.body?.cancel();
    return json(405, { code: "method_not_allowed" });
  }

  let input;
  try {
    input = parseTestSendInput(await readJsonObjectLimited(req, 1024));
  } catch (error) {
    if (error instanceof PushInputError) {
      return json(422, { code: "invalid_input", fieldErrors: error.fieldErrors });
    }
    throw error;
  }

  const settings = await usablePushSettings(deps.settings, log);
  if (settings.mode === "off") return json(409, { code: "push_disabled" });
  if (!settings.usable || !settings.vapid) {
    return json(503, { code: "push_misconfigured", problems: settings.problems });
  }
  if (settings.testUsers.kind === "invalid") {
    return json(503, { code: "push_misconfigured", problems: ["push_test_user_ids_invalid"] });
  }
  if (!isTestTarget(settings, input.userId)) return json(403, { code: "not_test_user" });

  // Filtering by user and id together is what proves the subscription belongs to this user.
  const rows = await deps.store.list(input.userId, input.subscriptionId, DRY_RUN_LIMIT);
  if (rows.length === 0) return json(404, { code: "no_subscription" });

  if (input.dryRun) {
    return json(200, {
      mode: settings.mode,
      dryRun: true,
      subscriptionIds: rows.map((row) => row.id),
    });
  }

  const row = rows[0];
  if (rows.length !== 1 || row.id !== input.subscriptionId) {
    return json(404, { code: "no_subscription" });
  }
  let result: { outcome: PushOutcome | "expired"; status: number | null; service: string | null };
  if (row.expiration_time && Date.parse(row.expiration_time) <= Date.now()) {
    await deps.store.remove(input.userId, row.id);
    result = { outcome: "expired", status: null, service: null };
  } else {
    const message = PUSH_MESSAGES.test;
    result = await sendPushNotification(
      row,
      { ...message.payload },
      { ...message.options },
      settings.vapid,
      deps.transportFor(settings.mode),
    );
    console.log(
      `[OTUGE_PUSH] test_send mode=${settings.mode} service=${result.service ?? "unknown"} ` +
        `status=${result.status ?? "none"} outcome=${result.outcome}`,
    );
    if (result.outcome === "gone") await deps.store.remove(input.userId, row.id);
  }
  return json(200, {
    mode: settings.mode,
    dryRun: false,
    result: { subscriptionId: row.id, ...result },
  });
}
