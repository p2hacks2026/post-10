// MediaPipe の WebAssembly を public/ にコピーする(npm install のあとに自動で実行される)。
// CDN に頼らず、手元のサーバーから読み込めるようにするため。
import { cpSync, existsSync, mkdirSync } from 'node:fs';

const from = 'node_modules/@mediapipe/tasks-vision/wasm';
const to = 'public/mediapipe/wasm';
if (!existsSync(from)) {
  console.warn(`[copy-mediapipe] ${from} がありません。npm install を先に実行してください`);
  process.exit(0);
}
mkdirSync(to, { recursive: true });
cpSync(from, to, { recursive: true });
console.log(`[copy-mediapipe] ${from} → ${to}`);
