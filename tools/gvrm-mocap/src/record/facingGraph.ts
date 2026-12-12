// 後ろ向き調査(段階 1)のグラフ: 手がかりを時間軸で縦に並べて描く。開発用。
import type { FacingCue } from '../solve/facing';

const TRACKS = ['体の向き ヨー(度)', '前のコマからの変化(度)', '顔 visibility / 顔を見つけたか', '手の左右(上 = 左手首・下 = 右手首)', 'つま先 − かかと z(m)'];

/** backRanges: 正解の後ろ向きの区間(秒)。赤く塗る */
export function drawFacingGraph(canvas: HTMLCanvasElement, cues: FacingCue[], backRanges: [number, number][], judged: [number, number][] = []) {
  const dpr = devicePixelRatio;
  const w = (canvas.width = canvas.clientWidth * dpr);
  const h = (canvas.height = canvas.clientHeight * dpr);
  const g = canvas.getContext('2d')!;
  g.clearRect(0, 0, w, h);
  if (cues.length === 0) return;
  const padL = 150 * dpr;
  const padB = 16 * dpr;
  const th = (h - padB) / TRACKS.length;
  const t1 = cues.at(-1)!.t || 1;
  const X = (t: number) => padL + (t / t1) * (w - padL - 4 * dpr);
  const font = `${11 * dpr}px sans-serif`;
  g.font = font;

  for (let i = 0; i < TRACKS.length; i++) {
    g.fillStyle = '#ffffff08';
    g.fillRect(padL, i * th + 1, w - padL, th - 2);
    g.fillStyle = '#9aa0ab';
    g.fillText(TRACKS[i], 4 * dpr, i * th + 14 * dpr, padL - 8 * dpr);
  }
  g.fillStyle = '#ff5a5a30';
  for (const [a, b] of backRanges) g.fillRect(X(a), 0, X(Math.min(b, t1)) - X(a), h - padB);

  // 判定した区間(青い帯。各段の上端)
  g.fillStyle = '#5ec8f2aa';
  for (const [a, b] of judged) g.fillRect(X(a), 0, X(Math.min(b, t1)) - X(a), 4 * dpr);

  // 時間軸(1 秒ごと。長いときは間引く)
  const step = t1 > 60 ? 10 : t1 > 20 ? 5 : 1;
  g.fillStyle = '#9aa0ab';
  for (let s = 0; s <= t1; s += step) g.fillText(`${s}s`, X(s) - 6 * dpr, h - 3 * dpr);

  const Y = (track: number, v: number, lo: number, hi: number) => (track + 1) * th - 3 * dpr - ((v - lo) / (hi - lo)) * (th - 6 * dpr);
  const guide = (track: number, v: number, lo: number, hi: number) => {
    g.strokeStyle = '#ffffff30';
    g.lineWidth = dpr;
    g.beginPath();
    g.moveTo(padL, Y(track, v, lo, hi));
    g.lineTo(w, Y(track, v, lo, hi));
    g.stroke();
  };
  /** values が null や、飛び(jump を超える差)のところで線を切る */
  const line = (track: number, vals: (number | null)[], lo: number, hi: number, color: string, jump = Infinity) => {
    g.strokeStyle = color;
    g.lineWidth = 1.5 * dpr;
    g.beginPath();
    let prev: number | null = null;
    vals.forEach((v, i) => {
      if (v === null) return void (prev = null);
      const x = X(cues[i].t);
      const y = Y(track, v, lo, hi);
      if (prev === null || Math.abs(v - prev) > jump) g.moveTo(x, y);
      else g.lineTo(x, y);
      prev = v;
    });
    g.stroke();
  };
  const ticks = (track: number, row: number, rows: number, states: (boolean | null)[], okColor: string, ngColor: string) => {
    const y0 = track * th + 4 * dpr + (row * (th - 8 * dpr)) / rows;
    const hh = (th - 8 * dpr) / rows - 2 * dpr;
    const dx = Math.max(1, (w - padL) / cues.length);
    states.forEach((s, i) => {
      if (s === null) return;
      g.fillStyle = s ? okColor : ngColor;
      g.fillRect(X(cues[i].t), y0, dx, hh);
    });
  };

  // 0: ヨー(±90° を点線)
  guide(0, 90, -180, 180);
  guide(0, 0, -180, 180);
  guide(0, -90, -180, 180);
  line(0, cues.map((c) => c.yaw), -180, 180, '#5ec8f2', 180);
  // 1: 変化(|変化| > 90° は赤い線)
  guide(1, 0, -180, 180);
  line(1, cues.map((c) => c.dYaw), -180, 180, '#e8b04b');
  g.strokeStyle = '#ff5a5a';
  g.lineWidth = 2 * dpr;
  for (const c of cues) {
    if (Math.abs(c.dYaw) <= 90) continue;
    g.beginPath();
    g.moveTo(X(c.t), th);
    g.lineTo(X(c.t), 2 * th);
    g.stroke();
  }
  // 2: 顔
  guide(2, 0.5, 0, 1);
  line(2, cues.map((c) => c.faceVis), 0, 1, '#7ee787');
  line(2, cues.map((c) => c.earVis), 0, 1, '#b39ddb');
  ticks(2, 0, 8, cues.map((c) => c.faceFound), '#7ee787', '#ff5a5a');
  // 3: 手(緑 = 正面と同じ: 左手首の手が 'Left'、右手首の手が 'Right'。赤 = 逆)
  ticks(3, 0, 2, cues.map((c) => (c.handedL === null ? null : c.handedL === 'Left')), '#7ee787', '#ff5a5a');
  ticks(3, 1, 2, cues.map((c) => (c.handedR === null ? null : c.handedR === 'Right')), '#7ee787', '#ff5a5a');
  // 4: つま先 − かかと(正 = つま先が奥)
  guide(4, 0, -0.2, 0.2);
  line(4, cues.map((c) => c.toeHeelL), -0.2, 0.2, '#5ec8f2');
  line(4, cues.map((c) => c.toeHeelR), -0.2, 0.2, '#e8b04b');
}
