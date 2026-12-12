// ローカル専用の静的サーバー（既定は 127.0.0.1 のみで待ち受け）。外部への通信はしない。
//  /                 -> lab.html（描画ページ）
//  /node_modules/... -> このフォルダの node_modules（three・three-vrm・jszip）
//  /vendor/...       -> リポジトリの frontend/src/avatar/vendor/gaussian-vrm（本番と同じGVRM読み込みコード。読み取りのみ）
//  /data/...         -> local-data/（FBX・GVRM・背景・作業結果。git管理外）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(TOOL_DIR, '..', '..');
export const VENDOR_DIR = path.join(REPO_ROOT, 'frontend', 'src', 'avatar', 'vendor', 'gaussian-vrm');
export const DATA_DIR = path.resolve(process.env.OTUGE_POSE_DATA_DIR || path.join(TOOL_DIR, 'local-data'));

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.wasm': 'application/wasm',
};
const CSP = "default-src 'self' blob: data:; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' blob: data:; worker-src 'self' blob:;";

function inside(base, rel) {
  const full = path.resolve(base, '.' + path.sep + rel);
  return full === base || full.startsWith(base + path.sep) ? full : null;
}

export function createServer() {
  return http.createServer((req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
      if (pathname === '/api/list') {
        const ls = (sub, exts) => { const d = path.join(DATA_DIR, sub); return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => exts.includes(path.extname(f).toLowerCase())).sort() : []; };
        const body = JSON.stringify({ fbx: ls('fbx', ['.fbx']), gvrm: ls('gvrm', ['.gvrm']), poses: ls(path.join('work', 'poses'), ['.json']).filter((f) => !f.endsWith('.source.json')) });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(body);
        return;
      }
      let file = null;
      if (pathname === '/' || pathname === '/lab.html') file = path.join(TOOL_DIR, 'lab.html');
      else if (pathname === '/viewer.html') file = path.join(TOOL_DIR, 'viewer.html');
      else if (pathname.startsWith('/src/')) file = inside(path.join(TOOL_DIR, 'src'), pathname.slice(5));
      else if (pathname.startsWith('/node_modules/')) file = inside(path.join(TOOL_DIR, 'node_modules'), pathname.slice(14));
      else if (pathname.startsWith('/vendor/')) file = inside(VENDOR_DIR, pathname.slice(8));
      else if (pathname.startsWith('/data/')) file = inside(DATA_DIR, pathname.slice(6));
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      const ext = path.extname(file).toLowerCase();
      const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': fs.statSync(file).size, 'Cache-Control': 'no-store' };
      if (ext === '.html') headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      fs.createReadStream(file).pipe(res);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(String(err?.message || err));
    }
  });
}

export async function startServer(port = 0, host = '127.0.0.1') {
  const server = createServer();
  await new Promise((resolve) => server.listen(port, host, resolve));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}
