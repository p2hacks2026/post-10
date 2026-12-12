#!/usr/bin/env node
// 納品物の pose-manifest.json から、public.pose_versions に登録するSQLを作る（DBには接続しない）。
//
// 使い方（リポジトリ直下で）:
//   node scripts/poses/build-pose-sql.mjs --manifest <納品フォルダ>/pose-manifest.json --out <出力先>/register-poses.sql
// オプション:
//   --allow-provisional            仮納品・検証記録なしの納品物も受け付ける（すべて配信対象外で登録）
//   --known-backgrounds a,b        FEに組み込み済みの背景ID（納品物に画像が無くても不足としない）
//   --force                        出力先のファイルがすでにあっても上書きする
// 手順書: scripts/poses/README.md
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { planDelivery, generateSql, DeliveryError } from './pose-sql.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const USAGE = '使い方: node scripts/poses/build-pose-sql.mjs --manifest <納品フォルダ>/pose-manifest.json --out <出力先>.sql [--allow-provisional] [--known-backgrounds bg_a,bg_b] [--force]';

function parseArgs(argv) {
  const a = { knownBackgrounds: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined || v.startsWith('--')) throw new Error(`${k} に値がありません`); return v; };
    if (k === '--manifest') a.manifest = val();
    else if (k === '--out') a.out = val();
    else if (k === '--allow-provisional') a.allowProvisional = true;
    else if (k === '--known-backgrounds') a.knownBackgrounds.push(...val().split(',').map((s) => s.trim()).filter(Boolean));
    else if (k === '--force') a.force = true;
    else if (k === '--help' || k === '-h') a.help = true;
    else throw new Error(`不明な引数です: ${k}`);
  }
  return a;
}

/** 出力先がリポジトリの中で、Gitの管理対象になりうる場所なら理由を返す（生成SQLの混入防止）。 */
export function gitRisk(outFile) {
  const rel = path.relative(REPO_ROOT, outFile);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  try {
    execFileSync('git', ['-C', REPO_ROOT, 'check-ignore', '-q', '--no-index', rel], { stdio: 'ignore' });
    return null; // .gitignore で除外されている
  } catch (err) {
    if (err.status === 1) return `出力先 ${rel} はリポジトリの中で、Gitの管理対象になりえます。リポジトリの外か scripts/poses/out/ を指定してください`;
    return `出力先がリポジトリの中ですが、Gitの除外設定を確認できません（${err.message}）。リポジトリの外を指定してください`;
  }
}

function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (err) { console.error(`[エラー] ${err.message}\n${USAGE}`); return 2; }
  if (args.help) { console.log(USAGE); return 0; }
  if (!args.manifest || !args.out) { console.error(`[エラー] --manifest と --out が必要です\n${USAGE}`); return 2; }
  const out = path.resolve(args.out);
  if (!out.endsWith('.sql')) { console.error('[エラー] --out は .sql で終わるファイル名にしてください'); return 2; }
  const risk = gitRisk(out);
  if (risk) { console.error(`[エラー] ${risk}`); return 2; }
  if (fs.existsSync(out) && !args.force) { console.error(`[エラー] ${out} がすでにあります。上書きするなら --force`); return 2; }

  let plan;
  try {
    plan = planDelivery(args.manifest, { allowProvisional: args.allowProvisional, knownBackgrounds: args.knownBackgrounds });
  } catch (err) {
    if (!(err instanceof DeliveryError)) throw err;
    console.error(`[エラー] ${err.errors.length}件。SQLは作っていません。`);
    err.errors.forEach((e) => console.error(`  - ${e}`));
    if (err.warnings.length) { console.error(`[警告] ${err.warnings.length}件`); err.warnings.forEach((w) => console.error(`  - ${w}`)); }
    return 1;
  }
  const sql = generateSql(plan, { options: args });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = `${out}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, sql);
  fs.renameSync(tmp, out);

  const s = plan.summary;
  const bg = Object.entries(s.backgrounds);
  const lines = [
    `納品の種別: ${{ formal: '正式納品', provisional: '仮納品（すべて配信対象外）', unverified: '検証記録なし（すべて配信対象外）' }[s.deliveryMode]}`,
    `ポーズ（素材）: ${s.poses}件`,
    `シナリオ: ${s.scenarios}件（版 ${s.rows}件）`,
    `配信対象の予定: ${s.active}件`,
    `配信対象外: ${s.inactive}件${s.inactive ? '' : '（なし）'}`,
    ...Object.entries(s.inactiveReasons).map(([r, n]) => `  - ${r}: ${n}件`),
    `出典未確認の素材: ${s.licensePending.length}件${s.licensePending.length ? `（${s.licensePending.join(', ')}）` : ''}`,
    `背景: ${bg.map(([id, st]) => `${id}（${{ builtin: 'FEの既定', known: 'FEに組み込み済み（指定）', delivered: `納品物に画像あり ${st.file}`, missing: '画像なし' }[st.kind]}）`).join('、')}`,
    `背景素材の不足: ${bg.filter(([, st]) => st.kind === 'missing').map(([id]) => id).join(', ') || 'なし'}`,
  ];
  const toFe = bg.filter(([, st]) => st.kind === 'delivered').map(([id]) => id);
  if (toFe.length) lines.push(`FEへの組み込みが必要な背景: ${toFe.join(', ')}（組み込み前に配信すると既定のグラデーションで表示される）`);
  console.log(lines.join('\n'));
  if (plan.warnings.length) { console.log(`\n[警告] ${plan.warnings.length}件`); plan.warnings.forEach((w) => console.log(`  - ${w}`)); }
  console.log(`\nSQLを保存しました: ${out}`);
  console.log('（DBにはまだ何も登録していません。手順は scripts/poses/README.md。SQLとzipはGitに入れないでください）');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
