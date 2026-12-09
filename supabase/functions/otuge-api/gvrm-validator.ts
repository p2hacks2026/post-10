import type { OtugeConfig } from "../_shared/config.ts";

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;

const EOCD_MIN_BYTES = 22;
const MAX_ZIP_COMMENT_BYTES = 65_535;
const TAIL_READ_MAX_BYTES = EOCD_MIN_BYTES + MAX_ZIP_COMMENT_BYTES; // 65,557 bytes
const MAX_CD_BYTES = 65_536;
const MAX_ZIP_ENTRIES = 64;
const LFH_FIXED_BYTES = 30;
const LFH_INITIAL_EXTRA_AND_PAYLOAD_BYTES = 256;
const PAYLOAD_PREFIX_BYTES = 64;

const REQUIRED_ENTRIES = ["model.vrm", "model.ply", "data.json"] as const;
type RequiredEntryName = (typeof REQUIRED_ENTRIES)[number];

export interface RangeReadResult {
  bytes: Uint8Array;
  start: number;
  end: number;
  totalSize: number;
}

export type RangeFetcher = (
  start: number,
  end: number,
) => Promise<RangeReadResult>;

export type GvrmValidationResult =
  | { ok: true }
  | { ok: false; kind: "missing" | "size_mismatch" | "invalid_gvrm"; reason: string };

export class GvrmStorageFetchError extends Error {
  readonly kind: "missing" | "range_unsatisfiable" | "upstream";

  constructor(kind: "missing" | "range_unsatisfiable" | "upstream", message: string) {
    super(message);
    this.kind = kind;
  }
}

interface CentralDirectoryEntry {
  fileName: string;
  flags: number;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const textDecoder = new TextDecoder("utf-8", { fatal: true });

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>> 0
  );
}

function encodeStoragePath(objectKey: string): string {
  return objectKey
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function parseContentRange(
  header: string | null,
): { start: number; end: number; totalSize: number } | null {
  if (!header) return null;
  const match = header.match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const totalSize = Number(match[3]);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(totalSize) ||
    start < 0 ||
    end < start ||
    totalSize <= end
  ) {
    return null;
  }
  return { start, end, totalSize };
}

export function createStorageRangeFetcher(
  config: OtugeConfig,
  bucket: string,
  objectKey: string,
): RangeFetcher {
  const url = new URL(
    `/storage/v1/object/${encodeURIComponent(bucket)}/${encodeStoragePath(objectKey)}`,
    config.supabaseUrl,
  );

  return async (start: number, end: number): Promise<RangeReadResult> => {
    const requestedLength = end - start + 1;
    if (start < 0 || end < start || requestedLength > TAIL_READ_MAX_BYTES) {
      throw new GvrmStorageFetchError("upstream", "range_window_exceeded");
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: "GET",
        headers: {
          apikey: config.supabaseServiceRoleKey,
          authorization: `Bearer ${config.supabaseServiceRoleKey}`,
          range: `bytes=${start}-${end}`,
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new GvrmStorageFetchError("upstream", "storage_unreachable");
    }

    if (response.status === 404) {
      await response.body?.cancel();
      throw new GvrmStorageFetchError("missing", "storage_not_found");
    }

    // Supabase Storage returns HTTP 400 with {"statusCode":"404","error":"not_found",...} for missing objects.
    if (response.status === 400) {
      const text = await response.text().catch(() => "");
      if (text.includes("not_found") || text.includes("404") || text.includes("NoSuchKey")) {
        throw new GvrmStorageFetchError("missing", "storage_not_found");
      }
      throw new GvrmStorageFetchError("upstream", "storage_bad_request");
    }

    if (response.status === 416) {
      await response.body?.cancel();
      throw new GvrmStorageFetchError("range_unsatisfiable", "range_unsatisfiable");
    }

    if (response.status === 206) {
      const parsed = parseContentRange(response.headers.get("content-range"));
      if (!parsed || parsed.start !== start || parsed.end > end) {
        await response.body?.cancel();
        throw new GvrmStorageFetchError("upstream", "invalid_content_range");
      }
      const expectedSliceLen = parsed.end - parsed.start + 1;
      if (expectedSliceLen > TAIL_READ_MAX_BYTES) {
        await response.body?.cancel();
        throw new GvrmStorageFetchError("upstream", "range_too_large");
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== expectedSliceLen) {
        throw new GvrmStorageFetchError("upstream", "truncated_range_body");
      }
      return {
        bytes,
        start: parsed.start,
        end: parsed.end,
        totalSize: parsed.totalSize,
      };
    }

    if (response.status === 200) {
      const contentLengthHeader = response.headers.get("content-length");
      const contentLength = contentLengthHeader ? Number(contentLengthHeader) : NaN;
      if (
        !Number.isSafeInteger(contentLength) ||
        contentLength < 0 ||
        contentLength > TAIL_READ_MAX_BYTES
      ) {
        await response.body?.cancel();
        throw new GvrmStorageFetchError("upstream", "range_ignored_for_large_object");
      }
      const fullBytes = new Uint8Array(await response.arrayBuffer());
      const clampedEnd = Math.min(end, fullBytes.length - 1);
      if (start > clampedEnd) {
        throw new GvrmStorageFetchError("range_unsatisfiable", "range_out_of_bounds");
      }
      return {
        bytes: fullBytes.subarray(start, clampedEnd + 1),
        start,
        end: clampedEnd,
        totalSize: fullBytes.length,
      };
    }

    await response.body?.cancel();
    throw new GvrmStorageFetchError("upstream", `storage_http_${response.status}`);
  };
}

function findEocdOffset(tailBytes: Uint8Array): number {
  for (let pos = tailBytes.length - EOCD_MIN_BYTES; pos >= 0; pos--) {
    if (readUint32LE(tailBytes, pos) !== EOCD_SIGNATURE) continue;
    const commentLen = readUint16LE(tailBytes, pos + 20);
    if (pos + EOCD_MIN_BYTES + commentLen === tailBytes.length) {
      return pos;
    }
  }
  return -1;
}

function parseCentralDirectory(
  cdBytes: Uint8Array,
  expectedEntryCount: number,
): Map<string, CentralDirectoryEntry> | null {
  const entries = new Map<string, CentralDirectoryEntry>();
  let offset = 0;

  for (let i = 0; i < expectedEntryCount; i++) {
    if (offset + 46 > cdBytes.length) return null;
    if (readUint32LE(cdBytes, offset) !== CD_SIGNATURE) return null;

    const flags = readUint16LE(cdBytes, offset + 8);
    const compressionMethod = readUint16LE(cdBytes, offset + 10);
    const compressedSize = readUint32LE(cdBytes, offset + 20);
    const uncompressedSize = readUint32LE(cdBytes, offset + 24);
    const fileNameLen = readUint16LE(cdBytes, offset + 28);
    const extraLen = readUint16LE(cdBytes, offset + 30);
    const commentLen = readUint16LE(cdBytes, offset + 32);
    const localHeaderOffset = readUint32LE(cdBytes, offset + 42);

    const recordEnd = offset + 46 + fileNameLen + extraLen + commentLen;
    if (recordEnd > cdBytes.length) return null;

    let fileName: string;
    try {
      fileName = textDecoder.decode(cdBytes.subarray(offset + 46, offset + 46 + fileNameLen));
    } catch {
      return null;
    }

    if (entries.has(fileName)) return null;
    entries.set(fileName, {
      fileName,
      flags,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    offset = recordEnd;
  }

  if (offset !== cdBytes.length) return null;
  return entries;
}

function validateEntryPayloadPrefix(
  name: RequiredEntryName,
  prefix: Uint8Array,
  uncompressedSize: number,
): boolean {
  if (name === "model.vrm") {
    // glTF v2 binary (GLB): magic "glTF" (0x46546C67), version 2, total byte length
    if (uncompressedSize < 12 || prefix.length < 12) return false;
    if (
      prefix[0] !== 0x67 || // 'g'
      prefix[1] !== 0x6c || // 'l'
      prefix[2] !== 0x54 || // 'T'
      prefix[3] !== 0x46 // 'F'
    ) {
      return false;
    }
    const version = readUint32LE(prefix, 4);
    const declaredLength = readUint32LE(prefix, 8);
    return version === 2 && declaredLength === uncompressedSize;
  }

  if (name === "model.ply") {
    // PLY ASCII header starts with "ply\n" or "ply\r\n"
    if (prefix.length < 4) return false;
    if (
      prefix[0] !== 0x70 || // 'p'
      prefix[1] !== 0x6c || // 'l'
      prefix[2] !== 0x79 // 'y'
    ) {
      return false;
    }
    if (prefix[3] === 0x0a) return true; // \n
    return prefix.length >= 5 && prefix[3] === 0x0d && prefix[4] === 0x0a; // \r\n
  }

  // data.json: JSON object starting with '{' (allowing optional UTF-8 BOM and ASCII whitespace)
  let i = 0;
  if (
    prefix.length >= 3 &&
    prefix[0] === 0xef &&
    prefix[1] === 0xbb &&
    prefix[2] === 0xbf
  ) {
    i = 3;
  }
  while (
    i < prefix.length &&
    (prefix[i] === 0x20 || prefix[i] === 0x09 || prefix[i] === 0x0a || prefix[i] === 0x0d)
  ) {
    i++;
  }
  return i < prefix.length && prefix[i] === 0x7b; // '{'
}

export async function validateGvrmArchive(
  expectedSize: number,
  fetchRange: RangeFetcher,
): Promise<GvrmValidationResult> {
  if (!Number.isSafeInteger(expectedSize) || expectedSize < EOCD_MIN_BYTES) {
    return { ok: false, kind: "invalid_gvrm", reason: "file_too_small" };
  }

  const tailStart = Math.max(0, expectedSize - TAIL_READ_MAX_BYTES);
  const tailEnd = expectedSize - 1;

  let tailRead: RangeReadResult;
  try {
    tailRead = await fetchRange(tailStart, tailEnd);
  } catch (err) {
    if (err instanceof GvrmStorageFetchError) {
      if (err.kind === "missing") {
        return { ok: false, kind: "missing", reason: err.message };
      }
      if (err.kind === "range_unsatisfiable") {
        return { ok: false, kind: "size_mismatch", reason: err.message };
      }
    }
    throw err;
  }

  if (tailRead.totalSize !== expectedSize) {
    return { ok: false, kind: "size_mismatch", reason: "total_size_mismatch" };
  }
  if (tailRead.bytes.length !== tailEnd - tailStart + 1) {
    return { ok: false, kind: "invalid_gvrm", reason: "incomplete_tail_read" };
  }

  const eocdRelOffset = findEocdOffset(tailRead.bytes);
  if (eocdRelOffset < 0) {
    return { ok: false, kind: "invalid_gvrm", reason: "missing_eocd" };
  }

  const diskNumber = readUint16LE(tailRead.bytes, eocdRelOffset + 4);
  const cdStartDisk = readUint16LE(tailRead.bytes, eocdRelOffset + 6);
  const diskEntries = readUint16LE(tailRead.bytes, eocdRelOffset + 8);
  const totalEntries = readUint16LE(tailRead.bytes, eocdRelOffset + 10);
  const cdSize = readUint32LE(tailRead.bytes, eocdRelOffset + 12);
  const cdOffset = readUint32LE(tailRead.bytes, eocdRelOffset + 16);

  if (
    diskNumber !== 0 ||
    cdStartDisk !== 0 ||
    diskEntries !== totalEntries ||
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    return { ok: false, kind: "invalid_gvrm", reason: "unsupported_zip_structure" };
  }

  if (totalEntries < REQUIRED_ENTRIES.length || totalEntries > MAX_ZIP_ENTRIES) {
    return { ok: false, kind: "invalid_gvrm", reason: "invalid_entry_count" };
  }

  const eocdAbsOffset = tailStart + eocdRelOffset;
  if (cdSize === 0 || cdSize > MAX_CD_BYTES || cdOffset + cdSize !== eocdAbsOffset) {
    return { ok: false, kind: "invalid_gvrm", reason: "central_directory_bounds_invalid" };
  }

  let cdBytes: Uint8Array;
  if (cdOffset >= tailStart) {
    const relStart = cdOffset - tailStart;
    cdBytes = tailRead.bytes.subarray(relStart, relStart + cdSize);
  } else {
    const cdRead = await fetchRange(cdOffset, cdOffset + cdSize - 1);
    if (cdRead.totalSize !== expectedSize || cdRead.bytes.length !== cdSize) {
      return { ok: false, kind: "invalid_gvrm", reason: "central_directory_read_mismatch" };
    }
    cdBytes = cdRead.bytes;
  }

  const entries = parseCentralDirectory(cdBytes, totalEntries);
  if (!entries) {
    return { ok: false, kind: "invalid_gvrm", reason: "central_directory_corrupt" };
  }

  for (const requiredName of REQUIRED_ENTRIES) {
    const entry = entries.get(requiredName);
    if (!entry) {
      return { ok: false, kind: "invalid_gvrm", reason: `missing_entry:${requiredName}` };
    }
    // Encrypted entries or compressed entries are rejected (GVRM is uncompressed STORE ZIP).
    if ((entry.flags & 0x0001) !== 0 || entry.compressionMethod !== 0) {
      return { ok: false, kind: "invalid_gvrm", reason: `unsupported_entry_mode:${requiredName}` };
    }
    if (
      entry.uncompressedSize === 0 ||
      entry.compressedSize !== entry.uncompressedSize ||
      entry.uncompressedSize === 0xffffffff ||
      entry.localHeaderOffset === 0xffffffff
    ) {
      return { ok: false, kind: "invalid_gvrm", reason: `invalid_entry_size:${requiredName}` };
    }

    const nameByteLen = new TextEncoder().encode(entry.fileName).length;
    if (entry.localHeaderOffset + LFH_FIXED_BYTES + nameByteLen + entry.compressedSize > cdOffset) {
      return { ok: false, kind: "invalid_gvrm", reason: `entry_out_of_bounds:${requiredName}` };
    }

    const lfhRangeStart = entry.localHeaderOffset;
    const lfhRangeEnd = Math.min(
      cdOffset - 1,
      entry.localHeaderOffset + LFH_FIXED_BYTES + nameByteLen + LFH_INITIAL_EXTRA_AND_PAYLOAD_BYTES - 1,
    );
    const lfhRead = await fetchRange(lfhRangeStart, lfhRangeEnd);
    if (lfhRead.totalSize !== expectedSize) {
      return { ok: false, kind: "size_mismatch", reason: "size_changed_during_validation" };
    }
    const lfh = lfhRead.bytes;
    if (lfh.length < LFH_FIXED_BYTES || readUint32LE(lfh, 0) !== LFH_SIGNATURE) {
      return { ok: false, kind: "invalid_gvrm", reason: `invalid_local_header:${requiredName}` };
    }

    const localFlags = readUint16LE(lfh, 6);
    const localMethod = readUint16LE(lfh, 8);
    const localCompSize = readUint32LE(lfh, 18);
    const localUncompSize = readUint32LE(lfh, 22);
    const localNameLen = readUint16LE(lfh, 26);
    const localExtraLen = readUint16LE(lfh, 28);

    if (
      (localFlags & 0x0001) !== 0 ||
      localMethod !== 0 ||
      localNameLen !== nameByteLen ||
      LFH_FIXED_BYTES + localNameLen > lfh.length
    ) {
      return { ok: false, kind: "invalid_gvrm", reason: `local_header_mismatch:${requiredName}` };
    }

    // When bit 3 (data descriptor) is not set, local header sizes must match Central Directory.
    if (
      (localFlags & 0x0008) === 0 &&
      (localCompSize !== entry.compressedSize || localUncompSize !== entry.uncompressedSize)
    ) {
      return { ok: false, kind: "invalid_gvrm", reason: `local_size_mismatch:${requiredName}` };
    }

    let localFileName: string;
    try {
      localFileName = textDecoder.decode(lfh.subarray(LFH_FIXED_BYTES, LFH_FIXED_BYTES + localNameLen));
    } catch {
      return { ok: false, kind: "invalid_gvrm", reason: `local_name_invalid:${requiredName}` };
    }
    if (localFileName !== requiredName) {
      return { ok: false, kind: "invalid_gvrm", reason: `local_name_mismatch:${requiredName}` };
    }

    const payloadRelOffset = LFH_FIXED_BYTES + localNameLen + localExtraLen;
    const payloadAbsOffset = entry.localHeaderOffset + payloadRelOffset;
    if (payloadAbsOffset + entry.compressedSize > cdOffset) {
      return { ok: false, kind: "invalid_gvrm", reason: `payload_out_of_bounds:${requiredName}` };
    }

    const neededPrefixLen = Math.min(entry.uncompressedSize, PAYLOAD_PREFIX_BYTES);
    let prefix: Uint8Array;
    if (payloadRelOffset + neededPrefixLen <= lfh.length) {
      prefix = lfh.subarray(payloadRelOffset, payloadRelOffset + neededPrefixLen);
    } else {
      const prefixRead = await fetchRange(payloadAbsOffset, payloadAbsOffset + neededPrefixLen - 1);
      if (prefixRead.totalSize !== expectedSize || prefixRead.bytes.length !== neededPrefixLen) {
        return { ok: false, kind: "invalid_gvrm", reason: `payload_prefix_read_failed:${requiredName}` };
      }
      prefix = prefixRead.bytes;
    }

    if (!validateEntryPayloadPrefix(requiredName, prefix, entry.uncompressedSize)) {
      return { ok: false, kind: "invalid_gvrm", reason: `invalid_payload_header:${requiredName}` };
    }
  }

  return { ok: true };
}
