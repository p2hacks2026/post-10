// 静止ポーズを複数のカメラで撮り比べ、採用するカメラを決める。
// 使い方:
//   npm run cameras -- --pose-id <pose_xxx> [--fov 34] [--margin 0.08]   … 9方向を自動で合わせて撮り比べ
//   npm run cameras -- --pose-id <pose_xxx> --pick <名前>                 … 採用（work/cameras/<pose_xxx>.json に保存）
//   npm run cameras -- --pose-id <pose_xxx> --try <カメラJSON>           … 手で直したカメラを試し撮り
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, referenceGvrm, openLab, savePng, writeJson, readJson, WORK_DIR, dataUrlOf, rel, fail } from '../src/common.mjs';
import { checkCamera } from '../src/manifest.mjs';

// 方位: 0=正面。left=分身の左手側から、right=分身の右手側から。elev=見下ろす角度（負は見上げ）
export const PRESETS = {
  front: { az: 0, el: 5 }, left30: { az: 30, el: 8 }, right30: { az: -30, el: 8 },
  left60: { az: 60, el: 8 }, right60: { az: -60, el: 8 }, left90: { az: 90, el: 5 },
  right90: { az: -90, el: 5 }, front_high: { az: 15, el: 28 }, front_low: { az: 15, el: -6 },
};

const args = parseArgs();
const poseId = args['pose-id'];
if (!poseId) fail('--pose-id を指定してください');
const poseFile = path.join(WORK_DIR, 'poses', `${poseId}.json`);
if (!fs.existsSync(poseFile)) fail(`${rel(poseFile)} がありません。先に npm run extract を実行してください。`);
const dir = path.join(WORK_DIR, 'cameras', poseId);
const chosenFile = path.join(WORK_DIR, 'cameras', `${poseId}.json`);

if (args.pick) {
  const src = path.join(dir, `${args.pick}.json`);
  if (!fs.existsSync(src)) fail(`${rel(src)} がありません。候補: ${fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).join(', ') : '(なし)'}`);
  const cam = readJson(src);
  writeJson(chosenFile, cam);
  console.log(`採用しました: ${rel(chosenFile)}（${args.pick}）\n  ポーズ定義JSONの camera にこの中身を、cameraId に呼び名（例: cheki_${args.pick}）を書きます。`);
  process.exit(0);
}

const gvrm = referenceGvrm(args.gvrm);
const pose = readJson(poseFile);
const lab = await openLab();
try {
  const info = await lab.call('loadGvrm', { gvrmUrl: gvrm.url, width: 672, height: 928 });
  await lab.call('applyPose', { pose, mode: 'reference' });
  const shots = [];
  const entries = args.try ? [[path.basename(args.try, '.json'), null]] : Object.entries(PRESETS);
  for (const [name, p] of entries) {
    let cam;
    if (p) cam = await lab.call('fitCamera', { azimuthDeg: p.az, elevationDeg: p.el, fov: Number(args.fov ?? 34), margin: Number(args.margin ?? 0.08) });
    else {
      cam = readJson(args.try);
      const errs = checkCamera(cam);
      if (errs.length) fail(`カメラJSONが契約の形ではありません: ${errs.join(' / ')}`);
    }
    // 作業用の分身と referenceModelScale が違う場合は、本番と同じく比率でカメラを動かして撮る
    const k = cam.scaleWithAvatar ? info.modelScale / cam.referenceModelScale : 1;
    const shot = { ...cam, position: cam.position.map((v) => v * k), lookAt: cam.lookAt.map((v) => v * k) };
    const r = await lab.call('renderNow', { camera: shot, background: '#eeeef2' });
    writeJson(path.join(dir, `${name}.json`), cam);
    const file = savePng(r.dataUrl, path.join(dir, `${name}.png`));
    shots.push({ name, file, m: r.margins });
    process.stdout.write('.');
  }
  console.log('');
  const items = shots.map((s) => ({ url: dataUrlOf(s.file), label: s.name, sub: s.m.empty ? '何も写っていない' : s.m.touchesEdge ? '端で見切れ' : `余白 上${s.m.top} 下${s.m.bottom} 左${s.m.left} 右${s.m.right}`, mark: s.m.touchesEdge || s.m.empty ? '#d33' : null }));
  const sheet = savePng(await lab.call('sheet', { items, cols: Math.min(3, items.length), cellW: 336, cellH: 464, title: `${poseId} カメラの撮り比べ（${gvrm.name}）` }), path.join(dir, args.try ? `try_${path.basename(args.try, '.json')}.png` : '_compare.png'));
  console.log(`完了: ${rel(sheet)}`);
  console.log(`  採用: npm run cameras -- --pose-id ${poseId} --pick <名前>`);
  console.log(`  微調整: ${rel(dir)}/<名前>.json をコピーして position・lookAt・fov を直し、--try <そのファイル> で試し撮り`);
} finally { await lab.close(); }
