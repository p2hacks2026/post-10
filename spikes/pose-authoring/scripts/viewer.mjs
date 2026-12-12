// 手で動かして確かめるビューアー（ブラウザで開く）。外部への通信はしない。
// 使い方: npm run viewer [-- --port 8787]  → 表示されたURLをChrome/Edgeで開く。終了は Ctrl+C
import { parseArgs } from '../src/common.mjs';
import { startServer } from '../server.mjs';
const args = parseArgs();
const { baseUrl } = await startServer(Number(args.port ?? 8787));
console.log(`\nビューアーを起動しました: ${baseUrl}/viewer.html\nChrome または Edge で開いてください（WSLの場合もWindows側のブラウザで開けます）。終了は Ctrl+C。\n`);
