// STORE・DEFLATE 両対応の回帰テスト。ZIPはテスト内で合成する（本人素材は使わない）。
// レイアウトは JSZip 3.10 の generateInternalStream({ streamFiles: true }) に合わせる:
// ローカルヘッダーのCRC・サイズは0、flag 0x0008、署名付きデータディスクリプター（16バイト）。
import {
  crc32Update,
  createStorageStreamFetcher,
  GVRM_LIMITS,
  type GvrmLimits,
  GvrmStorageFetchError,
  type RangeFetcher,
  type StreamFetcher,
  validateGvrmArchive,
} from "./gvrm-validator.ts";
import type { OtugeConfig } from "../_shared/config.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T, message?: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${message ?? "Assertion failed"}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

const MiB = 1024 * 1024;
const enc = new TextEncoder();

function u16(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
}

function u32(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
  buf[offset + 2] = (value >>> 16) & 0xff;
  buf[offset + 3] = (value >>> 24) & 0xff;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(
    new CompressionStream("deflate-raw"),
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function glb(totalLength: number): Uint8Array {
  const out = new Uint8Array(totalLength);
  out.set(enc.encode("glTF"), 0);
  u32(out, 4, 2);
  u32(out, 8, totalLength);
  return out;
}

function ply(bodyBytes = 64): Uint8Array {
  const header = enc.encode("ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nend_header\n");
  const out = new Uint8Array(header.length + bodyBytes);
  out.set(header);
  return out;
}

interface EntrySpec {
  name: string;
  data: Uint8Array;
  method?: number; // 0 STORE, 8 DEFLATE (compressed here), others written as-is
  descriptor?: "signed" | "unsigned" | "none";
  flags?: number; // extra flag bits (e.g. 0x0001 encrypted)
  // Overrides to build broken archives.
  payload?: Uint8Array; // bytes written as the entry data instead of the (compressed) data
  cdCrc?: number;
  cdCompressedSize?: number;
  cdUncompressedSize?: number;
  localMethod?: number;
  descriptorCrc?: number;
}

/** Builds a ZIP like JSZip streamFiles (default) or a plain one (descriptor: "none"). */
async function buildZip(specs: EntrySpec[]): Promise<Uint8Array> {
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const spec of specs) {
    const method = spec.method ?? 8;
    const descriptor = spec.descriptor ?? "signed";
    const name = enc.encode(spec.name);
    const payload = spec.payload ?? (method === 8 ? await deflateRaw(spec.data) : spec.data);
    const crc = crc32Update(0, spec.data);
    const flags = (descriptor === "none" ? 0 : 0x0008) | (spec.flags ?? 0);
    const cdCrc = spec.cdCrc ?? crc;
    const cdComp = spec.cdCompressedSize ?? payload.length;
    const cdUncomp = spec.cdUncompressedSize ?? spec.data.length;

    const lfh = new Uint8Array(30 + name.length);
    u32(lfh, 0, 0x04034b50);
    u16(lfh, 4, 20);
    u16(lfh, 6, flags);
    u16(lfh, 8, spec.localMethod ?? method);
    if (descriptor === "none") {
      u32(lfh, 14, cdCrc);
      u32(lfh, 18, cdComp);
      u32(lfh, 22, cdUncomp);
    }
    u16(lfh, 26, name.length);
    lfh.set(name, 30);

    const parts = [lfh, payload];
    if (descriptor !== "none") {
      const signed = descriptor === "signed";
      const dd = new Uint8Array(signed ? 16 : 12);
      const base = signed ? 4 : 0;
      if (signed) u32(dd, 0, 0x08074b50);
      u32(dd, base, spec.descriptorCrc ?? cdCrc);
      u32(dd, base + 4, cdComp);
      u32(dd, base + 8, cdUncomp);
      parts.push(dd);
    }

    const cd = new Uint8Array(46 + name.length);
    u32(cd, 0, 0x02014b50);
    u16(cd, 4, 0x0014);
    u16(cd, 6, 0x000a);
    u16(cd, 8, flags);
    u16(cd, 10, method);
    u32(cd, 16, cdCrc);
    u32(cd, 20, cdComp);
    u32(cd, 24, cdUncomp);
    u16(cd, 28, name.length);
    u32(cd, 42, offset);
    cd.set(name, 46);

    local.push(...parts);
    central.push(cd);
    offset += parts.reduce((n, p) => n + p.length, 0);
  }
  const cdBytes = concat(central);
  const eocd = new Uint8Array(22);
  u32(eocd, 0, 0x06054b50);
  u16(eocd, 8, specs.length);
  u16(eocd, 10, specs.length);
  u32(eocd, 12, cdBytes.length);
  u32(eocd, 16, offset);
  return concat([...local, cdBytes, eocd]);
}

function gvrmEntries(overrides: Partial<Record<string, Partial<EntrySpec>>> = {}, base: Partial<EntrySpec> = {}) {
  const entries: EntrySpec[] = [
    { name: "model.vrm", data: glb(2048), ...base },
    { name: "model.ply", data: ply(4096), ...base },
    { name: "data.json", data: enc.encode('{"modelScale":1,"splatVertexIndices":[0]}'), ...base },
  ];
  return entries.map((entry) => ({ ...entry, ...(overrides[entry.name] ?? {}) }));
}

interface Stats {
  rangeRequests: number;
  rangeBytes: number;
  maxRangeRead: number;
  streamRequests: number;
  streamBytes: number;
  maxStreamChunk: number;
}

function newStats(): Stats {
  return { rangeRequests: 0, rangeBytes: 0, maxRangeRead: 0, streamRequests: 0, streamBytes: 0, maxStreamChunk: 0 };
}

function memoryRange(bytes: Uint8Array, stats?: Stats): RangeFetcher {
  return (start, end) => {
    if (start < 0 || start >= bytes.length || end < start) {
      return Promise.reject(new GvrmStorageFetchError("range_unsatisfiable", "out_of_range"));
    }
    if (end - start + 1 > 65_557) return Promise.reject(new Error("range window exceeded in test"));
    const slice = bytes.slice(start, Math.min(end, bytes.length - 1) + 1);
    if (stats) {
      stats.rangeRequests++;
      stats.rangeBytes += slice.length;
      stats.maxRangeRead = Math.max(stats.maxRangeRead, slice.length);
    }
    return Promise.resolve({ bytes: slice, start, end: start + slice.length - 1, totalSize: bytes.length });
  };
}

/** Streams [start, end] in 64 KiB chunks, like a network body. */
function memoryStream(bytes: Uint8Array, stats?: Stats, failAfterBytes?: number): StreamFetcher {
  return (start, end) => {
    if (stats) stats.streamRequests++;
    let position = start;
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (failAfterBytes !== undefined && sent >= failAfterBytes) {
          controller.error(new GvrmStorageFetchError("upstream", "storage_stream_failed"));
          return;
        }
        if (position > end) {
          controller.close();
          return;
        }
        const chunk = bytes.slice(position, Math.min(end + 1, position + 64 * 1024));
        position += chunk.length;
        sent += chunk.length;
        if (stats) {
          stats.streamBytes += chunk.length;
          stats.maxStreamChunk = Math.max(stats.maxStreamChunk, chunk.length);
        }
        controller.enqueue(chunk);
      },
    });
    return Promise.resolve({ stream, totalSize: bytes.length });
  };
}

async function validate(zip: Uint8Array, opts: { stats?: Stats; limits?: GvrmLimits; failAfterBytes?: number } = {}) {
  return await validateGvrmArchive(zip.length, memoryRange(zip, opts.stats), {
    fetchStream: memoryStream(zip, opts.stats, opts.failAfterBytes),
    limits: opts.limits,
  });
}

function expectRejected(result: Awaited<ReturnType<typeof validate>>, reason: string): void {
  assert(!result.ok, `expected rejection ${reason}, got ok`);
  assertEquals(result.kind, "invalid_gvrm");
  assertEquals(result.reason, reason);
}

// ---- Normal cases -------------------------------------------------------------------------------------------------

Deno.test("crc32Update matches the ZIP CRC-32 check value and is incremental", () => {
  assertEquals(crc32Update(0, enc.encode("123456789")), 0xcbf43926);
  const whole = crc32Update(0, enc.encode("hello, gvrm world"));
  const split = crc32Update(crc32Update(0, enc.encode("hello, ")), enc.encode("gvrm world"));
  assertEquals(split, whole);
});

Deno.test("accepts DEFLATE GVRM in the JSZip streamFiles layout (PR #58)", async () => {
  const zip = await buildZip(gvrmEntries());
  const result = await validate(zip);
  assert(result.ok, JSON.stringify(result));
  assertEquals(result.summary.methods, ["deflate"]);
  assertEquals(result.summary.entryCount, 3);
});

Deno.test("accepts STORE GVRM with data descriptors (pre-PR #58 registration output)", async () => {
  const zip = await buildZip(gvrmEntries({}, { method: 0 }));
  const result = await validate(zip);
  assert(result.ok, JSON.stringify(result));
  assertEquals(result.summary.methods, ["store"]);
});

Deno.test("accepts STORE GVRM without data descriptors and never streams it", async () => {
  const stats = newStats();
  const zip = await buildZip(gvrmEntries({}, { method: 0, descriptor: "none" }));
  const result = await validate(zip, { stats });
  assert(result.ok, JSON.stringify(result));
  assertEquals(stats.streamRequests, 0);
  assertEquals(stats.rangeRequests, 4, "1 tail read + 3 local header reads");
});

Deno.test("accepts mixed STORE and DEFLATE entries, unsigned descriptors and plain DEFLATE headers", async () => {
  const zip = await buildZip(gvrmEntries({
    "model.vrm": { method: 0 },
    "model.ply": { descriptor: "unsigned" },
    "data.json": { descriptor: "none" },
  }));
  const result = await validate(zip);
  assert(result.ok, JSON.stringify(result));
  assertEquals(result.summary.methods, ["deflate", "store"]);
});

Deno.test("accepts an extra small DEFLATE entry next to the required three", async () => {
  const zip = await buildZip([...gvrmEntries(), { name: "notes.txt", data: enc.encode("synthetic") }]);
  const result = await validate(zip);
  assert(result.ok, JSON.stringify(result));
  assertEquals(result.summary.entryCount, 4);
});

Deno.test("accepts DEFLATE GVRM under 50 MiB compressed but over 50 MiB uncompressed, streaming without buffering", async () => {
  const stats = newStats();
  const bigPly = ply(72 * MiB); // header + zeros: compresses to well under 1 MiB
  const zip = await buildZip(gvrmEntries({ "model.ply": { data: bigPly } }));
  assert(zip.length < 1 * MiB, `fixture should be small, got ${zip.length}`);
  const result = await validate(zip, { stats });
  assert(result.ok, JSON.stringify(result));
  assert(result.summary.uncompressedBytes > 72 * MiB, "inflated total");
  assertEquals(stats.streamRequests, 3, "one stream per DEFLATE entry");
  assert(stats.streamBytes < zip.length, "streams only compressed payloads");
  assert(stats.maxRangeRead <= 65_557, `range read too large: ${stats.maxRangeRead}`);
  assert(stats.maxStreamChunk <= 64 * 1024, "chunked stream");
});

Deno.test("falls back to Range-window reads when no stream fetcher is given", async () => {
  const zip = await buildZip(gvrmEntries({ "model.ply": { data: ply(256 * 1024) } }));
  const stats = newStats();
  const result = await validateGvrmArchive(zip.length, memoryRange(zip, stats));
  assert(result.ok, JSON.stringify(result));
  assert(stats.maxRangeRead <= 65_557, "range window respected");
});

// ---- Size limits ---------------------------------------------------------------------------------------------------

Deno.test("default limits keep uncompressed caps separate from (and larger than) the 50 MiB upload cap", () => {
  assertEquals(GVRM_LIMITS.maxTotalUncompressedBytes, 200 * MiB);
  assertEquals(GVRM_LIMITS.maxEntryUncompressedBytes["model.vrm"], 32 * MiB);
  assertEquals(GVRM_LIMITS.maxEntryUncompressedBytes["model.ply"], 160 * MiB);
  assertEquals(GVRM_LIMITS.maxEntryUncompressedBytes["data.json"], 64 * MiB);
  assertEquals(GVRM_LIMITS.maxOtherEntryUncompressedBytes, 1 * MiB);
});

Deno.test("rejects a declared uncompressed size over the per-entry cap before reading any payload", async () => {
  const stats = newStats();
  const zip = await buildZip(gvrmEntries({ "model.ply": { cdUncompressedSize: 160 * MiB + 1 } }));
  expectRejected(await validate(zip, { stats }), "uncompressed_entry_too_large:model.ply");
  assertEquals(stats.streamRequests, 0);
  assertEquals(stats.rangeRequests, 1, "only the tail read");
});

Deno.test("rejects an extra entry over its own cap", async () => {
  const zip = await buildZip([...gvrmEntries(), { name: "extra.bin", data: new Uint8Array(1 * MiB + 1) }]);
  expectRejected(await validate(zip), "uncompressed_entry_too_large:extra.bin");
});

Deno.test("rejects when the declared uncompressed total exceeds the archive cap", async () => {
  const limits: GvrmLimits = { ...GVRM_LIMITS, maxTotalUncompressedBytes: 4096 };
  const zip = await buildZip(gvrmEntries());
  expectRejected(await validate(zip, { limits }), "uncompressed_total_too_large");
});

Deno.test("zip bomb: output beyond the declared size stops inflation early", async () => {
  const stats = newStats();
  const bomb = ply(64 * MiB);
  // CD claims 4 KiB; the stream really inflates to 64 MiB.
  const zip = await buildZip(gvrmEntries({ "model.ply": { data: bomb, cdUncompressedSize: 4096 } }));
  const started = performance.now();
  expectRejected(await validate(zip, { stats }), "inflated_size_exceeded:model.ply");
  assert(performance.now() - started < 2000, "stopped early");
});

// ---- Corruption and unsupported formats ----------------------------------------------------------------------------

Deno.test("rejects DEFLATE entry whose CRC-32 does not match", async () => {
  const zip = await buildZip(gvrmEntries({ "model.ply": { cdCrc: 0x12345678 } }));
  expectRejected(await validate(zip), "crc_mismatch:model.ply");
});

Deno.test("rejects corrupted DEFLATE data", async () => {
  const data = ply(4096);
  const payload = await deflateRaw(data);
  const corrupt = payload.slice();
  corrupt.fill(0xff, 0, Math.min(8, corrupt.length));
  const zip = await buildZip(gvrmEntries({ "model.ply": { data, payload: corrupt } }));
  expectRejected(await validate(zip), "inflate_failed:model.ply");
});

Deno.test("rejects truncated DEFLATE data", async () => {
  const data = ply(32 * 1024);
  const payload = (await deflateRaw(data)).slice(0, -4);
  const zip = await buildZip(gvrmEntries({ "model.ply": { data, payload } }));
  expectRejected(await validate(zip), "inflate_failed:model.ply");
});

Deno.test("rejects DEFLATE entry that inflates to less than declared", async () => {
  const data = ply(4096);
  const zip = await buildZip(gvrmEntries({ "model.ply": { data, cdUncompressedSize: data.length + 10 } }));
  expectRejected(await validate(zip), "inflated_size_mismatch:model.ply");
});

Deno.test("rejects DEFLATE-labelled entry whose bytes are not DEFLATE (raw bytes, method 8)", async () => {
  const data = glb(2048);
  const zip = await buildZip(gvrmEntries({ "model.vrm": { data, payload: data, descriptor: "none" } }));
  expectRejected(await validate(zip), "inflate_failed:model.vrm");
});

for (const method of [1, 9, 12, 14, 93, 99]) {
  Deno.test(`rejects unsupported compression method ${method}`, async () => {
    const zip = await buildZip(gvrmEntries({ "model.ply": { method, payload: ply(64) } }));
    expectRejected(await validate(zip), "unsupported_entry_mode:model.ply");
  });
}

Deno.test("rejects unsupported method on an extra entry too", async () => {
  const zip = await buildZip([...gvrmEntries(), { name: "x.bin", data: new Uint8Array(4), method: 14, payload: new Uint8Array(4) }]);
  expectRejected(await validate(zip), "unsupported_entry_mode:x.bin");
});

for (const [label, method] of [["STORE", 0], ["DEFLATE", 8]] as const) {
  for (const flag of [0x0001, 0x0040]) {
    Deno.test(`rejects encrypted ${label} entry (flag 0x${flag.toString(16)})`, async () => {
      const zip = await buildZip(gvrmEntries({ "data.json": { method, flags: flag } }));
      expectRejected(await validate(zip), "encrypted_entry:data.json");
    });
  }
}

Deno.test("rejects a local header whose method differs from the central directory", async () => {
  const zip = await buildZip(gvrmEntries({ "model.vrm": { localMethod: 0 } }));
  expectRejected(await validate(zip), "local_header_mismatch:model.vrm");
});

Deno.test("rejects a data descriptor that disagrees with the central directory", async () => {
  for (const method of [0, 8]) {
    const zip = await buildZip(gvrmEntries({ "model.ply": { method, descriptorCrc: 1 } }));
    expectRejected(await validate(zip), "data_descriptor_mismatch:model.ply");
  }
});

Deno.test("rejects overlapping entries (payload running into the next local header)", async () => {
  const vrm = glb(2048);
  const payload = await deflateRaw(vrm);
  const zip = await buildZip(gvrmEntries({
    "model.vrm": { data: vrm, payload, cdCompressedSize: payload.length + 40, descriptor: "none" },
  }));
  expectRejected(await validate(zip), "entry_overlap:model.vrm");
});

Deno.test("STORE entries must still declare equal compressed and uncompressed sizes", async () => {
  const zip = await buildZip(gvrmEntries({ "data.json": { method: 0, cdUncompressedSize: 9999 } }));
  expectRejected(await validate(zip), "invalid_entry_size:data.json");
});

// ---- Content checks are not skipped for compressed entries --------------------------------------------------------

Deno.test("checks the inflated model.vrm GLB header and declared length", async () => {
  const badVrm = glb(2048);
  u32(badVrm, 8, 9999);
  expectRejected(await validate(await buildZip(gvrmEntries({ "model.vrm": { data: badVrm } }))), "invalid_payload_header:model.vrm");
});

Deno.test("checks the inflated model.ply magic", async () => {
  const zip = await buildZip(gvrmEntries({ "model.ply": { data: enc.encode("PLY\nend_header\n") } }));
  expectRejected(await validate(zip), "invalid_payload_header:model.ply");
});

Deno.test("checks the inflated data.json is an object", async () => {
  const zip = await buildZip(gvrmEntries({ "data.json": { data: enc.encode("[1,2,3]") } }));
  expectRejected(await validate(zip), "invalid_payload_header:data.json");
});

Deno.test("rejects empty required entries even when DEFLATE-compressed", async () => {
  const zip = await buildZip(gvrmEntries({ "data.json": { data: new Uint8Array(0) } }));
  expectRejected(await validate(zip), "invalid_entry_size:data.json");
});

Deno.test("still requires all three entries for DEFLATE archives", async () => {
  const zip = await buildZip(gvrmEntries().filter((entry) => entry.name !== "model.vrm").concat([
    { name: "readme.txt", data: enc.encode("x") },
  ]));
  expectRejected(await validate(zip), "missing_entry:model.vrm");
});

// ---- Storage errors are not reported as invalid files ---------------------------------------------------------------

Deno.test("a storage stream failure during inflation surfaces as a fetch error, not invalid_gvrm", async () => {
  const zip = await buildZip(gvrmEntries({ "model.ply": { data: ply(2 * MiB) } }));
  let caught: unknown = null;
  try {
    await validate(zip, { failAfterBytes: 0 });
  } catch (err) {
    caught = err;
  }
  assert(caught instanceof GvrmStorageFetchError, `expected GvrmStorageFetchError, got ${caught}`);
  assertEquals(caught.kind, "upstream");
});

Deno.test("reports size_mismatch when the object grows before the stream is opened", async () => {
  const zip = await buildZip(gvrmEntries());
  const fetchStream: StreamFetcher = async (start, end) => {
    const inner = await memoryStream(zip)(start, end);
    return { stream: inner.stream, totalSize: zip.length + 1 };
  };
  const result = await validateGvrmArchive(zip.length, memoryRange(zip), { fetchStream });
  assert(!result.ok && result.kind === "size_mismatch", JSON.stringify(result));
});

// ---- createStorageStreamFetcher against a stubbed Storage ------------------------------------------------------------

const testConfig = {
  supabaseUrl: "http://127.0.0.1:1",
  supabaseServiceRoleKey: "service-role-test",
} as unknown as OtugeConfig;

async function withFetch(handler: (req: Request) => Response, body: () => Promise<void>): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: Request | URL | string, init?: RequestInit) =>
    Promise.resolve(handler(new Request(input, init)))) as typeof fetch;
  try {
    await body();
  } finally {
    globalThis.fetch = original;
  }
}

Deno.test("storage stream fetcher sends one Range request and checks Content-Range and length", async () => {
  const object = new Uint8Array(1000).map((_, i) => i & 0xff);
  let seenRange = "";
  await withFetch((req) => {
    seenRange = req.headers.get("range") ?? "";
    return new Response(object.slice(100, 300), {
      status: 206,
      headers: { "content-range": "bytes 100-299/1000" },
    });
  }, async () => {
    const fetcher = createStorageStreamFetcher(testConfig, "avatars", "u/x.gvrm");
    const { stream, totalSize } = await fetcher(100, 299);
    const got = new Uint8Array(await new Response(stream).arrayBuffer());
    assertEquals(seenRange, "bytes=100-299");
    assertEquals(totalSize, 1000);
    assertEquals(got.length, 200);
    assertEquals(got[0], 100);
  });
});

Deno.test("storage stream fetcher rejects 200 responses, wrong ranges and short bodies", async () => {
  const fetcher = createStorageStreamFetcher(testConfig, "avatars", "u/x.gvrm");
  await withFetch(() => new Response(new Uint8Array(10), { status: 200 }), async () => {
    const err = await fetcher(0, 9).catch((e) => e);
    assert(err instanceof GvrmStorageFetchError && err.kind === "upstream", "200 rejected");
  });
  await withFetch(
    () => new Response(new Uint8Array(10), { status: 206, headers: { "content-range": "bytes 0-9/100" } }),
    async () => {
      const err = await fetcher(0, 19).catch((e) => e);
      assert(err instanceof GvrmStorageFetchError && err.message === "invalid_content_range", "range mismatch");
    },
  );
  await withFetch(
    () => new Response(new Uint8Array(5), { status: 206, headers: { "content-range": "bytes 0-9/100" } }),
    async () => {
      const { stream } = await fetcher(0, 9);
      const err = await new Response(stream).arrayBuffer().catch((e) => e);
      assert(err instanceof GvrmStorageFetchError && err.message === "truncated_stream_body", `short body: ${err}`);
    },
  );
  await withFetch(() => new Response("{\"error\":\"not_found\"}", { status: 400 }), async () => {
    const err = await fetcher(0, 9).catch((e) => e);
    assert(err instanceof GvrmStorageFetchError && err.kind === "missing", "missing object");
  });
});
