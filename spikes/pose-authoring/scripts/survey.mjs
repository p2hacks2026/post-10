// FBX全体を一定間隔で撮って一覧画像にする（候補の取りこぼしを目で確かめる用）。
// 使い方: npm run survey -- --fbx <ファイル名> [--step 2] [--from 秒] [--to 秒] [--clip <名前>]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, requireFbx, referenceGvrm, openLab, savePng, slug, WORK_DIR, dataUrlOf, rel, fail } from '../src/common.mjs';
import { safeRemove } from '../src/fs-safe.mjs';

const args = parseArgs();
const fbx = requireFbx(args.fbx);
const gvrm = referenceGvrm(args.gvrm);
const step = Number(args.step ?? 2);
const lab = await openLab();
try {
  const prof = await lab.call('motionProfile', { fbxUrl: fbx.url, clipName: args.clip });
  const from = Number(args.from ?? 0), to = Math.min(Number(args.to ?? prof.duration), prof.duration);
  const tag = `${from.toFixed(1)}-${to.toFixed(1)}s_step${step}`;
  const outDir = path.join(WORK_DIR, slug(fbx.name), 'survey', tag);
  if (![from, to, step].every(Number.isFinite) || step <= 0) fail('--from・--to・--step は数値（--step は0より大きい）');
  safeRemove(outDir, WORK_DIR);
  await lab.call('loadGvrm', { gvrmUrl: gvrm.url, width: 336, height: 464 });
  const shots = [];
  console.log(`${from}〜${to}秒を${step}秒刻みで撮影します`);
  for (let t = from; t <= to + 1e-6; t += step) {
    const ts = Number(t.toFixed(3));
    await lab.call('applySourceMotion', { fbxUrl: fbx.url, clipName: args.clip, t: ts });
    const cam = await lab.call('fitCamera', { azimuthDeg: 30, elevationDeg: 8, fov: 34, width: 336, height: 464 });
    const r = await lab.call('renderNow', { camera: cam, background: '#eeeef2', settleFrames: 3, settleMs: 40 });
    shots.push({ t: ts, file: savePng(r.dataUrl, path.join(outDir, 'frames', `t${ts.toFixed(3).padStart(8, '0')}.png`)) });
    process.stdout.write('.');
  }
  console.log('');
  const per = 48, sheets = [];
  for (let p = 0; p * per < shots.length; p++) {
    const items = shots.slice(p * per, (p + 1) * per).map((s) => ({ url: dataUrlOf(s.file), label: `${s.t.toFixed(3)}秒` }));
    const png = await lab.call('sheet', { items, cols: 8, cellW: 168, cellH: 232, title: `${fbx.name} 全体 ${tag}（${p + 1}）` });
    sheets.push(savePng(png, path.join(outDir, `survey_${String(p + 1).padStart(2, '0')}.png`)));
  }
  console.log(`完了: ${shots.length}枚\n  一覧画像: ${sheets.map(rel).join(', ')}`);
  console.log('  気になる所は --from/--to/--step 0.25 などで細かく撮り直すか、npm run viewer で動かして確かめてください。');
} finally { await lab.close(); }
