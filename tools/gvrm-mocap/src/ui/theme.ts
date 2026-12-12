// 配色プリセット(5色)とダーク/ライト。CSS 変数を書き換え、選んだものは localStorage に残す

export const PRESETS = [
  { name: 'ピンクサンド', c: ['#1381A2', '#8999A8', '#D7AEB2', '#FF9B99', '#FF6E83'] },
  { name: 'ネオンレイヴ', c: ['#3D5AFE', '#6E6E78', '#B03DFE', '#FFE600', '#FF1E56'] },
  { name: 'ディザ', c: ['#5B3FD9', '#7C7AA0', '#9FE9FF', '#33B7B0', '#C6F7EC'] },
  { name: 'テキスタイル', c: ['#8C2A1C', '#8C6A5A', '#F2E3C6', '#E8B04B', '#C8492B'] },
  { name: 'ミントソーダ', c: ['#0F9D8A', '#7FA7A3', '#BFE3D0', '#FFD36E', '#FF7A59'] },
] as const;

type Mode = 'dark' | 'light';
const KEY_PRESET = 'gvrm-mocap.themePreset';
const KEY_MODE = 'gvrm-mocap.themeMode';

/** CSS 変数の色を、canvas の fillStyle に渡せる計算済みの色にする(color-mix のままでは渡せないため) */
export function cssColor(name: string): string {
  const probe = document.createElement('i');
  probe.style.color = `var(${name})`;
  probe.hidden = true;
  document.body.append(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  return c;
}

/** 色を重ねて塗った結果の #rrggbb(three.js は oklab・半透明の色を読めないため、canvas で sRGB にする) */
function painted(...colors: string[]): string {
  const g = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  g.canvas.width = g.canvas.height = 1;
  for (const c of colors) {
    g.fillStyle = c;
    g.fillRect(0, 0, 1, 1);
  }
  const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
  return `#${[r, gr, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export interface Backdrop {
  /** ビューポートの背景(--vbg にテーマ色のぼかしとノイズ)。テーマを変えたときだけ作る */
  canvas: HTMLCanvasElement;
  grid: string;
  gridCenter: string;
}

function makeBackdrop(): Backdrop {
  const vbg = cssColor('--vbg');
  const grid = cssColor('--grid');
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = vbg;
  g.fillRect(0, 0, size, size);
  const light = document.documentElement.dataset.theme === 'light';
  for (const [name, x, y, r, a] of [['--c1', 0.15, 0.95, 0.8, 0.16], ['--c5', 0.9, 0.1, 0.7, 0.1], ['--c3', 0.55, 0.5, 0.6, 0.06]] as const) {
    const grad = g.createRadialGradient(x * size, y * size, 0, x * size, y * size, r * size);
    g.globalAlpha = light ? a * 0.6 : a;
    grad.addColorStop(0, cssColor(name));
    grad.addColorStop(1, 'transparent');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
  }
  g.globalAlpha = 1;
  const img = g.getImageData(0, 0, size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 7;
    img.data[i] += n;
    img.data[i + 1] += n;
    img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  return { canvas, grid: painted(vbg, grid), gridCenter: painted(vbg, grid, grid) };
}

/** なぜ: 配色とダーク/ライトを選べるようにし、ビューポート(three.js)とタイムライン(canvas)も同じ色で描き直すため */
export function initTheme(presetBox: HTMLElement, modeButton: HTMLButtonElement, onChange: (b: Backdrop) => void) {
  const root = document.documentElement;
  let preset = Math.max(0, PRESETS.findIndex((p) => p.name === localStorage.getItem(KEY_PRESET)));
  let mode: Mode = localStorage.getItem(KEY_MODE) === 'light' ? 'light' : 'dark';
  const buttons = PRESETS.map((p, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pz';
    b.title = p.name;
    b.setAttribute('aria-label', `配色: ${p.name}`);
    for (const c of p.c) {
      const dot = document.createElement('i');
      dot.style.background = c;
      b.append(dot);
    }
    b.addEventListener('click', () => {
      preset = i;
      apply();
    });
    return b;
  });
  presetBox.replaceChildren(...buttons);
  modeButton.addEventListener('click', () => {
    mode = mode === 'dark' ? 'light' : 'dark';
    apply();
  });

  function apply() {
    PRESETS[preset].c.forEach((c, i) => root.style.setProperty(`--c${i + 1}`, c));
    root.dataset.theme = mode;
    buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === preset)));
    modeButton.textContent = mode === 'dark' ? '◐' : '◑';
    modeButton.title = mode === 'dark' ? 'ライトにする' : 'ダークにする';
    modeButton.setAttribute('aria-label', modeButton.title);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', cssColor('--panel'));
    localStorage.setItem(KEY_PRESET, PRESETS[preset].name);
    localStorage.setItem(KEY_MODE, mode);
    onChange(makeBackdrop());
  }
  apply();
}
