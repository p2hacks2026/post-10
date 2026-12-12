/**
 * なぜ: タイムラインのレイヤーに「データがあるコマの区間」を帯で描くため。
 * has(i) が続く間を 1 つの区間にし、コマの間隔が中央値の gapFactor 倍より空いたところ(人物が映らず抜けたコマ)でも区切る。
 * 区間は [最初のコマの時刻, 最後のコマの時刻]
 */
export function spans(times: number[], has: (i: number) => boolean, gapFactor = 1.5): [number, number][] {
  const dts = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
  const gap = (dts.length ? dts[Math.floor(dts.length / 2)] : Infinity) * gapFactor;
  const out: [number, number][] = [];
  times.forEach((t, i) => {
    if (!has(i)) return;
    const last = out.at(-1);
    if (last && has(i - 1) && t - times[i - 1] <= gap) last[1] = t;
    else out.push([t, t]);
  });
  return out;
}
