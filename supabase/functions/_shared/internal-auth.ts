import { timingSafeEqual } from "node:crypto";

/**
 * Bearer-token check for internal Edge Functions (otuge-dispatch, otuge-push-test).
 * Extracted from otuge-dispatch without changing its behaviour: the token must be the whole
 * "Bearer <token>" value (case-insensitive scheme, no spaces in the token), and every comparison is a
 * constant-time comparison of SHA-256 digests, so neither the length nor the content of a secret
 * leaks through timing. Tokens are never logged.
 */
export function extractInternalBearer(req: Request): string | null {
  return req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1] ?? null;
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

/** True when the request's bearer token equals one of the accepted secrets. */
export async function bearerMatchesAny(req: Request, accepted: readonly string[]): Promise<boolean> {
  const token = extractInternalBearer(req);
  if (!token || accepted.length === 0) return false;
  const provided = await digest(token);
  const results = await Promise.all(
    accepted.map(async (secret) => timingSafeEqual(provided, await digest(secret))),
  );
  return results.some(Boolean);
}

/** Same comparison for two known values (used to refuse a token reused from another purpose). */
export async function sameSecret(a: string, b: string): Promise<boolean> {
  return timingSafeEqual(await digest(a), await digest(b));
}
