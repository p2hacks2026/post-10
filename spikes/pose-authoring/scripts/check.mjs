// 描画検証: local-data/gvrm/ のすべての分身（内容の異なるGVRM。確認は1人分から、正式納品は2人分）で、シチュエーションごとのチェキ画像を作って確かめる。
// 使い方:
//   npm run check -- --manifest <ポーズ定義JSON>                         … 納品データの全シチュエーション
//   npm run check -- --pose-id <pose_xxx> [--camera <JSON>] [--background <bg_xxx>]  … 1ポーズだけ（カメラ省略時は採用済みのもの）
// 出力: local-data/work/checks/<シチュエーション>/
//   <分身>_preview.png … 正しい姿勢（元のモーションと一致する参照方式）＋背景。納品のプレビュー画像に使う
//   <分身>_app.png     … 現在の本番アプリ（frontend/src/avatar/renderStill.ts）と同じ手順で描いた画像＋背景
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, allGvrms, openLab, savePng, writeJson, readJson, WORK_DIR, DATA_DIR, ID_RE, dataUrlOf, rel, fail, backgroundUrl } from '../src/common.mjs';
import { validateManifest } from '../src/manifest.mjs';
import { distinctAvatars } from '../src/avatars.mjs';
import { safeRemove } from '../src/fs-safe.mjs';
import { summarize } from '../src/pack-core.mjs';

export { summarize };

/** gvrms 省略時は local-data/gvrm/ の内容の異なるGVRMすべて（同じ内容の別名ファイルは1人として扱う） */
export function uniqueGvrms() {
  const all = allGvrms();
  const d = distinctAvatars(all.map((g) => path.join(DATA_DIR, 'gvrm', g.name)));
  for (const x of d.duplicates) console.log(`注意: ${x.name} は ${x.sameAs} と同じ内容のため、検証は1人分として扱います`);
  return d.unique;
}

export async function runChecks(targets, { outRoot = path.join(WORK_DIR, 'checks'), log = console.log, gvrms: picked } = {}) {
  const gvrms = (picked ?? uniqueGvrms()).map((g) => ({ name: g.name, url: `/data/gvrm/${encodeURIComponent(g.name)}` }));
  const lab = await openLab();
  const results = [];
  try {
    for (const tg of targets) {
      const dir = path.join(outRoot, tg.id);
      if (!ID_RE.test(tg.id)) throw new Error(`検証の名前が不正です: ${tg.id}`);
      safeRemove(dir, WORK_DIR);
      const bgUrl = backgroundUrl(tg.backgroundId);
      const items = [];
      const res = { id: tg.id, poseId: tg.poseId, backgroundId: tg.backgroundId, backgroundImage: Boolean(bgUrl), avatars: [] };
      for (const g of gvrms) {
        const info = await lab.call('loadGvrm', { gvrmUrl: g.url, width: tg.camera.width, height: tg.camera.height });
        await lab.call('applyPose', { pose: tg.staticPose, mode: 'reference' });
        const k = tg.camera.scaleWithAvatar ? info.modelScale / tg.camera.referenceModelScale : 1;
        const cam = { ...tg.camera, position: tg.camera.position.map((v) => v * k), lookAt: tg.camera.lookAt.map((v) => v * k) };
        const ref = await lab.call('renderNow', { camera: cam });
        const app = await lab.call('renderApp', { gvrmUrl: g.url, staticPose: tg.staticPose, camera: tg.camera });
        const diff = await lab.call('imageDiff', { a: ref.dataUrl, b: app.dataUrl });
        const base = g.name.replace(/\.gvrm$/i, '');
        const fRef = savePng(await lab.call('compose', { transparent: ref.dataUrl, backgroundUrl: bgUrl }), path.join(dir, `${base}_preview.png`));
        savePng(ref.dataUrl, path.join(dir, `${base}_transparent.png`));
        const fApp = savePng(await lab.call('compose', { transparent: app.dataUrl, backgroundUrl: bgUrl }), path.join(dir, `${base}_app.png`));
        await lab.reload();
        const m = ref.margins;
        const a = { gvrm: g.name, vrm: info.vrmMetaVersion, modelScale: info.modelScale, margins: m, appParity: diff,
          clipped: Boolean(m.touchesEdge), empty: Boolean(m.empty), preview: rel(fRef), app: rel(fApp), previewFile: fRef };
        res.avatars.push(a);
        items.push({ url: dataUrlOf(fRef), label: `${base} 正しい姿勢`, sub: m.empty ? '写っていない' : m.touchesEdge ? '端で見切れ' : `余白 上${m.top} 下${m.bottom} 左${m.left} 右${m.right}`, mark: m.touchesEdge || m.empty ? '#d33' : null });
        items.push({ url: dataUrlOf(fApp), label: `${base} 現在の本番方式`, sub: `参照との一致度 ${diff.alphaIoU}`, mark: diff.alphaIoU < 0.9 ? '#e0a000' : null });
        log(`  ${tg.id} × ${g.name}: ${m.empty ? '写っていない' : m.touchesEdge ? '見切れあり' : '収まっている'}、本番方式との一致度 ${diff.alphaIoU}`);
      }
      res.sheetFile = savePng(await lab.call('sheet', { items, cols: 4, cellW: 252, cellH: 348,
        title: `${tg.id}（${tg.poseId} / ${tg.backgroundId}${bgUrl ? '' : ' 背景画像なし→既定'}）` }), path.join(dir, '_sheet.png'));
      res.sheet = rel(res.sheetFile);
      results.push(res);
    }
  } finally {
    if (lab.external.length) log(`注意: 外部への通信を検出 ${lab.external.length}件`);
    await lab.close();
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs();
  let targets = [];
  if (args.manifest) {
    const mfile = path.resolve(args.manifest);
    const m = readJson(mfile);
    const v = validateManifest(m, (f) => JSON.parse(fs.readFileSync(path.resolve(path.dirname(mfile), f), 'utf8')));
    if (v.errors.length) fail(`ポーズ定義JSONにエラーがあります。先に npm run validate -- ${args.manifest} で直してください。\n- ${v.errors.join('\n- ')}`);
    targets = v.rows.map((r) => ({ id: `${r.pose_id}_r${r.revision}`, poseId: r.display_settings.poseId, backgroundId: r.display_settings.backgroundId, camera: r.display_settings.camera, staticPose: r.display_settings.staticPose }));
  } else if (args['pose-id']) {
    const poseId = args['pose-id'];
    if (!ID_RE.test(String(poseId))) fail('--pose-id は英小文字・数字・_ の64字以内');
    if (args.background !== undefined && !ID_RE.test(String(args.background))) fail('--background は英小文字・数字・_ の64字以内');
    const pf = path.join(WORK_DIR, 'poses', `${poseId}.json`);
    if (!fs.existsSync(pf)) fail(`${rel(pf)} がありません`);
    const cf = args.camera ? path.resolve(args.camera) : path.join(WORK_DIR, 'cameras', `${poseId}.json`);
    if (!fs.existsSync(cf)) fail(`カメラ ${rel(cf)} がありません。npm run cameras -- --pose-id ${poseId} --pick <名前> で採用してください。`);
    targets = [{ id: poseId, poseId, backgroundId: args.background || 'bg_dev_gradient', camera: readJson(cf), staticPose: readJson(pf) }];
  } else fail('--manifest <ファイル> か --pose-id <pose_xxx> を指定してください');
  const gvrms = uniqueGvrms();
  console.log(`描画検証: ${targets.length}件 × 分身 ${gvrms.length}人分（1枚数秒〜十数秒）`);
  if (gvrms.length < 2) console.log('参考: 確認は1人分でもできます。正式な納品（npm run pack）には内容の異なる2人分が必要です。');
  const results = await runChecks(targets, { gvrms });
  writeJson(path.join(WORK_DIR, 'checks', '_last-check.json'), results.map(({ sheetFile, avatars, ...r }) => ({ ...r, avatars: avatars.map(({ previewFile, ...a }) => a) })));
  const s = summarize(results);
  console.log(`\n${s.table}\n`);
  if (s.clipped) console.log('要確認: 見切れ・写っていない画像があります。カメラを選び直してください。');
  if (s.parityNg) console.log('参考: 「現在の本番方式」の画像が正しい姿勢と違います。本番方式は PR #91 の処理に合わせてあり、通常は一致します。BE担当（issy-088）に知らせてください（素材の作り直しは不要）。');
  console.log(`一覧画像は local-data/work/checks/<シチュエーション>/_sheet.png にあります。`);
}
