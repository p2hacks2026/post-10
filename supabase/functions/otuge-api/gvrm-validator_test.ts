import {
  GvrmStorageFetchError,
  type RangeFetcher,
  validateGvrmArchive,
} from "./gvrm-validator.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) {
    throw new Error(
      `${message ?? "Assertion failed"}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

function writeUint16LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
}

function writeUint32LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
  buf[offset + 2] = (value >>> 16) & 0xff;
  buf[offset + 3] = (value >>> 24) & 0xff;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function buildMinimalGlb(extraBodyBytes = 0): Uint8Array {
  const totalLength = 12 + extraBodyBytes;
  const glb = new Uint8Array(totalLength);
  glb.set(new TextEncoder().encode("glTF"), 0);
  writeUint32LE(glb, 4, 2); // glTF v2
  writeUint32LE(glb, 8, totalLength);
  return glb;
}

interface SyntheticZipEntry {
  name: string;
  data: Uint8Array;
  compressionMethod?: number;
}

function buildStoredZip(entries: SyntheticZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const method = entry.compressionMethod ?? 0;
    const size = entry.data.length;

    const lfh = new Uint8Array(30 + nameBytes.length);
    writeUint32LE(lfh, 0, 0x04034b50);
    writeUint16LE(lfh, 4, 20);
    writeUint16LE(lfh, 6, 0);
    writeUint16LE(lfh, 8, method);
    writeUint32LE(lfh, 18, size);
    writeUint32LE(lfh, 22, size);
    writeUint16LE(lfh, 26, nameBytes.length);
    writeUint16LE(lfh, 28, 0);
    lfh.set(nameBytes, 30);

    const cd = new Uint8Array(46 + nameBytes.length);
    writeUint32LE(cd, 0, 0x02014b50);
    writeUint16LE(cd, 4, 20);
    writeUint16LE(cd, 6, 20);
    writeUint16LE(cd, 8, 0);
    writeUint16LE(cd, 10, method);
    writeUint32LE(cd, 20, size);
    writeUint32LE(cd, 24, size);
    writeUint16LE(cd, 28, nameBytes.length);
    writeUint16LE(cd, 30, 0);
    writeUint16LE(cd, 32, 0);
    writeUint32LE(cd, 42, offset);
    cd.set(nameBytes, 46);

    localParts.push(lfh, entry.data);
    cdParts.push(cd);
    offset += lfh.length + entry.data.length;
  }

  const cdBytes = concatBytes(cdParts);
  const eocd = new Uint8Array(22);
  writeUint32LE(eocd, 0, 0x06054b50);
  writeUint16LE(eocd, 8, entries.length);
  writeUint16LE(eocd, 10, entries.length);
  writeUint32LE(eocd, 12, cdBytes.length);
  writeUint32LE(eocd, 16, offset);
  writeUint16LE(eocd, 20, 0);

  return concatBytes([...localParts, cdBytes, eocd]);
}

function buildSyntheticMinimalGvrm(extraVrmBytes = 0): Uint8Array {
  const enc = new TextEncoder();
  return buildStoredZip([
    { name: "model.vrm", data: buildMinimalGlb(extraVrmBytes) },
    { name: "model.ply", data: enc.encode("ply\nformat binary_little_endian 1.0\nend_header\n") },
    { name: "data.json", data: enc.encode('{"modelScale":1.0}') },
  ]);
}

function makeMemoryRangeFetcher(
  bytes: Uint8Array,
  stats?: { requests: number; bytesRead: number; maxSingleRead: number },
): RangeFetcher {
  return (start, end) => {
    if (start < 0 || start >= bytes.length || end < start) {
      return Promise.reject(
        new GvrmStorageFetchError("range_unsatisfiable", "out_of_range"),
      );
    }
    const clampedEnd = Math.min(end, bytes.length - 1);
    const slice = bytes.slice(start, clampedEnd + 1);
    if (stats) {
      stats.requests += 1;
      stats.bytesRead += slice.length;
      stats.maxSingleRead = Math.max(stats.maxSingleRead, slice.length);
    }
    return Promise.resolve({
      bytes: slice,
      start,
      end: clampedEnd,
      totalSize: bytes.length,
    });
  };
}

Deno.test("accepts synthetic minimal GVRM archive (few hundred bytes)", async () => {
  const gvrm = buildSyntheticMinimalGvrm();
  assert(gvrm.length < 1024, `expected compact fixture, got ${gvrm.length}`);
  const result = await validateGvrmArchive(gvrm.length, makeMemoryRangeFetcher(gvrm));
  assertEquals(result.ok, true);
});

Deno.test("validates large GVRM via bounded Range reads without reading full archive", async () => {
  const gvrm = buildSyntheticMinimalGvrm(512 * 1024); // ~512 KiB
  const stats = { requests: 0, bytesRead: 0, maxSingleRead: 0 };
  const result = await validateGvrmArchive(
    gvrm.length,
    makeMemoryRangeFetcher(gvrm, stats),
  );
  assertEquals(result.ok, true);
  assert(stats.maxSingleRead <= 65_557, `single read too large: ${stats.maxSingleRead}`);
  assert(stats.bytesRead < 70_000, `total bytes read too large: ${stats.bytesRead}`);
  assertEquals(stats.requests, 4, "expected 1 tail read + 3 local header reads");
});

Deno.test("rejects standalone PLY file", async () => {
  const ply = new TextEncoder().encode("ply\nformat binary_little_endian 1.0\nend_header\n12345678901234567890");
  const result = await validateGvrmArchive(ply.length, makeMemoryRangeFetcher(ply));
  assertEquals(result.ok, false);
  if (!result.ok) assertEquals(result.kind, "invalid_gvrm");
});

Deno.test("rejects plain text bytes", async () => {
  const text = new TextEncoder().encode("synthetic GVRM fixture payload that is not a zip archive");
  const result = await validateGvrmArchive(text.length, makeMemoryRangeFetcher(text));
  assertEquals(result.ok, false);
  if (!result.ok) assertEquals(result.kind, "invalid_gvrm");
});

Deno.test("rejects ZIP missing required entries", async () => {
  const enc = new TextEncoder();
  const otherZip = buildStoredZip([
    { name: "model.vrm", data: buildMinimalGlb() },
    { name: "readme.txt", data: enc.encode("not a gvrm") },
    { name: "data.json", data: enc.encode('{"ok":true}') },
  ]);
  const result = await validateGvrmArchive(
    otherZip.length,
    makeMemoryRangeFetcher(otherZip),
  );
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.kind, "invalid_gvrm");
    assertEquals(result.reason, "missing_entry:model.ply");
  }
});

// DEFLATE is accepted since #54 / PR #58. An entry labelled DEFLATE whose bytes are not a valid DEFLATE stream
// (here: raw GLB bytes with method 8) must still be rejected, and so must methods other than STORE/DEFLATE.
Deno.test("rejects DEFLATE-labelled ZIP entry whose data is not DEFLATE", async () => {
  const enc = new TextEncoder();
  const compressedZip = buildStoredZip([
    { name: "model.vrm", data: buildMinimalGlb(), compressionMethod: 8 },
    { name: "model.ply", data: enc.encode("ply\nend_header\n") },
    { name: "data.json", data: enc.encode("{}") },
  ]);
  const result = await validateGvrmArchive(
    compressedZip.length,
    makeMemoryRangeFetcher(compressedZip),
  );
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.kind, "invalid_gvrm");
    assertEquals(result.reason, "inflate_failed:model.vrm");
  }
});

Deno.test("rejects ZIP entry with an unsupported compression method (LZMA)", async () => {
  const enc = new TextEncoder();
  const lzmaZip = buildStoredZip([
    { name: "model.vrm", data: buildMinimalGlb(), compressionMethod: 14 },
    { name: "model.ply", data: enc.encode("ply\nend_header\n") },
    { name: "data.json", data: enc.encode("{}") },
  ]);
  const result = await validateGvrmArchive(lzmaZip.length, makeMemoryRangeFetcher(lzmaZip));
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.kind, "invalid_gvrm");
    assertEquals(result.reason, "unsupported_entry_mode:model.vrm");
  }
});

Deno.test("rejects truncated GVRM archive (missing tail/EOCD)", async () => {
  const gvrm = buildSyntheticMinimalGvrm();
  const truncated = gvrm.slice(0, gvrm.length - 10);
  const result = await validateGvrmArchive(
    truncated.length,
    makeMemoryRangeFetcher(truncated),
  );
  assertEquals(result.ok, false);
  if (!result.ok) assertEquals(result.kind, "invalid_gvrm");
});

Deno.test("rejects GVRM with invalid model.vrm GLB header or length", async () => {
  const enc = new TextEncoder();
  const badVrm = buildMinimalGlb();
  writeUint32LE(badVrm, 8, 9999); // declared GLB length does not match entry size
  const badZip = buildStoredZip([
    { name: "model.vrm", data: badVrm },
    { name: "model.ply", data: enc.encode("ply\nend_header\n") },
    { name: "data.json", data: enc.encode("{}") },
  ]);
  const result = await validateGvrmArchive(
    badZip.length,
    makeMemoryRangeFetcher(badZip),
  );
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.kind, "invalid_gvrm");
    assertEquals(result.reason, "invalid_payload_header:model.vrm");
  }
});

Deno.test("rejects GVRM with invalid data.json header", async () => {
  const enc = new TextEncoder();
  const badZip = buildStoredZip([
    { name: "model.vrm", data: buildMinimalGlb() },
    { name: "model.ply", data: enc.encode("ply\nend_header\n") },
    { name: "data.json", data: enc.encode("[1,2,3]") },
  ]);
  const result = await validateGvrmArchive(
    badZip.length,
    makeMemoryRangeFetcher(badZip),
  );
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.kind, "invalid_gvrm");
    assertEquals(result.reason, "invalid_payload_header:data.json");
  }
});

Deno.test("reports size_mismatch when object size differs from reserved byteSize", async () => {
  const gvrm = buildSyntheticMinimalGvrm();
  const result = await validateGvrmArchive(
    gvrm.length + 1,
    makeMemoryRangeFetcher(gvrm),
  );
  assertEquals(result.ok, false);
  if (!result.ok) assertEquals(result.kind, "size_mismatch");
});

Deno.test("reports missing when Storage returns missing object error", async () => {
  const fetcher: RangeFetcher = () =>
    Promise.reject(new GvrmStorageFetchError("missing", "storage_not_found"));
  const result = await validateGvrmArchive(1024, fetcher);
  assertEquals(result.ok, false);
  if (!result.ok) assertEquals(result.kind, "missing");
});
