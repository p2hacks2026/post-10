/**
 * Validation of browser push subscriptions (PushSubscription.toJSON()).
 *
 * The endpoint is a URL chosen by the browser, so the server only ever sends to it when it is an
 * HTTPS URL on a known push service (allow-list below), with no credentials, no custom port and no
 * IP literal. The same check runs again just before each send, and the sender never follows
 * redirects, so a stored row cannot point a request anywhere else (internal network included).
 * Error values name the field and the reason only; the submitted values are never echoed or logged.
 */

/**
 * Push services allowed as endpoints, by exact host or by host suffix ("." boundary).
 *  - fcm.googleapis.com:               Chrome / Android (Firebase Cloud Messaging)
 *  - *.push.apple.com:                 Safari, iPhone/iPad home-screen web apps (Apple documents
 *                                      "https://*.push.apple.com"; endpoints use web.push.apple.com)
 *  - updates.push.services.mozilla.com Firefox, including Firefox for Android
 *  - *.notify.windows.com              Microsoft Edge on Windows (WNS)
 */
const EXACT_HOSTS = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
]);
const HOST_SUFFIXES = [".push.apple.com", ".notify.windows.com"];

export type PushService = "fcm" | "apple" | "mozilla" | "wns";

export const MAX_ENDPOINT_LENGTH = 2048;
/** Large enough for PushSubscription.toJSON() (endpoints are ~150-500 chars), small enough to refuse junk. */
export const MAX_SUBSCRIPTION_BODY_BYTES = 4096;

export interface PushSubscriptionInput {
  endpoint: string;
  /** base64url without padding */
  p256dh: string;
  /** base64url without padding */
  auth: string;
  expirationTime: Date | null;
}

export class PushInputError extends Error {
  readonly fieldErrors: Record<string, string>;
  constructor(fieldErrors: Record<string, string>) {
    super("invalid_push_subscription");
    this.name = "PushInputError";
    this.fieldErrors = fieldErrors;
  }
}

/** Strict base64url (optional "=" padding) to bytes. null when malformed or non-canonical. */
export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> | null {
  const trimmed = value.replace(/=+$/, "");
  if (!/^[A-Za-z0-9_-]*$/.test(trimmed) || trimmed.length % 4 === 1) return null;
  const b64 = trimmed.replace(/-/g, "+").replace(/_/g, "/");
  let binary: string;
  try {
    binary = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  // Reject non-canonical encodings (unused low bits set) so one key has exactly one stored form.
  const canonical = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return canonical === trimmed ? bytes : null;
}

/** The push service of an endpoint, or null when the endpoint must not be contacted. */
export function classifyPushEndpoint(endpoint: unknown): PushService | null {
  if (typeof endpoint !== "string") return null;
  if (endpoint.length === 0 || endpoint.length > MAX_ENDPOINT_LENGTH) return null;
  // No whitespace or control characters anywhere (the URL parser would silently strip some).
  if (/[\s\x00-\x1f\x7f]/.test(endpoint)) return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  if (url.port !== "") return null;
  if (url.hash !== "") return null;
  // Endpoints are given back exactly as stored, so require the browser's text to already be canonical.
  if (url.href !== endpoint) return null;
  const host = url.hostname.toLowerCase();
  if (host.endsWith(".")) return null;
  if (url.pathname === "/" || url.pathname === "") return null;
  if (EXACT_HOSTS.has(host)) {
    return host === "fcm.googleapis.com" ? "fcm" : "mozilla";
  }
  for (const suffix of HOST_SUFFIXES) {
    if (host.endsWith(suffix) && host.length > suffix.length) {
      return suffix === ".push.apple.com" ? "apple" : "wns";
    }
  }
  return null;
}

const P256 = { name: "ECDH", namedCurve: "P-256" } as const;

let probeKey: Promise<CryptoKeyPair> | null = null;

/**
 * p256dh must be a 65-byte uncompressed point that is actually on the P-256 curve.
 * importKey alone does not check that in Deno 2.9 (an off-curve point is accepted), so a key
 * agreement with a throwaway key is run: it fails for any point a real browser could not produce.
 */
export async function isValidP256dh(value: string): Promise<boolean> {
  const bytes = base64UrlToBytes(value);
  if (!bytes || bytes.length !== 65 || bytes[0] !== 0x04) return false;
  try {
    const publicKey = await crypto.subtle.importKey("raw", bytes, P256, false, []);
    probeKey ??= crypto.subtle.generateKey(P256, false, ["deriveBits"]) as Promise<CryptoKeyPair>;
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: publicKey },
      (await probeKey).privateKey,
      256,
    );
    return true;
  } catch {
    return false;
  }
}

export function isValidAuthSecret(value: string): boolean {
  const bytes = base64UrlToBytes(value);
  return bytes !== null && bytes.length === 16;
}

// DOMHighResTimeStamp in ms since the epoch. Anything outside 2020-2100 is not a real expiration.
const MIN_EXPIRATION_MS = Date.UTC(2020, 0, 1);
const MAX_EXPIRATION_MS = Date.UTC(2100, 0, 1);

/**
 * Parses a PushSubscription.toJSON() object: { endpoint, expirationTime, keys: { p256dh, auth } }.
 * Unknown properties are ignored. Throws PushInputError with per-field reasons.
 */
export async function parsePushSubscription(
  body: Record<string, unknown>,
): Promise<PushSubscriptionInput> {
  const errors: Record<string, string> = {};
  const { endpoint, expirationTime, keys } = body;

  if (typeof endpoint !== "string" || endpoint.length === 0) {
    errors.endpoint = "required";
  } else if (classifyPushEndpoint(endpoint) === null) {
    errors.endpoint = "unsupported_push_service";
  }

  let expiration: Date | null = null;
  if (expirationTime !== undefined && expirationTime !== null) {
    if (
      typeof expirationTime !== "number" || !Number.isFinite(expirationTime) ||
      expirationTime < MIN_EXPIRATION_MS || expirationTime > MAX_EXPIRATION_MS
    ) {
      errors.expirationTime = "invalid";
    } else {
      expiration = new Date(Math.floor(expirationTime));
      if (expiration.getTime() <= Date.now()) errors.expirationTime = "expired";
    }
  }

  let p256dh = "";
  let auth = "";
  if (typeof keys !== "object" || keys === null || Array.isArray(keys)) {
    errors.keys = "required";
  } else {
    const k = keys as Record<string, unknown>;
    if (typeof k.p256dh !== "string" || k.p256dh.length === 0) {
      errors["keys.p256dh"] = "required";
    } else if (k.p256dh.length > 128 || !(await isValidP256dh(k.p256dh))) {
      errors["keys.p256dh"] = "invalid";
    } else {
      p256dh = k.p256dh.replace(/=+$/, "");
    }
    if (typeof k.auth !== "string" || k.auth.length === 0) {
      errors["keys.auth"] = "required";
    } else if (k.auth.length > 64 || !isValidAuthSecret(k.auth)) {
      errors["keys.auth"] = "invalid";
    } else {
      auth = k.auth.replace(/=+$/, "");
    }
  }

  if (Object.keys(errors).length) throw new PushInputError(errors);
  return { endpoint: endpoint as string, p256dh, auth, expirationTime: expiration };
}

/**
 * Reads a JSON object body of at most maxBytes without buffering more than that.
 * Throws "too_large" or "invalid_json" (as PushInputError on field "body").
 */
export async function readJsonObjectLimited(
  req: Request,
  maxBytes: number,
): Promise<Record<string, unknown>> {
  const declared = req.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    await req.body?.cancel();
    throw new PushInputError({ body: "too_large" });
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (req.body) {
    const reader = req.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new PushInputError({ body: "too_large" });
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new PushInputError({ body: "invalid_json" });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new PushInputError({ body: "invalid_json" });
  }
  return parsed as Record<string, unknown>;
}
