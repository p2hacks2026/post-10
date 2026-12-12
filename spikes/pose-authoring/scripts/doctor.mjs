// 環境と素材の確認: npm run doctor
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, VENDOR_DIR, TOOL_DIR, listFiles, openLab, rel } from '../src/common.mjs';

const ok = (m) => console.log(`  OK   ${m}`);
const ng = (m) => { console.log(`  要対応 ${m}`); problems++; };
let problems = 0;

console.log('\n[1] 実行環境');
const [major, minor] = process.versions.node.split('.').map(Number);
if (major > 22 || (major === 22 && minor >= 12)) ok(`Node.js ${process.versions.node}`); else ng(`Node.js ${process.versions.node}（22.12以上が必要）`);
if (fs.existsSync(path.join(TOOL_DIR, 'node_modules', 'three'))) ok('npm install 済み'); else ng('このフォルダで npm install を実行してください');
if (fs.existsSync(path.join(VENDOR_DIR, 'gvrm-format', 'gvrm.js'))) ok('frontend/src/avatar/vendor/gaussian-vrm（本番のGVRM読み込みコード）'); else ng('リポジトリの frontend/src/avatar/vendor/gaussian-vrm が見つかりません（integration/mvp 以降のブランチで実行してください）');

console.log(`\n[2] 素材（${rel(DATA_DIR) || DATA_DIR}）`);
const fbx = listFiles('fbx', ['.fbx']);
fbx.length ? ok(`FBX ${fbx.length}件: ${fbx.join(', ')}`) : ng('local-data/fbx/ に FBX がありません');
const gvrm = listFiles('gvrm', ['.gvrm']);
if (gvrm.length >= 2) ok(`GVRM ${gvrm.length}件: ${gvrm.join(', ')}（作業用は先頭の ${gvrm[0]}）`);
else if (gvrm.length === 1) ng(`GVRM が1件だけです（${gvrm[0]}）。描画検証には2人分を置いてください`);
else ng('local-data/gvrm/ に GVRM がありません');
const bgs = listFiles('backgrounds', ['.png', '.jpg', '.jpeg', '.webp']);
console.log(`  情報 背景画像 ${bgs.length}件${bgs.length ? ': ' + bgs.join(', ') : '（なくても作業できます。未作成の背景は本番の既定グラデーションで表示）'}`);

if (problems === 0 || process.argv.includes('--browser')) {
  console.log('\n[3] ブラウザでの読み込み（数十秒かかります）');
  let lab;
  try {
    lab = await openLab();
    ok('ヘッドレスブラウザとローカルサーバー');
    for (const f of fbx) {
      const info = await lab.call('fbxInfo', { fbxUrl: `/data/fbx/${encodeURIComponent(f)}` });
      const c = info.clips[0];
      if (!c) { ng(`${f}: アニメーションがありません`); continue; }
      const msg = `${f}: クリップ${info.clips.length}本（先頭 "${c.name}" ${c.duration}秒・${c.fps}fps）、対応する骨 ${info.mappedBoneCount}/${info.boneCount}`;
      info.mappedBoneCount >= 15 ? ok(msg) : ng(`${msg} — Mixamo形式（mixamorig〜）の骨名でないため抽出できません`);
    }
    for (const g of gvrm) {
      const info = await lab.call('loadGvrm', { gvrmUrl: `/data/gvrm/${encodeURIComponent(g)}`, width: 336, height: 464 });
      ok(`${g}: VRM ${info.vrmMetaVersion}、modelScale ${info.modelScale}、スプラット ${info.splatCount}`);
    }
    lab.external.length ? ng(`外部への通信を検出: ${lab.external.slice(0, 3).join(', ')}`) : ok('外部への通信 0件');
  } finally { await lab?.close(); }
}
console.log(problems ? `\n要対応が ${problems} 件あります。SETUP.md を見てください。\n` : '\nすべて準備できています。\n');
process.exit(problems ? 1 : 0);
