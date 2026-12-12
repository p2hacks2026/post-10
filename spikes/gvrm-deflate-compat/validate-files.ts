// Runs the BE validator on local .gvrm files and prints, per file: result, Range/stream reads, wall time,
// process CPU time (user+system, all threads: an upper bound for the isolate's CPU time) and JS heap growth.
import process from "node:process";
import {
  GvrmStorageFetchError,
  type RangeFetcher,
  type StreamFetcher,
  validateGvrmArchive,
} from "../../supabase/functions/otuge-api/gvrm-validator.ts";

for (const path of Deno.args) {
  const file = await Deno.open(path);
  const size = (await file.stat()).size;
  const s = { rangeReq: 0, rangeBytes: 0, streamReq: 0, streamBytes: 0 };
  const readAt = async (start: number, len: number) => {
    const b = new Uint8Array(len);
    await file.seek(start, Deno.SeekMode.Start);
    let o = 0;
    while (o < len) {
      const n = await file.read(b.subarray(o));
      if (!n) break;
      o += n;
    }
    return b.subarray(0, o);
  };
  const range: RangeFetcher = async (start, end) => {
    if (start >= size) throw new GvrmStorageFetchError("range_unsatisfiable", "range_unsatisfiable");
    const b = await readAt(start, Math.min(end, size - 1) - start + 1);
    s.rangeReq++;
    s.rangeBytes += b.length;
    return { bytes: b, start, end: start + b.length - 1, totalSize: size };
  };
  const stream: StreamFetcher = (start, end) => {
    s.streamReq++;
    let pos = start;
    return Promise.resolve({
      totalSize: size,
      stream: new ReadableStream<Uint8Array>({
        async pull(c) {
          if (pos > end) return c.close();
          const b = await readAt(pos, Math.min(65536, end - pos + 1));
          pos += b.length;
          s.streamBytes += b.length;
          c.enqueue(b);
        },
      }),
    });
  };
  const heap0 = Deno.memoryUsage().heapUsed;
  let heapPeak = heap0;
  const timer = setInterval(() => heapPeak = Math.max(heapPeak, Deno.memoryUsage().heapUsed), 2);
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  const r = await validateGvrmArchive(size, range, { fetchStream: stream });
  const ms = performance.now() - t0;
  const cpu = process.cpuUsage(cpu0);
  clearInterval(timer);
  heapPeak = Math.max(heapPeak, Deno.memoryUsage().heapUsed);
  file.close();
  console.log(JSON.stringify({
    file: path.split("/").pop(),
    size,
    result: r.ok ? r.summary : r,
    wallMs: Math.round(ms),
    cpuMs: Math.round((cpu.user + cpu.system) / 1000),
    heapGrowthMiB: +((heapPeak - heap0) / 1048576).toFixed(1),
    ...s,
  }));
}
