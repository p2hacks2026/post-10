// ポーズ定義JSON（納品データ）を検査する。DBの制約と同じ規則で、登録前に誤りを見つける。
// 使い方: npm run validate -- <ポーズ定義JSON> [--rows]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, readJson, fail, backgroundUrl } from '../src/common.mjs';
import { validateManifest } from '../src/manifest.mjs';

const args = parseArgs();
const file = args._[0];
if (!file) fail('検査するファイルを指定してください（例: npm run validate -- local-data/delivery-draft/pose-manifest.json）');
const mfile = path.resolve(file);
const m = readJson(mfile);
const v = validateManifest(m, (f) => JSON.parse(fs.readFileSync(path.resolve(path.dirname(mfile), f), 'utf8')));
const missingBg = [...new Set(v.rows.map((r) => r.display_settings.backgroundId))].filter((id) => id && id !== 'bg_dev_gradient' && !backgroundUrl(id));

console.log(`\nポーズ ${m.poses?.length ?? 0}件 / シチュエーション ${m.scenarios?.length ?? 0}件（登録される行 ${v.rows.length}件、うち配信対象 ${v.rows.filter((r) => r.is_active).length}件）`);
const perPose = {};
for (const r of v.rows) (perPose[r.display_settings.poseId] ??= []).push(`${r.pose_id}${r.window_start ? `（${r.window_start}〜${r.window_end}）` : '（終日）'}`);
for (const [p, list] of Object.entries(perPose)) console.log(`  ${p}: ${list.join('、')}`);
if (missingBg.length) v.warnings.push(`背景画像が local-data/backgrounds/ にない: ${missingBg.join(', ')}（納品までに用意する）`);
if (v.warnings.length) console.log(`\n注意 ${v.warnings.length}件:\n- ${v.warnings.join('\n- ')}`);
if (v.errors.length) { console.log(`\nエラー ${v.errors.length}件:\n- ${v.errors.join('\n- ')}\n`); process.exit(1); }
if (args.rows) console.log('\n登録される行（pose_versions。display_settings は省略）:\n' + JSON.stringify(v.rows.map(({ display_settings, ...r }) => r), null, 2));
console.log('\n合格: DBの制約に合う形です。\n');
