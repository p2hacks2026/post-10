/**
 * Test-only helpers for the Web Push unit tests: a browser-side key pair and an independent RFC 8291
 * decryption, so the tests check the library's output against the standard instead of trusting it.
 * Not imported by any function.
 */
import { bytesToBase64Url } from "./push-config.ts";
import { base64UrlToBytes } from "./push-subscription.ts";

export async function generateVapidKeys(subject = "mailto:push-test@example.test") {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const publicKey = bytesToBase64Url(
    new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { publicKey, privateKey: jwk.d!, subject };
}

/** What a browser holds after PushManager.subscribe(): the ECDH key pair and the auth secret. */
export async function generateBrowserSubscription(
  endpoint = "https://fcm.googleapis.com/fcm/send/test-endpoint-0001",
) {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    privateKey: pair.privateKey,
    publicRaw,
    authBytes: auth,
    json: {
      endpoint,
      expirationTime: null,
      keys: { p256dh: bytesToBase64Url(publicRaw), auth: bytesToBase64Url(auth) },
    },
  };
}

async function hkdf(
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  bytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8),
  );
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** RFC 8291 / RFC 8188 (aes128gcm, single record) decryption as a user agent does it. */
export async function decryptAes128gcm(
  body: Uint8Array,
  browser: { privateKey: CryptoKey; publicRaw: Uint8Array; authBytes: Uint8Array },
): Promise<string> {
  const salt = body.slice(0, 16);
  const idLength = body[20];
  const serverPublicRaw = body.slice(21, 21 + idLength);
  const ciphertext = body.slice(21 + idLength);
  const serverPublic = await crypto.subtle.importKey(
    "raw",
    serverPublicRaw,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: serverPublic }, browser.privateKey, 256),
  );
  const enc = new TextEncoder();
  const keyInfo = concat(enc.encode("WebPush: info\0"), browser.publicRaw, serverPublicRaw);
  const ikm = await hkdf(concat(browser.authBytes), ecdhSecret, keyInfo, 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const padded = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, ciphertext),
  );
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end--;
  if (padded[end] !== 0x02) throw new Error("bad padding delimiter");
  return new TextDecoder().decode(padded.slice(0, end));
}

/** Verifies the VAPID JWT in "vapid t=<jwt>, k=<key>" and returns its claims. */
export async function verifyVapidAuthorization(header: string, expectedPublicKey: string) {
  const match = header.match(/^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/);
  if (!match) throw new Error("malformed vapid header");
  const [, h, p, s, k] = match;
  if (k !== expectedPublicKey) throw new Error("public key mismatch");
  const key = await crypto.subtle.importKey(
    "raw",
    base64UrlToBytes(k)!,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const ok = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    base64UrlToBytes(s)!,
    new TextEncoder().encode(`${h}.${p}`),
  );
  if (!ok) throw new Error("bad signature");
  return {
    header: JSON.parse(new TextDecoder().decode(base64UrlToBytes(h)!)),
    claims: JSON.parse(new TextDecoder().decode(base64UrlToBytes(p)!)),
  };
}
