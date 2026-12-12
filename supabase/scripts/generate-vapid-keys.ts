/**
 * Generates a VAPID key pair (P-256) for OTUGE Web Push with the Web Crypto API.
 *
 *   deno run --allow-write=<file> supabase/scripts/generate-vapid-keys.ts --out <file>
 *
 * Writes OTUGE_VAPID_PUBLIC_KEY and OTUGE_VAPID_PRIVATE_KEY (base64url, the format browsers and the
 * sender use) to <file> with permission 600, refusing to overwrite an existing file. Only the public
 * key is printed. Keep <file> outside the repository and delete it after registering the Secrets.
 * See docs/web-push.md.
 */
function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const outIndex = Deno.args.indexOf("--out");
const out = outIndex >= 0 ? Deno.args[outIndex + 1] : undefined;
if (!out) {
  console.error("usage: deno run --allow-write=<file> generate-vapid-keys.ts --out <file>");
  Deno.exit(2);
}

const keyPair = await crypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  true,
  ["sign", "verify"],
);
const publicKey = base64Url(
  new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey)),
);
const jwk = await crypto.subtle.exportKey("jwk", keyPair.privateKey);
if (!jwk.d) throw new Error("private key export failed");

const file = await Deno.open(out, { write: true, createNew: true, mode: 0o600 });
try {
  await file.write(new TextEncoder().encode(
    `OTUGE_VAPID_PUBLIC_KEY=${publicKey}\nOTUGE_VAPID_PRIVATE_KEY=${jwk.d}\n`,
  ));
} finally {
  file.close();
}
console.log(`OTUGE_VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`private key written to ${out} (mode 600). Do not commit or paste it.`);
