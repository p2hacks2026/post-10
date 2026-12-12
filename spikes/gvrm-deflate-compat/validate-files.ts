import { validateGvrmArchive, GvrmStorageFetchError, type RangeFetcher, type StreamFetcher } from "../../supabase/functions/otuge-api/gvrm-validator.ts";
for (const path of Deno.args) {
  const file = await Deno.open(path);
  const size = (await file.stat()).size;
  const s = { rangeReq: 0, rangeBytes: 0, streamReq: 0, streamBytes: 0 };
  const readAt = async (start: number, len: number) => { const b = new Uint8Array(len); await file.seek(start, Deno.SeekMode.Start); let o = 0; while (o < len) { const n = await file.read(b.subarray(o)); if (!n) break; o += n; } return b.subarray(0, o); };
  const range: RangeFetcher = async (start, end) => { if (start >= size) throw new GvrmStorageFetchError("range_unsatisfiable", "x"); const b = await readAt(start, Math.min(end, size - 1) - start + 1); s.rangeReq++; s.rangeBytes += b.length; return { bytes: b, start, end: start + b.length - 1, totalSize: size }; };
  const stream: StreamFetcher = async (start, end) => { s.streamReq++; let pos = start; return { totalSize: size, stream: new ReadableStream({ async pull(c) { if (pos > end) { c.close(); return; } const b = await readAt(pos, Math.min(65536, end - pos + 1)); pos += b.length; s.streamBytes += b.length; c.enqueue(b); } }) }; };
  const rss0 = Deno.memoryUsage().rss; let peak = rss0;
  const timer = setInterval(() => { peak = Math.max(peak, Deno.memoryUsage().rss); }, 5);
  const t0 = performance.now();
  const r = await validateGvrmArchive(size, range, { fetchStream: stream });
  const ms = performance.now() - t0;
  clearInterval(timer); peak = Math.max(peak, Deno.memoryUsage().rss);
  file.close();
  console.log(JSON.stringify({ file: path.split("/").pop(), size, result: r.ok ? r.summary : r, ms: Math.round(ms), ...s, rssDeltaMiB: +((peak - rss0) / 1048576).toFixed(1) }));
}
