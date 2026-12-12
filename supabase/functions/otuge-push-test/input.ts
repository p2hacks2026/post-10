import { PushInputError } from "../_shared/push-subscription.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_KEYS = new Set(["userId", "subscriptionId", "dryRun"]);

export interface TestSendInput {
  userId: string;
  subscriptionId: string | null;
  dryRun: boolean;
}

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
  if (Object.keys(errors).length) throw new PushInputError(errors);
  return {
    userId: (userId as string).toLowerCase(),
    subscriptionId: typeof subscriptionId === "string" ? subscriptionId.toLowerCase() : null,
    dryRun: dryRun === true,
  };
}
