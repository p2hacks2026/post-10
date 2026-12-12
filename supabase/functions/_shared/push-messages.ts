import type { PushNotificationPayload, PushSendOptions } from "./push-sender.ts";

/**
 * Notification copy and delivery options, kept in one place so the designer's wording can replace
 * them without touching the sending code. Changing this file needs an Edge Functions redeploy.
 * Texts must not contain personal data, fortune text or anything that would be wrong if read later:
 * a delivered notification cannot be recalled.
 */
export const PUSH_MESSAGES = {
  /** Developer-only reception test (otuge-push-test). Fixed: callers cannot change it. */
  test: {
    payload: { title: "オツゲ", body: "通知の受信テストです。", url: "/fortune" },
    options: { ttl: 600, urgency: "high", topic: "otuge-test" },
  },
  // Phase 2 adds the daily-publish message here once the designer decides the copy.
} as const satisfies Record<
  string,
  { payload: PushNotificationPayload; options: PushSendOptions }
>;
