// 手で動かして確かめるビューアー（ブラウザで開く）。外部への通信はしない。
// 使い方: npm run viewer [-- --port 8787] [-- --host 0.0.0.0（WSLでWindowsのブラウザから開けない場合だけ）]  → 表示されたURLをChrome/Edgeで開く。終了は Ctrl+C
import { parseArgs } from '../src/common.mjs';
import { startServer } from '../server.mjs';
const args = parseArgs();
const host = typeof args.host === 'string' ? args.host : '127.0.0.1';
if (host !== '127.0.0.1') console.log('注意: 127.0.0.1 以外で待ち受けています。作業が終わったらすぐ Ctrl+C で止めてください（分身のファイルを配信しているため）。');
const { baseUrl } = await startServer(Number(args.port ?? 8787), host);
console.log(`\nビューアーを起動しました: ${baseUrl}/viewer.html\nChrome または Edge で開いてください（WSLの場合もWindows側のブラウザで開けます）。終了は Ctrl+C。\n`);
