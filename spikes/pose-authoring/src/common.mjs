// スクリプト共通の処理：引数・パス・ブラウザ起動・PNG保存。
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer, DATA_DIR, TOOL_DIR, VENDOR_DIR } from '../server.mjs';

export { DATA_DIR, TOOL_DIR, VENDOR_DIR };
export const WORK_DIR = path.join(DATA_DIR, 'work');
export const ID_RE = /^[a-z0-9_]{1,64}$/;

export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[key] = true; else { out[key] = next; i++; }
    } else out._.push(a);
  }
  return out;
}

export function fail(message) {
  console.error(`\n[エラー] ${message}\n`);
  process.exit(1);
}

export function slug(name) {
  return path.basename(name, path.extname(name)).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'fbx';
}

export function listFiles(sub, exts) {
  const dir = path.join(DATA_DIR, sub);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => exts.includes(path.extname(f).toLowerCase())).sort();
}

export function requireFbx(name) {
  if (!name || name === true) fail('--fbx <ファイル名> を指定してください（local-data/fbx/ に置いたファイル名）。');
  const file = path.join(DATA_DIR, 'fbx', name);
  if (!fs.existsSync(file)) fail(`local-data/fbx/${name} がありません。置いたファイル名を確認してください。候補: ${listFiles('fbx', ['.fbx']).join(', ') || '(なし)'}`);
  return { name, url: `/data/fbx/${encodeURIComponent(name)}`, file };
}

/** 作業用（カメラ決め・候補の一覧）に使う分身。--gvrm 指定、なければ local-data/gvrm/ の最初の1つ。 */
export function referenceGvrm(name) {
  const all = listFiles('gvrm', ['.gvrm']);
  if (!all.length) fail('local-data/gvrm/ に .gvrm がありません。SETUP.md の「素材の配置」を見てください。');
  const pick = name && name !== true ? name : all[0];
  if (!all.includes(pick)) fail(`local-data/gvrm/${pick} がありません。候補: ${all.join(', ')}`);
  return { name: pick, url: `/data/gvrm/${encodeURIComponent(pick)}` };
}
export function allGvrms() {
  const all = listFiles('gvrm', ['.gvrm']);
  if (!all.length) fail('local-data/gvrm/ に .gvrm がありません。');
  return all.map((n) => ({ name: n, url: `/data/gvrm/${encodeURIComponent(n)}` }));
}

export function backgroundUrl(backgroundId) {
  for (const ext of ['.png', '.jpg', '.jpeg', '.webp']) {
    const f = path.join(DATA_DIR, 'backgrounds', backgroundId + ext);
    if (fs.existsSync(f)) return `/data/backgrounds/${backgroundId}${ext}`;
  }
  return null;
}

export function toDataUrl(file) { return path.relative(DATA_DIR, file).split(path.sep).map(encodeURIComponent).join('/'); }
export function dataUrlOf(file) { return '/data/' + toDataUrl(file); }

export function savePng(dataUrl, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, Buffer.from(dataUrl.split(',')[1], 'base64'));
  return dest;
}
export function writeJson(dest, value) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, JSON.stringify(value, null, 2) + '\n');
  return dest;
}
export function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { fail(`${file} を読めません: ${e.message}`); }
}
export const rel = (f) => path.relative(TOOL_DIR, f);

/** ローカルサーバーとヘッドレスブラウザを起動して lab.html を開く。外部への通信はすべて遮断して記録する。 */
export async function openLab({ viewport = { width: 800, height: 1000 } } = {}) {
  const { server, baseUrl } = await startServer(0);
  const launchOpts = { headless: true,
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader',
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] };
  if (process.env.OTUGE_CHROME_PATH) launchOpts.executablePath = process.env.OTUGE_CHROME_PATH;
  let browser;
  try { browser = await chromium.launch(launchOpts); } catch (e) {
    server.close();
    fail(`ブラウザを起動できません。最初に一度 \`npm run setup:browser\` を実行してください。\n詳細: ${String(e.message).split('\n')[0]}`);
  }
  const page = await (await browser.newContext({ viewport })).newPage();
  const external = [], errors = [];
  page.on('request', (r) => { const u = r.url(); if (!u.startsWith(baseUrl) && !u.startsWith('blob:') && !u.startsWith('data:')) external.push(u); });
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${baseUrl}/lab.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => Boolean(window.__lab), null, { timeout: 60000 });
  const call = (fn, arg) => page.evaluate(({ fn, arg }) => window.__lab[fn](arg), { fn, arg });
  const close = async () => { await browser.close(); server.close(); };
  // 本番方式の描画（renderApp）の後片付けを待たずにメモリを解放するため、ページを読み込み直す
  const reload = async () => { await page.reload({ waitUntil: 'load' }); await page.waitForFunction(() => Boolean(window.__lab), null, { timeout: 60000 }); };
  return { page, call, close, reload, external, errors, baseUrl };
}

export function timeTag(t) { return String(Math.round(t * 1000)).padStart(6, '0'); }
