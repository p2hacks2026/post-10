// 納品物を作る: 検査 → 描画検証 → 納品フォルダとzip。
// 使い方:
//   npm run pack -- <ポーズ定義JSON> [--name pose-delivery_20261213]   … 正式納品（内容の異なる分身2人分での検証が必要）
//   npm run pack -- <ポーズ定義JSON> --provisional                    … 仮納品（分身1人分から可。納品書に検証不足と明記）
// 出力: local-data/delivery/<名前>/ と <名前>.zip（git管理外。Git以外の方法でBE担当へ渡す）
//   既存の納品物は消さない。同じ名前があれば _2, _3 … を付ける。途中で失敗しても前回の納品物はそのまま残る。
import path from 'node:path';
import { parseArgs, fail, listFiles, DATA_DIR, WORK_DIR, rel } from '../src/common.mjs';
import { buildDelivery } from '../src/pack-core.mjs';
import { runChecks } from './check.mjs';

const args = parseArgs();
const file = args._[0];
if (!file) fail('ポーズ定義JSONを指定してください（例: npm run pack -- local-data/delivery-draft/pose-manifest.json）');
const provisional = Boolean(args.provisional);
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }).replaceAll('-', '');
const name = typeof args.name === 'string' ? args.name : `${provisional ? 'pose-delivery-provisional' : 'pose-delivery'}_${today}`;

try {
  const r = await buildDelivery({
    manifestFile: file, dataDir: DATA_DIR, workDir: WORK_DIR, name, provisional,
    gvrmFiles: listFiles('gvrm', ['.gvrm']).map((g) => path.join(DATA_DIR, 'gvrm', g)),
    runChecks: (targets, opts) => runChecks(targets, { ...opts, outRoot: path.join(WORK_DIR, 'checks') }),
    log: (m) => console.log(m),
  });
  console.log(`\n完了（${r.mode.label}、分身 ${r.avatarsVerified}人分で検証）: ${rel(r.dir)}/ と ${rel(r.zip)}`);
  console.log(`  納品書: ${rel(path.join(r.dir, 'DELIVERY.md'))}`);
  if (r.mode.mode === 'provisional') console.log('  注意: 仮納品です。正式納品には、内容の異なる分身2人分での検証が必要です。');
  if (r.duplicates.length) console.log(`  注意: 同じ内容のGVRMがありました（${r.duplicates.map((d) => `${d.name}=${d.sameAs}`).join(', ')}）`);
  if (r.bgMissing.length) console.log(`  注意: 背景画像が未同梱: ${r.bgMissing.join(', ')}`);
  if (r.summary.clipped) console.log('  注意: 見切れ・写っていない画像があります。DELIVERY.md を確認してください。');
  console.log('  zip をBE担当へ渡してください（Gitには入れない）。');
} catch (err) {
  fail(`${err.message}\n（前回までの納品物は変更していません）`);
}
