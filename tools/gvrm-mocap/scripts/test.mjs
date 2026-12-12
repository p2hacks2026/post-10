// npm test から vitest を起動する。Windows で作業フォルダのドライブ文字が小文字(c:\、VS Code から開いたときなど)だと、
// vitest のワーカーは file:///c:/… から、テストファイルの import 'vitest' は Vite が大文字にした file:///C:/… から読まれ、
// 同じ vitest が別のモジュールとして 2 回読み込まれる。テストファイル側には実行中のテストの情報がないので、
// すべての describe が「Cannot read properties of undefined (reading 'config')」で落ちる。
// ドライブ文字を大文字にそろえてから起動して、両方を同じ URL にする。
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const cwd = process.cwd().replace(/^[a-z](?=:)/, (d) => d.toUpperCase());
const r = spawnSync(process.execPath, [join(cwd, 'node_modules', 'vitest', 'vitest.mjs'), 'run', ...process.argv.slice(2)], { cwd, stdio: 'inherit' });
process.exit(r.status ?? 1);
