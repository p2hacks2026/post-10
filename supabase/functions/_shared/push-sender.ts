/**
 * Sends one Web Push message to one subscription.
 *
 * Encryption (RFC 8291, aes128gcm) and the VAPID JWT (RFC 8292, ES256) come from
 * @block65/webcrypto-web-push, which only uses the Web Crypto API and only *builds* the request.
 * The HTTP request itself is made here so that it:
 *  - goes only to an allow-listed push service (checked again here, not only at registration),
 *  - never follows a redirect (redirect: "manual"; any 3xx is a failure),
 *  - has a timeout,
 *  - never puts the endpoint, keys, JWT or response body in a log line or an error.
 * The transport can be replaced (tests, OTUGE_PUSH_MODE=mock), so no test ever reaches a real service.
 */
import { buildPushPayload } from "npm:@block65/webcrypto-web-push@2.0.0";
import type { VapidKeys } from "./push-config.ts";
import { classifyPushEndpoint, type PushService } from "./push-subscription.ts";

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** What the client's service worker receives (JSON). The url is always a path on our own site. */
export interface PushNotificationPayload {
  title: string;
  body: string;
  url: string;
}

export interface PushSendOptions {
  /** Seconds the push service may hold the message for an offline device (1 .. 86400). */
  ttl: number;
  urgency?: "low" | "normal" | "high";
  /** Coalescing key (<= 32 base64url chars). A newer message with the same topic replaces an older one. */
  topic?: string;
}

/** Minimal request handed to a transport. */
export interface PushHttpRequest {
  url: string;
  headers: Record<string, string>;
  body: Uint8Array<ArrayBuffer>;
}

export type PushTransport = (
  request: PushHttpRequest,
  signal: AbortSignal,
) => Promise<{ status: number }>;

/**
 * Outcome of one send:
 *  - delivered: accepted by the push service (2xx).
 *  - gone:      404 / 410. The subscription no longer exists; delete it.
 *  - retryable: 429, 5xx, timeout or network error. Try again later (Phase 2 retries).
 *  - rejected:  any other answer (400, 401, 403 = VAPID problem, 413, 3xx ...). Do not retry as is.
 *  - invalid:   not sent: the stored row or the payload failed validation before any request.
 */
export type PushOutcome = "delivered" | "gone" | "retryable" | "rejected" | "invalid";

export interface PushResult {
  outcome: PushOutcome;
  /** HTTP status from the push service, or null when no answer was received. */
  status: number | null;
  service: PushService | null;
}

export const PUSH_SEND_TIMEOUT_MS = 10_000;
const PATH_RE = /^\/(?!\/)[A-Za-z0-9\-._~/?=&%]*$/;
const TOPIC_RE = /^[A-Za-z0-9_-]{1,32}$/;

export function classifyPushStatus(status: number): PushOutcome {
  if (status >= 200 && status < 300) return "delivered";
  if (status === 404 || status === 410) return "gone";
  if (status === 429 || status >= 500) return "retryable";
  return "rejected";
}

/** fetch with no redirect following. Response bodies are discarded unread. */
export const fetchTransport: PushTransport = async (request, signal) => {
  const response = await fetch(request.url, {
    method: "POST",
    headers: request.headers,
    body: request.body,
    redirect: "manual",
    signal,
  });
  await response.body?.cancel();
  return { status: response.status };
};

/**
 * Transport for OTUGE_PUSH_MODE=mock: checks the request has the shape a push service expects and
 * answers 201 without any network access.
 */
export const mockTransport: PushTransport = (request) => {
  const h = request.headers;
  const ok = h["content-encoding"] === "aes128gcm" &&
    /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/.test(h["authorization"] ?? "") &&
    Number(h["ttl"]) > 0 && request.body.byteLength > 86;
  return Promise.resolve({ status: ok ? 201 : 400 });
};

function validPayload(payload: PushNotificationPayload): boolean {
  return typeof payload.title === "string" && payload.title.length > 0 &&
    payload.title.length <= 100 && typeof payload.body === "string" &&
    payload.body.length > 0 && payload.body.length <= 300 &&
    typeof payload.url === "string" && payload.url.length <= 200 && PATH_RE.test(payload.url);
}

/**
 * Encrypts and sends one notification. Never throws and never logs; the caller logs the result
 * (service, status, outcome only).
 */
export async function sendPushNotification(
  target: PushTarget,
  payload: PushNotificationPayload,
  options: PushSendOptions,
  vapid: VapidKeys,
  transport: PushTransport = fetchTransport,
  timeoutMs: number = PUSH_SEND_TIMEOUT_MS,
): Promise<PushResult> {
  const service = classifyPushEndpoint(target.endpoint);
  if (
    !service || !validPayload(payload) ||
    !Number.isInteger(options.ttl) || options.ttl < 1 || options.ttl > 86_400 ||
    (options.topic !== undefined && !TOPIC_RE.test(options.topic))
  ) {
    return { outcome: "invalid", status: null, service };
  }

  let request: PushHttpRequest;
  try {
    const built = await buildPushPayload(
      {
        data: { title: payload.title, body: payload.body, url: payload.url },
        options: {
          ttl: options.ttl,
          ...(options.urgency ? { urgency: options.urgency } : {}),
          ...(options.topic ? { topic: options.topic } : {}),
        },
      },
      {
        endpoint: target.endpoint,
        expirationTime: null,
        keys: { p256dh: target.p256dh, auth: target.auth },
      },
      vapid,
    );
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(built.headers)) {
      if (typeof value === "string") headers[name.toLowerCase()] = value;
    }
    request = { url: target.endpoint, headers, body: built.body };
  } catch {
    // Library errors may quote the endpoint or key; they are dropped, never logged.
    return { outcome: "invalid", status: null, service };
  }

  try {
    const { status } = await transport(request, AbortSignal.timeout(timeoutMs));
    return { outcome: classifyPushStatus(status), status, service };
  } catch {
    return { outcome: "retryable", status: null, service };
  }
}
