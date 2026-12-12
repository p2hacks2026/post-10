import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = await realpath(fileURLToPath(new URL('.', import.meta.url)));
const host = '127.0.0.1';
const port = 8080;
const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4'
};

const server = createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  try {
    const url = new URL(request.url, `http://${host}:${port}`);
    if (url.pathname === '/') {
      response.writeHead(302, { Location: `/mobile-create.html${url.search}` }).end();
      return;
    }

    const pathname = decodeURIComponent(url.pathname).replaceAll('\\', '/');
    if (pathname.split('/').some((part) => part.startsWith('.'))) {
      response.writeHead(404).end();
      return;
    }

    const file = await realpath(resolve(root, `.${pathname}`));
    const localPath = relative(root, file);
    if (isAbsolute(localPath) || localPath.split(sep).some((part) => part.startsWith('.'))) {
      response.writeHead(404).end();
      return;
    }
    const info = await stat(file);
    if (!info.isFile()) {
      response.writeHead(404).end();
      return;
    }

    response.writeHead(200, {
      'Content-Type': mimeTypes[extname(file)] ?? 'application/octet-stream',
      'Content-Length': info.size
    });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }

    const stream = createReadStream(file);
    response.on('close', () => stream.destroy());
    stream.on('error', () => response.destroy());
    stream.pipe(response);
  } catch {
    response.writeHead(404).end();
  }
});

server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE'
    ? 'ポート 8080 を使用中のサーバーを停止してから、もう一度実行してください。'
    : error.message);
  process.exitCode = 1;
});
server.listen(port, host, () => {
  console.log(`GVRM 生成ページ http://${host}:${port}/mobile-create.html`);
  console.log(`GVRM ビューア http://${host}:${port}/mobile-viewer.html`);
});
