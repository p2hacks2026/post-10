// 納品物を作る: 検査 → 2人分の描画検証 → 納品フォルダとzip。
// 使い方: npm run pack -- <ポーズ定義JSON> [--name delivery_20261213]
// 出力: local-data/delivery/<name>/ と local-data/delivery/<name>.zip（git管理外。Git以外の方法でBE担当へ渡す）
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { parseArgs, readJson, writeJson, fail, backgroundUrl, DATA_DIR, WORK_DIR, TOOL_DIR, rel } from '../src/common.mjs';
import { validateManifest } from '../src/manifest.mjs';
import { runChecks, summarize } from './check.mjs';

const args = parseArgs();
const file = args._[0];
if (!file) fail('ポーズ定義JSONを指定してください（例: npm run pack -- local-data/delivery-draft/pose-manifest.json）');
const mfile = path.resolve(file);
const mdir = path.dirname(mfile);
const m = readJson(mfile);
const v = validateManifest(m, (f) => JSON.parse(fs.readFileSync(path.resolve(mdir, f), 'utf8')));
if (v.errors.length) fail(`エラーがあるため納品物を作れません。\n- ${v.errors.join('\n- ')}`);

const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }).replaceAll('-', '');
const name = typeof args.name === 'string' ? args.name : `pose-delivery_${today}`;
if (!/^[A-Za-z0-9_.-]+$/.test(name)) fail('--name は英数字・_・-・. だけ');
const out = path.join(DATA_DIR, 'delivery', name);
fs.rmSync(out, { recursive: true, force: true });

// 1) 静止ポーズ（DBに入る形にそろえたもの）と抽出元の記録
const manifest = JSON.parse(JSON.stringify(m));
const poseById = new Map(v.rows.map((r) => [r.display_settings.poseId, r.display_settings.staticPose]));
for (const p of manifest.poses) {
  writeJson(path.join(out, 'poses', `${p.poseId}.json`), poseById.get(p.poseId));
  p.staticPoseFile = `poses/${p.poseId}.json`;
  const src = path.join(WORK_DIR, 'poses', `${p.poseId}.source.json`);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(out, 'poses', `${p.poseId}.source.json`));
}
writeJson(path.join(out, 'pose-manifest.json'), manifest);

// 2) 背景画像
const bgIds = [...new Set(v.rows.map((r) => r.display_settings.backgroundId))];
const bgMissing = [];
for (const id of bgIds) {
  const u = backgroundUrl(id);
  if (!u) { if (id !== 'bg_dev_gradient') bgMissing.push(id); continue; }
  const srcFile = path.join(DATA_DIR, decodeURIComponent(u.slice('/data/'.length)));
  fs.mkdirSync(path.join(out, 'backgrounds'), { recursive: true });
  fs.copyFileSync(srcFile, path.join(out, 'backgrounds', path.basename(srcFile)));
}

// 3) 2人分の描画検証とプレビュー画像
console.log(`描画検証: シチュエーション ${v.rows.length}件`);
const targets = v.rows.map((r) => ({ id: `${r.pose_id}_r${r.revision}`, poseId: r.display_settings.poseId, backgroundId: r.display_settings.backgroundId, camera: r.display_settings.camera, staticPose: r.display_settings.staticPose }));
const results = await runChecks(targets, { outRoot: path.join(WORK_DIR, 'checks') });
fs.mkdirSync(path.join(out, 'previews'), { recursive: true });
for (const r of results) {
  for (const a of r.avatars) fs.copyFileSync(path.join(TOOL_DIR, a.preview), path.join(out, 'previews', `${r.id}__${a.gvrm.replace(/\.gvrm$/i, '')}.png`));
  fs.copyFileSync(path.join(TOOL_DIR, r.sheet), path.join(out, 'previews', `${r.id}__sheet.png`));
}
writeJson(path.join(out, 'check-results.json'), results);
const s = summarize(results.map((r) => ({ ...r, sheet: `previews/${r.id}__sheet.png` })));

// 4) デザイナーのメモ（任意）と納品書
const notes = path.join(mdir, 'notes.md');
if (fs.existsSync(notes)) fs.copyFileSync(notes, path.join(out, 'notes.md'));
const rows = v.rows.map((r) => `| ${r.pose_id} | ${r.revision} | ${r.display_settings.poseId} | ${r.display_settings.backgroundId} | ${r.camera_id} | ${r.window_start ? `${r.window_start}〜${r.window_end}` : '終日'} | ${r.is_active ? '対象' : '対象外'} | ${[...r.draft_body.trim()].length} |`);
const report = [`# ポーズ納品書 ${name}`, '', `作成: ${new Date().toISOString()}（pose-authoring の npm run pack）`, '',
  '## 内容', '', `- ポーズ（素材） ${manifest.poses.length}件、シチュエーション ${v.rows.length}件（配信対象 ${v.rows.filter((r) => r.is_active).length}件）`,
  `- 形式: contracts/pose-render.md の「ポーズ定義JSON」（pose-manifest.json）。静止ポーズは poses/<poseId>.json（DBに入る形に正規化済み）`,
  `- 背景: ${bgIds.join(', ')}（bg_dev_gradient はアプリ既定のグラデーションで画像なし）${bgMissing.length ? `（未同梱: ${bgMissing.join(', ')}）` : ''}`, '',
  '| scenarioId | 版 | poseId | 背景 | カメラ | 時間帯 | 配信 | 原案の字数 |', '| --- | --- | --- | --- | --- | --- | --- | --- |', ...rows, '',
  '## 検査', '', '- `npm run validate` 相当の検査に合格（DBの制約と同じ規則）', ...v.warnings.map((w) => `- 注意: ${w}`), '',
  '## 描画検証（2人分の分身）', '', s.table, '',
  s.clipped ? '- **見切れ・写っていない画像がある**（要確認）' : '- すべての分身で全身が写真面に収まっている',
  s.parityNg ? '- 「本番方式との一致度」が低いものは、FEの静止ポーズ適用（renderStill.ts）にVRM 0.0の分身向けの符号反転（回転の x・z）がないため（既知の課題。素材側の問題ではない）' : '- 本番方式の描画とも一致',
  '', '## 取り扱い', '', '- previews/ には分身（個人の素材）の画像が含まれる。リポジトリ・公開URL・SNSに載せない。',
  '- 利用条件の確認が済むまで、静止ポーズJSONと生成したSQLをリポジトリに入れない（contracts/pose-render.md）。', ''];
fs.writeFileSync(path.join(out, 'DELIVERY.md'), report.join('\n'));

// 5) zip
const zip = new JSZip();
const addDir = (dir, prefix) => { for (const f of fs.readdirSync(dir)) { const p = path.join(dir, f); if (fs.statSync(p).isDirectory()) addDir(p, `${prefix}${f}/`); else zip.file(`${prefix}${f}`, fs.readFileSync(p)); } };
addDir(out, `${name}/`);
const zipFile = path.join(DATA_DIR, 'delivery', `${name}.zip`);
fs.writeFileSync(zipFile, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
console.log(`\n完了: ${rel(out)}/ と ${rel(zipFile)}（${(fs.statSync(zipFile).size / 1024 / 1024).toFixed(1)} MB）`);
console.log(`  納品書: ${rel(path.join(out, 'DELIVERY.md'))}`);
if (bgMissing.length) console.log(`  注意: 背景画像が未同梱: ${bgMissing.join(', ')}`);
if (s.clipped) console.log('  注意: 見切れ・写っていない画像があります。DELIVERY.md を確認してください。');
console.log('  zip をBE担当へ渡してください（Gitには入れない）。');
