import { PushInputError } from "../_shared/push-subscription.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_KEYS = new Set(["userId", "subscriptionId", "dryRun"]);

export interface TestSendInput {
  userId: string;
  subscriptionId: string | null;
  /** true unless the request says "dryRun": false explicitly. */
  dryRun: boolean;
}

/**
 * { userId, subscriptionId?, dryRun? }. Anything else (title, body, url, endpoint ...) is refused.
 * dryRun defaults to true: nothing is sent unless the caller writes "dryRun": false, and a real send
 * must name the one subscription to send to.
 */
export function parseTestSendInput(body: Record<string, unknown>): TestSendInput {
  const errors: Record<string, string> = {};
  for (const key of Object.keys(body)) {
    if (!ALLOWED_KEYS.has(key)) errors[key] = "not_allowed";
  }
  const { userId, subscriptionId, dryRun } = body;
  if (typeof userId !== "string" || !UUID_RE.test(userId)) errors.userId = "required";
  if (
    subscriptionId !== undefined &&
    (typeof subscriptionId !== "string" || !UUID_RE.test(subscriptionId))
  ) {
    errors.subscriptionId = "invalid";
  }
  if (dryRun !== undefined && typeof dryRun !== "boolean") errors.dryRun = "invalid";
  if (dryRun === false && subscriptionId === undefined) {
    errors.subscriptionId = "required_for_send";
  }
  if (Object.keys(errors).length) throw new PushInputError(errors);
  return {
    userId: (userId as string).toLowerCase(),
    subscriptionId: typeof subscriptionId === "string" ? subscriptionId.toLowerCase() : null,
    dryRun: dryRun !== false,
  };
}
