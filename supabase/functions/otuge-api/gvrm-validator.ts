import type { OtugeConfig } from "../_shared/config.ts";

/**
 * GVRM（model.vrm・model.ply・data.json を含むZIP）の登録前検証。
 *
 * - 圧縮方式は STORE（0、従来版）と DEFLATE（8、PR #58 の軽量版）だけを受け付ける。暗号化・ZIP64・分割は拒否する。
 * - ZIP全体（圧縮後）の上限は呼び出し側の byte_size（予約時に 50 MiB 以下を確認済み）とStorageの実サイズで決まる。
 * - 展開後のサイズは別の上限（GVRM_LIMITS）で、申告値（Central Directory）と実際の展開結果の両方を確認する。
 * - STORE は従来どおり HTTP Range で末尾・各ローカルヘッダー・先頭データだけを読む（全体は取得しない）。
 * - DEFLATE はエントリーごとに圧縮データを1回のRange取得でストリーミング展開し、出力は先頭64バイト以外を保持しない。
 *   申告サイズを超えた時点で中断し、展開後サイズとCRC-32が Central Directory と一致することを確かめる。
 */

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;
const DATA_DESCRIPTOR_SIGNATURE = 0x08074b50;

const EOCD_MIN_BYTES = 22;
const MAX_ZIP_COMMENT_BYTES = 65_535;
const TAIL_READ_MAX_BYTES = EOCD_MIN_BYTES + MAX_ZIP_COMMENT_BYTES; // 65,557 bytes
const MAX_CD_BYTES = 65_536;
const MAX_ZIP_ENTRIES = 64;
const LFH_FIXED_BYTES = 30;
const LFH_INITIAL_EXTRA_AND_PAYLOAD_BYTES = 256;
const PAYLOAD_PREFIX_BYTES = 64;
/** Data descriptor with the optional signature (4) + CRC-32 (4) + sizes (4 + 4). Without the signature it is 12 bytes. */
const DATA_DESCRIPTOR_MAX_BYTES = 16;
const DATA_DESCRIPTOR_MIN_BYTES = 12;

const FLAG_ENCRYPTED = 0x0001;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_STRONG_ENCRYPTION = 0x0040;
const FLAG_MASKED_HEADERS = 0x2000;

const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

const MiB = 1024 * 1024;

const REQUIRED_ENTRIES = ["model.vrm", "model.ply", "data.json"] as const;
type RequiredEntryName = (typeof REQUIRED_ENTRIES)[number];

/**
 * 展開後サイズの上限。圧縮後の上限（50 MiB）とは別に決める。根拠は specs/002-oracle-web-mvp/contracts/api.md の「GVRMの形式」。
 * - model.vrm: 同梱のCC0素体は軽量版 4.65 MB・旧版 19.59 MB。素体は端末側で差し替えないため 32 MiB で十分。
 * - model.ply: 圧縮後 50 MiB に収まる最も圧縮が効く現実的な入力（球面調和係数が0の3DGS）で約 137 MiB。
 * - data.json: 同じ条件で約 40 MiB（点1個あたり約70バイトのJSON）。
 * - 合計: 同じ条件で約 181 MiB。圧縮後上限の4倍（200 MiB）を合計の上限とする。
 */
export interface GvrmLimits {
  maxEntryUncompressedBytes: Record<RequiredEntryName, number>;
  /** 必須3ファイル以外のエントリー（通常は無い）1件あたりの上限。 */
  maxOtherEntryUncompressedBytes: number;
  maxTotalUncompressedBytes: number;
}

export const GVRM_LIMITS: GvrmLimits = Object.freeze({
  maxEntryUncompressedBytes: Object.freeze({
    "model.vrm": 32 * MiB,
    "model.ply": 160 * MiB,
    "data.json": 64 * MiB,
  }),
  maxOtherEntryUncompressedBytes: 1 * MiB,
  maxTotalUncompressedBytes: 200 * MiB,
});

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

export interface StreamReadResult {
  /** Exactly end - start + 1 bytes. Transport failures surface as GvrmStorageFetchError from the stream. */
  stream: ReadableStream<Uint8Array>;
  totalSize: number;
}

/** Opens [start, end] (inclusive) as one stream. Used for DEFLATE payloads, which can exceed one Range window. */
export type StreamFetcher = (
  start: number,
  end: number,
) => Promise<StreamReadResult>;

export interface GvrmValidationSummary {
  /** Compression methods seen in the archive, e.g. ["deflate"] or ["store"]. */
  methods: ("store" | "deflate")[];
  entryCount: number;
  /** Sum of the actual (STORE: structurally fixed, DEFLATE: inflated) uncompressed sizes. */
  uncompressedBytes: number;
}

export type GvrmValidationResult =
  | { ok: true; summary: GvrmValidationSummary }
  | { ok: false; kind: "missing" | "size_mismatch" | "invalid_gvrm"; reason: string };

export interface GvrmValidationOptions {
  /** Defaults to reading through fetchRange in Range-window chunks (fine for tests, slow for large objects). */
  fetchStream?: StreamFetcher;
  limits?: GvrmLimits;
}

export class GvrmStorageFetchError extends Error {
  readonly kind: "missing" | "range_unsatisfiable" | "upstream";

  constructor(kind: "missing" | "range_unsatisfiable" | "upstream", message: string) {
    super(message);
    this.kind = kind;
  }
}

interface CentralDirectoryEntry {
  fileName: string;
  nameByteLength: number;
  flags: number;
  compressionMethod: number;
  crc32: number;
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

// CRC-32 (ISO-HDLC, as used by ZIP), slice-by-8. About 25 ms per 64 MiB in a local Deno 2.9 measurement.
const CRC_TABLES: Int32Array[] = (() => {
  const tables: Int32Array[] = [];
  const t0 = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t0[n] = c;
  }
  tables.push(t0);
  for (let t = 1; t < 8; t++) {
    const prev = tables[t - 1];
    const next = new Int32Array(256);
    for (let n = 0; n < 256; n++) next[n] = (prev[n] >>> 8) ^ t0[prev[n] & 0xff];
    tables.push(next);
  }
  return tables;
})();

/** Updates a running CRC-32. Start with 0; the returned value is the finished CRC of all bytes so far. */
export function crc32Update(crc: number, bytes: Uint8Array): number {
  const [t0, t1, t2, t3, t4, t5, t6, t7] = CRC_TABLES;
  let c = ~crc;
  let i = 0;
  const last8 = bytes.length - 8;
  for (; i <= last8; i += 8) {
    const a = (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) ^ c;
    c = t7[a & 0xff] ^ t6[(a >>> 8) & 0xff] ^ t5[(a >>> 16) & 0xff] ^ t4[a >>> 24] ^
      t3[bytes[i + 4]] ^ t2[bytes[i + 5]] ^ t1[bytes[i + 6]] ^ t0[bytes[i + 7]];
  }
  for (; i < bytes.length; i++) c = t0[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

/**
 * Rejection codes that may appear in logs. validation.reason keeps the entry name for tests and internal use, but
 * logs only ever carry one of these codes plus a required entry name or "other" (ZIP entry names come from users).
 */
const LOGGABLE_REASON_CODES: ReadonlySet<string> = new Set([
  "central_directory_bounds_invalid",
  "central_directory_corrupt",
  "central_directory_read_mismatch",
  "crc_mismatch",
  "data_descriptor_mismatch",
  "encrypted_entry",
  "entry_out_of_bounds",
  "entry_overlap",
  "file_too_small",
  "incomplete_tail_read",
  "inflate_failed",
  "inflated_size_exceeded",
  "inflated_size_mismatch",
  "invalid_entry_count",
  "invalid_entry_size",
  "invalid_local_header",
  "invalid_payload_header",
  "local_header_mismatch",
  "local_name_invalid",
  "local_name_mismatch",
  "local_size_mismatch",
  "missing_entry",
  "missing_eocd",
  "payload_out_of_bounds",
  "payload_prefix_read_failed",
  "size_changed_during_validation",
  "total_size_mismatch",
  "uncompressed_entry_too_large",
  "uncompressed_total_too_large",
  "unsupported_entry_mode",
  "unsupported_zip_structure",
]);

/** Fixed transport error codes raised by this module (plus storage_http_NNN / storage_stream_http_NNN). */
const LOGGABLE_FETCH_ERRORS: ReadonlySet<string> = new Set([
  "storage_unreachable",
  "storage_not_found",
  "storage_bad_request",
  "range_unsatisfiable",
  "range_window_exceeded",
  "range_window_invalid",
  "invalid_content_range",
  "range_too_large",
  "truncated_range_body",
  "range_ignored_for_large_object",
  "range_out_of_bounds",
  "storage_stream_failed",
  "truncated_stream_body",
  "stream_body_too_long",
  "range_stream_mismatch",
]);

/** Log-safe form of a validation reason: a known code, optionally ":model.vrm" / ":model.ply" / ":data.json" / ":other". */
export function gvrmReasonForLog(reason: string): string {
  const separator = reason.indexOf(":");
  const code = separator < 0 ? reason : reason.slice(0, separator);
  if (!LOGGABLE_REASON_CODES.has(code)) return "unknown";
  if (separator < 0) return code;
  return `${code}:${isRequiredEntry(reason.slice(separator + 1)) ? reason.slice(separator + 1) : "other"}`;
}

/** Log-safe form of a validation I/O failure. Never includes response bodies, exception text or object paths. */
export function gvrmFetchErrorForLog(err: unknown): string {
  if (!(err instanceof GvrmStorageFetchError)) return "unexpected";
  const message = err.message;
  if (LOGGABLE_FETCH_ERRORS.has(message) || /^storage_(stream_)?http_\d{3}$/.test(message)) return message;
  return "unexpected";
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

function storageObjectUrl(config: OtugeConfig, bucket: string, objectKey: string): URL {
  return new URL(
    `/storage/v1/object/${encodeURIComponent(bucket)}/${encodeStoragePath(objectKey)}`,
    config.supabaseUrl,
  );
}

async function requestStorageRange(
  config: OtugeConfig,
  url: URL,
  start: number,
  end: number,
  timeoutMs: number,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: {
        apikey: config.supabaseServiceRoleKey,
        authorization: `Bearer ${config.supabaseServiceRoleKey}`,
        range: `bytes=${start}-${end}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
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

  return response;
}

export function createStorageRangeFetcher(
  config: OtugeConfig,
  bucket: string,
  objectKey: string,
): RangeFetcher {
  const url = storageObjectUrl(config, bucket, objectKey);

  return async (start: number, end: number): Promise<RangeReadResult> => {
    const requestedLength = end - start + 1;
    if (start < 0 || end < start || requestedLength > TAIL_READ_MAX_BYTES) {
      throw new GvrmStorageFetchError("upstream", "range_window_exceeded");
    }

    const response = await requestStorageRange(config, url, start, end, 15_000);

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

/**
 * Exact-length guard for a streamed range: errors with GvrmStorageFetchError when the body is longer or shorter
 * than requested, or when the transport fails, so transport problems are never mistaken for a corrupt archive.
 */
function exactLengthStream(
  source: ReadableStream<Uint8Array>,
  expectedLength: number,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let received = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let step: ReadableStreamReadResult<Uint8Array>;
      try {
        step = await reader.read();
      } catch {
        controller.error(new GvrmStorageFetchError("upstream", "storage_stream_failed"));
        return;
      }
      if (step.done) {
        if (received !== expectedLength) {
          controller.error(new GvrmStorageFetchError("upstream", "truncated_stream_body"));
        } else {
          controller.close();
        }
        return;
      }
      received += step.value.length;
      if (received > expectedLength) {
        await reader.cancel().catch(() => {});
        controller.error(new GvrmStorageFetchError("upstream", "stream_body_too_long"));
        return;
      }
      controller.enqueue(step.value);
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => {});
    },
  });
}

export function createStorageStreamFetcher(
  config: OtugeConfig,
  bucket: string,
  objectKey: string,
): StreamFetcher {
  const url = storageObjectUrl(config, bucket, objectKey);

  return async (start: number, end: number): Promise<StreamReadResult> => {
    if (start < 0 || end < start) {
      throw new GvrmStorageFetchError("upstream", "range_window_invalid");
    }
    // One request per DEFLATE entry; 50 MiB at a few MB/s still fits well inside the Edge wall-clock limit.
    const response = await requestStorageRange(config, url, start, end, 60_000);
    if (response.status !== 206 || !response.body) {
      await response.body?.cancel();
      throw new GvrmStorageFetchError("upstream", `storage_stream_http_${response.status}`);
    }
    const parsed = parseContentRange(response.headers.get("content-range"));
    if (!parsed || parsed.start !== start || parsed.end !== end) {
      await response.body.cancel();
      throw new GvrmStorageFetchError("upstream", "invalid_content_range");
    }
    return {
      stream: exactLengthStream(response.body, end - start + 1),
      totalSize: parsed.totalSize,
    };
  };
}

/** Stream fallback built on Range reads of at most one window each. */
function streamFromRangeFetcher(fetchRange: RangeFetcher): StreamFetcher {
  return (start: number, end: number): Promise<StreamReadResult> => {
    let position = start;
    let totalSize = -1;
    const first = fetchRange(start, Math.min(end, start + TAIL_READ_MAX_BYTES - 1));
    return first.then((firstRead) => {
      totalSize = firstRead.totalSize;
      let pending: RangeReadResult | null = firstRead;
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (position > end) {
            controller.close();
            return;
          }
          const read: RangeReadResult = pending ??
            await fetchRange(position, Math.min(end, position + TAIL_READ_MAX_BYTES - 1));
          pending = null;
          if (read.totalSize !== totalSize || read.start !== position || read.bytes.length === 0) {
            controller.error(new GvrmStorageFetchError("upstream", "range_stream_mismatch"));
            return;
          }
          position += read.bytes.length;
          controller.enqueue(read.bytes);
        },
      });
      return { stream: exactLengthStream(stream, end - start + 1), totalSize };
    });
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

const textEncoder = new TextEncoder();

function parseCentralDirectory(
  cdBytes: Uint8Array,
  expectedEntryCount: number,
): CentralDirectoryEntry[] | null {
  const entries: CentralDirectoryEntry[] = [];
  const names = new Set<string>();
  let offset = 0;

  for (let i = 0; i < expectedEntryCount; i++) {
    if (offset + 46 > cdBytes.length) return null;
    if (readUint32LE(cdBytes, offset) !== CD_SIGNATURE) return null;

    const flags = readUint16LE(cdBytes, offset + 8);
    const compressionMethod = readUint16LE(cdBytes, offset + 10);
    const crc32 = readUint32LE(cdBytes, offset + 16);
    const compressedSize = readUint32LE(cdBytes, offset + 20);
    const uncompressedSize = readUint32LE(cdBytes, offset + 24);
    const fileNameLen = readUint16LE(cdBytes, offset + 28);
    const extraLen = readUint16LE(cdBytes, offset + 30);
    const commentLen = readUint16LE(cdBytes, offset + 32);
    const diskStart = readUint16LE(cdBytes, offset + 34);
    const localHeaderOffset = readUint32LE(cdBytes, offset + 42);

    const recordEnd = offset + 46 + fileNameLen + extraLen + commentLen;
    if (recordEnd > cdBytes.length || diskStart !== 0) return null;

    let fileName: string;
    try {
      fileName = textDecoder.decode(cdBytes.subarray(offset + 46, offset + 46 + fileNameLen));
    } catch {
      return null;
    }

    if (names.has(fileName)) return null;
    names.add(fileName);
    entries.push({
      fileName,
      nameByteLength: fileNameLen,
      flags,
      compressionMethod,
      crc32,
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

function isRequiredEntry(name: string): name is RequiredEntryName {
  return (REQUIRED_ENTRIES as readonly string[]).includes(name);
}

type InflateOutcome =
  | { ok: true; size: number; crc32: number; prefix: Uint8Array }
  | { ok: false; reason: "inflate_failed" | "inflated_size_exceeded" };

/**
 * Inflates a raw DEFLATE stream without keeping the output: only the first PAYLOAD_PREFIX_BYTES bytes, the running
 * CRC-32 and the byte count are kept. Stops as soon as the output exceeds maxOutputBytes.
 * Errors raised by the source (GvrmStorageFetchError) propagate; any other failure means corrupt compressed data.
 */
async function inflateAndMeasure(
  source: ReadableStream<Uint8Array>,
  maxOutputBytes: number,
): Promise<InflateOutcome> {
  let sourceError: unknown = null;
  const sourceReader = source.getReader();
  // Pull-based, so at most a chunk or two of compressed data is buffered. Transport errors are remembered so they
  // are not mistaken for corrupt data below.
  const tagged = new ReadableStream<BufferSource>({
    async pull(controller) {
      try {
        const { done, value } = await sourceReader.read();
        if (done) controller.close();
        else controller.enqueue(value as Uint8Array<ArrayBuffer>);
      } catch (err) {
        sourceError = err;
        controller.error(err);
      }
    },
    async cancel(reason) {
      await sourceReader.cancel(reason).catch(() => {});
    },
  });

  const reader = tagged.pipeThrough<Uint8Array>(new DecompressionStream("deflate-raw")).getReader();
  const prefix = new Uint8Array(PAYLOAD_PREFIX_BYTES);
  let prefixLength = 0;
  let size = 0;
  let crc = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxOutputBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "inflated_size_exceeded" };
      }
      if (prefixLength < PAYLOAD_PREFIX_BYTES) {
        const take = Math.min(PAYLOAD_PREFIX_BYTES - prefixLength, value.length);
        prefix.set(value.subarray(0, take), prefixLength);
        prefixLength += take;
      }
      crc = crc32Update(crc, value);
    }
  } catch (err) {
    if (sourceError) throw sourceError;
    if (err instanceof GvrmStorageFetchError) throw err;
    return { ok: false, reason: "inflate_failed" };
  }
  if (sourceError) throw sourceError;
  return { ok: true, size, crc32: crc, prefix: prefix.subarray(0, prefixLength) };
}

function storageErrorToResult(err: unknown): GvrmValidationResult | null {
  if (err instanceof GvrmStorageFetchError) {
    if (err.kind === "missing") return { ok: false, kind: "missing", reason: err.message };
    if (err.kind === "range_unsatisfiable") {
      return { ok: false, kind: "size_mismatch", reason: err.message };
    }
  }
  return null;
}

export async function validateGvrmArchive(
  expectedSize: number,
  fetchRange: RangeFetcher,
  options: GvrmValidationOptions = {},
): Promise<GvrmValidationResult> {
  const limits = options.limits ?? GVRM_LIMITS;
  const fetchStream = options.fetchStream ?? streamFromRangeFetcher(fetchRange);

  if (!Number.isSafeInteger(expectedSize) || expectedSize < EOCD_MIN_BYTES) {
    return { ok: false, kind: "invalid_gvrm", reason: "file_too_small" };
  }

  const tailStart = Math.max(0, expectedSize - TAIL_READ_MAX_BYTES);
  const tailEnd = expectedSize - 1;

  let tailRead: RangeReadResult;
  try {
    tailRead = await fetchRange(tailStart, tailEnd);
  } catch (err) {
    const mapped = storageErrorToResult(err);
    if (mapped) return mapped;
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
    if (!entries.some((entry) => entry.fileName === requiredName)) {
      return { ok: false, kind: "invalid_gvrm", reason: `missing_entry:${requiredName}` };
    }
  }

  // Pass 1: everything the Central Directory alone can tell, for every entry, before any payload is read.
  let declaredTotal = 0;
  for (const entry of entries) {
    const name = entry.fileName;
    if ((entry.flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION | FLAG_MASKED_HEADERS)) !== 0) {
      return { ok: false, kind: "invalid_gvrm", reason: `encrypted_entry:${name}` };
    }
    if (entry.compressionMethod !== METHOD_STORE && entry.compressionMethod !== METHOD_DEFLATE) {
      return { ok: false, kind: "invalid_gvrm", reason: `unsupported_entry_mode:${name}` };
    }
    if (
      entry.compressedSize === 0xffffffff ||
      entry.uncompressedSize === 0xffffffff ||
      entry.localHeaderOffset === 0xffffffff
    ) {
      return { ok: false, kind: "invalid_gvrm", reason: `unsupported_zip_structure:${name}` };
    }
    const required = isRequiredEntry(name);
    if (
      (required && entry.uncompressedSize === 0) ||
      (entry.compressionMethod === METHOD_STORE && entry.compressedSize !== entry.uncompressedSize) ||
      // A non-empty DEFLATE stream is never 0 bytes, and an empty one is at least 2 bytes.
      (entry.compressionMethod === METHOD_DEFLATE && entry.compressedSize < 2)
    ) {
      return { ok: false, kind: "invalid_gvrm", reason: `invalid_entry_size:${name}` };
    }
    const entryLimit = required
      ? limits.maxEntryUncompressedBytes[name]
      : limits.maxOtherEntryUncompressedBytes;
    if (entry.uncompressedSize > entryLimit) {
      return { ok: false, kind: "invalid_gvrm", reason: `uncompressed_entry_too_large:${name}` };
    }
    declaredTotal += entry.uncompressedSize;
    if (declaredTotal > limits.maxTotalUncompressedBytes) {
      return { ok: false, kind: "invalid_gvrm", reason: "uncompressed_total_too_large" };
    }
    if (entry.localHeaderOffset + LFH_FIXED_BYTES + entry.nameByteLength + entry.compressedSize > cdOffset) {
      return { ok: false, kind: "invalid_gvrm", reason: `entry_out_of_bounds:${name}` };
    }
  }

  // Entries must not overlap: walk them in file order and require each to end before the next begins.
  const ordered = [...entries].sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);
  const methods = new Set<"store" | "deflate">();
  let actualTotal = 0;

  try {
    for (let index = 0; index < ordered.length; index++) {
      const entry = ordered[index];
      const name = entry.fileName;
      const regionEnd = index + 1 < ordered.length ? ordered[index + 1].localHeaderOffset : cdOffset;
      const isDeflate = entry.compressionMethod === METHOD_DEFLATE;
      methods.add(isDeflate ? "deflate" : "store");

      const lfhRangeStart = entry.localHeaderOffset;
      const lfhRangeEnd = Math.min(
        regionEnd - 1,
        entry.localHeaderOffset + LFH_FIXED_BYTES + entry.nameByteLength + LFH_INITIAL_EXTRA_AND_PAYLOAD_BYTES - 1,
      );
      if (lfhRangeEnd < lfhRangeStart + LFH_FIXED_BYTES - 1) {
        return { ok: false, kind: "invalid_gvrm", reason: `entry_overlap:${name}` };
      }
      const lfhRead = await fetchRange(lfhRangeStart, lfhRangeEnd);
      if (lfhRead.totalSize !== expectedSize) {
        return { ok: false, kind: "size_mismatch", reason: "size_changed_during_validation" };
      }
      const lfh = lfhRead.bytes;
      if (lfh.length < LFH_FIXED_BYTES || readUint32LE(lfh, 0) !== LFH_SIGNATURE) {
        return { ok: false, kind: "invalid_gvrm", reason: `invalid_local_header:${name}` };
      }

      const localFlags = readUint16LE(lfh, 6);
      const localMethod = readUint16LE(lfh, 8);
      const localCrc = readUint32LE(lfh, 14);
      const localCompSize = readUint32LE(lfh, 18);
      const localUncompSize = readUint32LE(lfh, 22);
      const localNameLen = readUint16LE(lfh, 26);
      const localExtraLen = readUint16LE(lfh, 28);

      if (
        (localFlags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION | FLAG_MASKED_HEADERS)) !== 0 ||
        localMethod !== entry.compressionMethod ||
        (localFlags & FLAG_DATA_DESCRIPTOR) !== (entry.flags & FLAG_DATA_DESCRIPTOR) ||
        localNameLen !== entry.nameByteLength ||
        LFH_FIXED_BYTES + localNameLen > lfh.length
      ) {
        return { ok: false, kind: "invalid_gvrm", reason: `local_header_mismatch:${name}` };
      }

      const hasDescriptor = (localFlags & FLAG_DATA_DESCRIPTOR) !== 0;
      // Without a data descriptor, the local header must carry the same CRC and sizes as the Central Directory.
      if (
        !hasDescriptor &&
        (localCompSize !== entry.compressedSize || localUncompSize !== entry.uncompressedSize ||
          localCrc !== entry.crc32)
      ) {
        return { ok: false, kind: "invalid_gvrm", reason: `local_size_mismatch:${name}` };
      }

      let localFileName: string;
      try {
        localFileName = textDecoder.decode(lfh.subarray(LFH_FIXED_BYTES, LFH_FIXED_BYTES + localNameLen));
      } catch {
        return { ok: false, kind: "invalid_gvrm", reason: `local_name_invalid:${name}` };
      }
      if (localFileName !== name) {
        return { ok: false, kind: "invalid_gvrm", reason: `local_name_mismatch:${name}` };
      }

      const payloadRelOffset = LFH_FIXED_BYTES + localNameLen + localExtraLen;
      const payloadAbsOffset = entry.localHeaderOffset + payloadRelOffset;
      const payloadEnd = payloadAbsOffset + entry.compressedSize; // exclusive
      const minimumEnd = payloadEnd + (hasDescriptor ? DATA_DESCRIPTOR_MIN_BYTES : 0);
      if (minimumEnd > cdOffset) {
        return { ok: false, kind: "invalid_gvrm", reason: `payload_out_of_bounds:${name}` };
      }
      if (minimumEnd > regionEnd) {
        return { ok: false, kind: "invalid_gvrm", reason: `entry_overlap:${name}` };
      }

      let prefix: Uint8Array;
      if (isDeflate) {
        const { stream, totalSize } = await fetchStream(payloadAbsOffset, payloadEnd - 1);
        if (totalSize !== expectedSize) {
          await stream.cancel().catch(() => {});
          return { ok: false, kind: "size_mismatch", reason: "size_changed_during_validation" };
        }
        // The declared size is already within the limits, so it is the tightest real bound on the output.
        const inflated = await inflateAndMeasure(stream, entry.uncompressedSize);
        if (!inflated.ok) {
          return { ok: false, kind: "invalid_gvrm", reason: `${inflated.reason}:${name}` };
        }
        if (inflated.size !== entry.uncompressedSize) {
          return { ok: false, kind: "invalid_gvrm", reason: `inflated_size_mismatch:${name}` };
        }
        if (inflated.crc32 !== entry.crc32) {
          return { ok: false, kind: "invalid_gvrm", reason: `crc_mismatch:${name}` };
        }
        actualTotal += inflated.size;
        prefix = inflated.prefix;
      } else {
        actualTotal += entry.compressedSize;
        const neededPrefixLen = Math.min(entry.uncompressedSize, PAYLOAD_PREFIX_BYTES);
        if (!isRequiredEntry(name) || neededPrefixLen === 0) {
          prefix = new Uint8Array(0);
        } else if (payloadRelOffset + neededPrefixLen <= lfh.length) {
          prefix = lfh.subarray(payloadRelOffset, payloadRelOffset + neededPrefixLen);
        } else {
          const prefixRead = await fetchRange(payloadAbsOffset, payloadAbsOffset + neededPrefixLen - 1);
          if (prefixRead.totalSize !== expectedSize || prefixRead.bytes.length !== neededPrefixLen) {
            return { ok: false, kind: "invalid_gvrm", reason: `payload_prefix_read_failed:${name}` };
          }
          prefix = prefixRead.bytes;
        }
      }

      if (isRequiredEntry(name) && !validateEntryPayloadPrefix(name, prefix, entry.uncompressedSize)) {
        return { ok: false, kind: "invalid_gvrm", reason: `invalid_payload_header:${name}` };
      }

      if (hasDescriptor) {
        const descriptorEnd = Math.min(payloadEnd + DATA_DESCRIPTOR_MAX_BYTES, regionEnd) - 1;
        const descriptorRead = await fetchRange(payloadEnd, descriptorEnd);
        if (descriptorRead.totalSize !== expectedSize) {
          return { ok: false, kind: "size_mismatch", reason: "size_changed_during_validation" };
        }
        const d = descriptorRead.bytes;
        const signed = d.length >= DATA_DESCRIPTOR_MAX_BYTES && readUint32LE(d, 0) === DATA_DESCRIPTOR_SIGNATURE;
        const base = signed ? 4 : 0;
        if (
          d.length < base + DATA_DESCRIPTOR_MIN_BYTES ||
          readUint32LE(d, base) !== entry.crc32 ||
          readUint32LE(d, base + 4) !== entry.compressedSize ||
          readUint32LE(d, base + 8) !== entry.uncompressedSize
        ) {
          return { ok: false, kind: "invalid_gvrm", reason: `data_descriptor_mismatch:${name}` };
        }
      }
    }
  } catch (err) {
    const mapped = storageErrorToResult(err);
    if (mapped) return mapped;
    throw err;
  }

  if (actualTotal > limits.maxTotalUncompressedBytes) {
    return { ok: false, kind: "invalid_gvrm", reason: "uncompressed_total_too_large" };
  }

  return {
    ok: true,
    summary: {
      methods: [...methods].sort(),
      entryCount: entries.length,
      uncompressedBytes: actualTotal,
    },
  };
}
