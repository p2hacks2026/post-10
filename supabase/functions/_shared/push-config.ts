import { type LiveUsers, parseLiveUsers } from "./config.ts";
import { base64UrlToBytes } from "./push-subscription.ts";

/**
 * Web Push feature switch (OTUGE_PUSH_MODE).
 *  - off:  default. Unset, empty or any unknown value. No subscription registration, no sending.
 *  - mock: local tests only. Everything works, but the transport never opens a connection.
 *  - live: real Web Push requests to the allow-listed push services.
 * Reading the push settings never throws, and it is separate from loadConfig(): a mistake in the
 * push settings can only turn notifications off, never take the rest of otuge-api down.
 */
export type PushMode = "off" | "mock" | "live";

export interface VapidKeys {
  /** base64url, 65-byte uncompressed P-256 point. Safe to give to browsers. */
  publicKey: string;
  /** base64url, 32-byte P-256 private scalar ("d"). Never leaves the server. */
  privateKey: string;
  /** mailto: or https: contact URL put in the VAPID JWT "sub" claim. */
  subject: string;
}

export interface PushSettings {
  mode: PushMode;
  /** OTUGE_PUSH_LIVE_USER_IDS, same grammar as OTUGE_LLM_LIVE_USER_IDS ("ALL" or UUID list). */
  users: LiveUsers;
  /**
   * OTUGE_PUSH_TEST_USER_IDS: who may receive developer test sends. UUID list only; "ALL" is invalid.
   * Separate from `users`, so opening notifications to ALL never adds test targets.
   */
  testUsers: TestUsers;
  /** null when any of the three VAPID values is missing or malformed. */
  vapid: VapidKeys | null;
  /** Non-secret reasons the settings are unusable, for one log line. Empty when usable. */
  problems: string[];
}

export function parsePushMode(raw: string | undefined): PushMode {
  const value = raw?.trim();
  return value === "live" || value === "mock" ? value : "off";
}

const MAX_SUBJECT_LENGTH = 256;

function validSubject(subject: string): boolean {
  if (subject.length === 0 || subject.length > MAX_SUBJECT_LENGTH) return false;
  if (/^mailto:[^\s@]+@[^\s@]+$/.test(subject)) return true;
  try {
    const url = new URL(subject);
    return url.protocol === "https:" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

/** Shape check only (synchronous). verifyVapidKeyPair confirms the two keys belong together. */
export function parseVapidKeys(
  publicKey: string | undefined,
  privateKey: string | undefined,
  subject: string | undefined,
): { vapid: VapidKeys | null; problems: string[] } {
  const pub = publicKey?.trim() ?? "";
  const priv = privateKey?.trim() ?? "";
  const sub = subject?.trim() ?? "";
  const problems: string[] = [];
  if (!pub) problems.push("vapid_public_key_missing");
  else {
    const bytes = base64UrlToBytes(pub);
    if (!bytes || bytes.length !== 65 || bytes[0] !== 0x04) {
      problems.push("vapid_public_key_invalid");
    }
  }
  if (!priv) problems.push("vapid_private_key_missing");
  else {
    const bytes = base64UrlToBytes(priv);
    if (!bytes || bytes.length !== 32) problems.push("vapid_private_key_invalid");
  }
  if (!sub) problems.push("vapid_subject_missing");
  else if (!validSubject(sub)) problems.push("vapid_subject_invalid");
  if (problems.length) return { vapid: null, problems };
  return { vapid: { publicKey: pub, privateKey: priv, subject: sub }, problems };
}

/** Reads the push settings from the environment. Never throws. */
export function loadPushSettings(
  env: (name: string) => string | undefined = (name) => Deno.env.get(name),
): PushSettings {
  const mode = parsePushMode(env("OTUGE_PUSH_MODE"));
  const users = parseLiveUsers(env("OTUGE_PUSH_LIVE_USER_IDS"));
  const { vapid, problems } = parseVapidKeys(
    env("OTUGE_VAPID_PUBLIC_KEY"),
    env("OTUGE_VAPID_PRIVATE_KEY"),
    env("OTUGE_VAPID_SUBJECT"),
  );
  if (users.kind === "invalid") problems.push("push_live_user_ids_invalid");
  // An invalid test list only disables test sends; it is not a problem for normal notifications.
  const testUsers = parseTestUsers(env("OTUGE_PUSH_TEST_USER_IDS"));
  return { mode, users, testUsers, vapid, problems };
}

/**
 * Whether a user may register and receive notifications.
 *  - "off":           OTUGE_PUSH_MODE is off (default).
 *  - "misconfigured": on, but the VAPID keys or the user list are unusable. Nothing is sent.
 *  - "not_allowed":   on and configured, but the user is not in OTUGE_PUSH_LIVE_USER_IDS.
 *  - "allowed":       the user may register and receive.
 * An empty list allows nobody; "ALL" (alone) allows everyone.
 */
export type PushAccess = "off" | "misconfigured" | "not_allowed" | "allowed";

export function resolvePushAccess(
  settings: Pick<PushSettings, "mode" | "users" | "vapid">,
  userId: string,
): PushAccess {
  if (settings.mode === "off") return "off";
  if (!settings.vapid || settings.users.kind === "invalid") return "misconfigured";
  switch (settings.users.kind) {
    case "all":
      return "allowed";
    case "list":
      return settings.users.ids.includes(userId.toLowerCase()) ? "allowed" : "not_allowed";
    default:
      return "not_allowed";
  }
}

/**
 * OTUGE_PUSH_TEST_USER_IDS, parsed:
 *  - none:    unset, empty or blank. Nobody can receive test sends.
 *  - list:    comma-separated UUIDs.
 *  - invalid: anything else, including "ALL" / "all" and empty entries. Nobody receives test sends.
 */
export type TestUsers =
  | { kind: "none" }
  | { kind: "list"; ids: readonly string[] }
  | { kind: "invalid" };

export function parseTestUsers(raw: string | undefined): TestUsers {
  const parsed = parseLiveUsers(raw);
  if (parsed.kind === "list" || parsed.kind === "none") return parsed;
  return { kind: "invalid" };
}

/**
 * A developer test send may target a user only when the user is in OTUGE_PUSH_TEST_USER_IDS and is
 * also allowed normal notifications (resolvePushAccess === "allowed"). OTUGE_PUSH_LIVE_USER_IDS=ALL
 * therefore never widens the test targets, and turning notifications off stops test sends too.
 */
export function isTestTarget(
  settings: Pick<PushSettings, "mode" | "users" | "testUsers" | "vapid">,
  userId: string,
): boolean {
  return settings.testUsers.kind === "list" &&
    settings.testUsers.ids.includes(userId.toLowerCase()) &&
    resolvePushAccess(settings, userId) === "allowed";
}

const keyPairChecks = new Map<string, Promise<boolean>>();
const loggedProblems = new Set<string>();

/**
 * Confirms the private key matches the public key by signing and verifying a fixed message.
 * Cached per key pair for the life of the isolate. Never throws.
 */
export function verifyVapidKeyPair(vapid: VapidKeys): Promise<boolean> {
  const cacheKey = `${vapid.publicKey}.${vapid.privateKey}`;
  let check = keyPairChecks.get(cacheKey);
  if (!check) {
    check = checkKeyPair(vapid);
    keyPairChecks.set(cacheKey, check);
  }
  return check;
}

async function checkKeyPair(vapid: VapidKeys): Promise<boolean> {
  try {
    const pub = base64UrlToBytes(vapid.publicKey)!;
    const x = bytesToBase64Url(pub.slice(1, 33));
    const y = bytesToBase64Url(pub.slice(33, 65));
    const privateKey = await crypto.subtle.importKey(
      "jwk",
      { kty: "EC", crv: "P-256", x, y, d: vapid.privateKey, ext: false },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
    const publicKey = await crypto.subtle.importKey(
      "raw",
      pub,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const message = new TextEncoder().encode("otuge-vapid-key-pair-check");
    const algorithm = { name: "ECDSA", hash: "SHA-256" };
    const signature = await crypto.subtle.sign(algorithm, privateKey, message);
    return await crypto.subtle.verify(algorithm, publicKey, signature, message);
  } catch {
    return false;
  }
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Settings that are safe to use for sending: on, shape-valid and a matching key pair.
 * Logs one non-secret line when the settings are on but unusable.
 */
export async function usablePushSettings(
  settings: PushSettings,
  log: (line: string) => void = console.error,
): Promise<PushSettings & { usable: boolean }> {
  if (settings.mode === "off") return { ...settings, usable: false };
  const problems = [...settings.problems];
  if (settings.vapid && !(await verifyVapidKeyPair(settings.vapid))) {
    problems.push("vapid_key_pair_mismatch");
  }
  if (problems.length) {
    const line = `[OTUGE_PUSH] config_invalid:${problems.join(",")}`;
    // One line per isolate and problem set, not one per request.
    if (!loggedProblems.has(line)) {
      loggedProblems.add(line);
      log(line);
    }
    return { ...settings, vapid: null, problems, usable: false };
  }
  return { ...settings, usable: true };
}
