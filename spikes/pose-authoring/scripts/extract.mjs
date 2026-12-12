// 採用する時刻から静止ポーズJSON（otuge-static-pose-v1）を作り、元のモーションと一致するか確かめる。
// 使い方: npm run extract -- --fbx <ファイル名> --t <秒> --pose-id <pose_xxx> [--clip <名前>] [--force]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, requireFbx, referenceGvrm, openLab, savePng, writeJson, WORK_DIR, ID_RE, dataUrlOf, rel, fail, slug } from '../src/common.mjs';
import { normalizeStaticPose, checkStaticPose } from '../src/manifest.mjs';

const args = parseArgs();
const fbx = requireFbx(args.fbx);
const gvrm = referenceGvrm(args.gvrm);
const poseId = args['pose-id'];
if (!poseId || !ID_RE.test(poseId)) fail('--pose-id は英小文字・数字・_ の64字以内（例: pose_plank_6077）');
if (!poseId.startsWith('pose_')) console.log('注意: poseId は pose_ で始める慣例です');
if (args.t === undefined || !Number.isFinite(Number(args.t))) fail('--t <秒> を指定してください（例: --t 60.767）');
const poseFile = path.join(WORK_DIR, 'poses', `${poseId}.json`);
const metaFile = path.join(WORK_DIR, 'poses', `${poseId}.source.json`);
if (fs.existsSync(poseFile) && !args.force) {
  const old = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  fail(`${poseId} はすでにあります（${old.fbx} の ${old.frameSeconds}秒）。作り直すなら --force。骨格を直す場合は新しい poseId（例: ${poseId}_fix1）にしてください。`);
}

const lab = await openLab();
try {
  const info = await lab.call('fbxInfo', { fbxUrl: fbx.url });
  const clip = info.clips.find((c) => c.name === args.clip) || info.clips[0];
  const fps = clip.fps || 30;
  const frame = Math.round(Number(args.t) * fps);
  const t = Number((frame / fps).toFixed(3));
  if (t > clip.duration) fail(`--t がクリップの長さ（${clip.duration}秒）を超えています`);
  if (Math.abs(t - Number(args.t)) > 0.0005) console.log(`時刻をフレームに合わせました: ${args.t} → ${t}秒（${frame}フレーム目）`);

  const ex = await lab.call('extract', { fbxUrl: fbx.url, clipName: clip.name, t });
  const warnings = [];
  const staticPose = normalizeStaticPose(ex.staticPose, (w) => warnings.push(w));
  const errs = checkStaticPose(staticPose);
  if (errs.length) fail(`静止ポーズが契約の形になりません: ${errs.join(' / ')}`);
  writeJson(poseFile, staticPose);
  const meta = { poseId, fbx: fbx.name, clip: ex.sourceClipName, frameSeconds: t, frame, fps,
    sourceLabel: `static-pose:${slug(fbx.name)}@${t.toFixed(3)}`, boneCount: ex.boneCount, unmappedTrackCount: ex.unmappedTrackCount,
    staticPoseBytes: Buffer.byteLength(JSON.stringify(staticPose)), extractedAt: new Date().toISOString() };
  writeJson(metaFile, meta);

  // 一致の確認: A=FBXをそのまま再生した t 秒の姿勢、B=保存したJSONだけを読み込み直した分身に適用（同じカメラ）
  const fromDisk = JSON.parse(fs.readFileSync(poseFile, 'utf8'));
  await lab.call('loadGvrm', { gvrmUrl: gvrm.url, width: 672, height: 928 });
  await lab.call('applyPose', { pose: fromDisk, mode: 'reference' });
  const cam = await lab.call('fitCamera', { azimuthDeg: 30, elevationDeg: 8, fov: 34 });
  const b = await lab.call('renderNow', { camera: cam, trackHipsXZ: true });
  await lab.call('loadGvrm', { gvrmUrl: gvrm.url, width: 672, height: 928 });
  await lab.call('applySourceMotion', { fbxUrl: fbx.url, clipName: clip.name, t });
  const a = await lab.call('renderNow', { camera: cam, trackHipsXZ: true });
  const diff = await lab.call('imageDiff', { a: a.dataUrl, b: b.dataUrl });
  const dir = path.join(WORK_DIR, 'poses', 'checks');
  const fa = savePng(a.dataUrl, path.join(dir, `${poseId}_A_motion.png`));
  const fb = savePng(b.dataUrl, path.join(dir, `${poseId}_B_json.png`));
  const sheet = await lab.call('sheet', { items: [
    { url: dataUrlOf(fa), label: 'A 元のモーション', sub: `${fbx.name} ${t}秒` },
    { url: dataUrlOf(fb), label: 'B 抽出したJSON', sub: `一致度 ${diff.alphaIoU}` }], cols: 2, cellW: 336, cellH: 464, title: `${poseId} 抽出の確認` });
  const fs2 = savePng(sheet, path.join(dir, `${poseId}_extract_check.png`));
  const pass = diff.alphaIoU >= 0.97;
  writeJson(metaFile, { ...meta, extractCheck: { ...diff, pass, gvrm: gvrm.name } });
  console.log(`\n${pass ? '完了' : '要確認'}: ${poseId}（${fbx.name} ${t}秒、骨${ex.boneCount}本、${meta.staticPoseBytes} B）`);
  console.log(`  静止ポーズJSON: ${rel(poseFile)}`);
  console.log(`  抽出元の記録:   ${rel(metaFile)}`);
  console.log(`  確認画像:       ${rel(fs2)}（A/B の一致度 ${diff.alphaIoU}${pass ? '' : ' — 0.97未満。画像を見比べてください'}）`);
  warnings.forEach((w) => console.log(`  注意: ${w}`));
  console.log(`  次: npm run cameras -- --pose-id ${poseId}`);
} finally { await lab.close(); }
