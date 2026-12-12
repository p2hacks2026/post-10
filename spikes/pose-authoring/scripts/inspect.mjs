// FBXを解析して、ポーズ候補（止まっている瞬間）を抽出し、似ているもの同士をグループにまとめて一覧画像を作る。
// 使い方: npm run inspect -- --fbx <ファイル名> [--clip <名前>] [--max 48] [--similar 12] [--from 秒] [--to 秒] [--force]
// 同じFBX・同じ設定の結果があれば再利用して終わる（作り直すなら --force）。範囲や設定を変えた結果は別のフォルダに保存し、前の結果を消さない。
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, requireFbx, referenceGvrm, openLab, savePng, writeJson, slug, WORK_DIR, DATA_DIR, dataUrlOf, rel, fail } from '../src/common.mjs';
import { fileStamp, sameStamp } from '../src/avatars.mjs';
import { safeRemove } from '../src/fs-safe.mjs';

const args = parseArgs();
const fbx = requireFbx(args.fbx);
const gvrm = referenceGvrm(args.gvrm);
const maxCount = Number(args.max ?? 48);
const similarDeg = Number(args.similar ?? 12);
const custom = ['from', 'to', 'max', 'similar', 'clip'].filter((k) => args[k] !== undefined);
const tag = custom.length ? '_' + custom.map((k) => `${k}${String(args[k]).replace(/[^A-Za-z0-9.]+/g, '')}`).join('_') : '';
const outDir = path.join(WORK_DIR, slug(fbx.name), `candidates${tag}`);
// 再利用の条件: FBXと作業用の分身が、名前・サイズ・更新日時とも前回と同じ（同名ファイルの差し替えも検出する）
const fbxStamp = fileStamp(fbx.file);
const gvrmStamp = fileStamp(path.join(DATA_DIR, 'gvrm', gvrm.name));
const prevFile = path.join(outDir, 'candidates.json');
if (fs.existsSync(prevFile) && !args.force) {
  const prev = JSON.parse(fs.readFileSync(prevFile, 'utf8'));
  if (sameStamp(prev.fbxStamp, fbxStamp) && sameStamp(prev.gvrmStamp, gvrmStamp)) {
    const sheets = fs.readdirSync(outDir).filter((f) => /^candidates_\d+\.png$/.test(f)).map((f) => rel(path.join(outDir, f)));
    console.log(`前回の結果を再利用します（${prev.createdAt ?? ''}、候補 ${prev.candidates.length}件・グループ ${prev.groups.length}件）。作り直すなら --force。`);
    console.log(`  一覧画像: ${sheets.join(', ')}`);
    console.log(`  一覧表:   ${rel(path.join(outDir, 'candidates.md'))}`);
    process.exit(0);
  }
  console.log('FBXか作業用の分身（名前・サイズ・更新日時）が前回と違うため、作り直します。');
}
safeRemove(outDir, WORK_DIR);

const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };

const lab = await openLab();
try {
  console.log(`FBXを解析しています: ${fbx.name}`);
  const info = await lab.call('fbxInfo', { fbxUrl: fbx.url });
  if (!info.clips.length) fail('アニメーションのクリップがありません');
  if (info.mappedBoneCount < 15) fail(`Mixamo形式の骨名が見つかりません（対応 ${info.mappedBoneCount}/${info.boneCount}）`);
  const prof = await lab.call('motionProfile', { fbxUrl: fbx.url, clipName: args.clip });
  const { times, speed } = prof;
  const n = times.length;
  const fps = n > 1 ? (n - 1) / (times[n - 1] - times[0]) : 30;
  const win = Math.max(1, Math.round(fps * 0.2));
  const smooth = speed.map((_, i) => { let s = 0, c = 0; for (let j = Math.max(0, i - win); j <= Math.min(n - 1, i + win); j++) { s += speed[j]; c++; } return s / c; });
  const from = Number(args.from ?? 0), to = Number(args.to ?? times[n - 1]);
  const inRange = (i) => times[i] >= from && times[i] <= to;

  // 1) 止まっている区間（動きの量が下位20%で0.25秒以上続く）の中で最も静かな瞬間
  const thrQuiet = pct(smooth, 20);
  const raw = [];
  for (let i = 0; i < n;) {
    if (smooth[i] > thrQuiet || !inRange(i)) { i++; continue; }
    let j = i; while (j + 1 < n && smooth[j + 1] <= thrQuiet && inRange(j + 1)) j++;
    if (times[j] - times[i] >= 0.25) {
      let best = i; for (let k = i; k <= j; k++) if (smooth[k] < smooth[best]) best = k;
      raw.push({ i: best, kind: 'still', segment: [times[i], times[j]] });
    }
    i = j + 1;
  }
  // 2) 動き続けている所でも、前後0.75秒で最も動きが小さい瞬間（キメのポーズになりやすい）
  const thrMin = pct(smooth, 60), half = Math.round(fps * 0.75);
  for (let i = 0; i < n; i++) {
    if (!inRange(i) || smooth[i] > thrMin) continue;
    let isMin = true;
    for (let j = Math.max(0, i - half); j <= Math.min(n - 1, i + half); j++) if (smooth[j] < smooth[i]) { isMin = false; break; }
    if (isMin) raw.push({ i, kind: 'pause' });
  }
  // 近すぎる候補（0.5秒以内）は静かな方を残す
  raw.sort((a, b) => smooth[a.i] - smooth[b.i]);
  const picked = [];
  for (const c of raw) if (!picked.some((p) => Math.abs(times[p.i] - times[c.i]) < 0.5)) picked.push(c);
  const chosen = picked.slice(0, maxCount).sort((a, b) => a.i - b.i);
  if (!chosen.length) fail('候補が見つかりませんでした。--from/--to の範囲を確認するか、npm run survey で全体を見てください。');

  // 3) 候補ごとに静止ポーズを取り出し、似ているもの同士をまとめる（骨の回転差の平均が similar 度未満）
  const extracted = await lab.call('extractMany', { fbxUrl: fbx.url, clipName: args.clip, times: chosen.map((c) => times[c.i]) });
  const poses = extracted.map((e) => e.staticPose);
  const dist = await lab.call('distanceMatrix', { poses });
  const order = chosen.map((_, k) => k).sort((a, b) => smooth[chosen[a].i] - smooth[chosen[b].i]);
  const groups = [];
  const groupOf = new Array(chosen.length);
  for (const k of order) {
    const g = groups.find((gr) => dist[gr.rep][k].mean < similarDeg && dist[gr.rep][k].hipsYRatio < 0.15);
    if (g) { g.members.push(k); groupOf[k] = g; } else { const ng = { rep: k, members: [k] }; groups.push(ng); groupOf[k] = ng; }
  }
  groups.sort((a, b) => chosen[a.rep].i - chosen[b.rep].i).forEach((g, gi) => { g.id = `G${String(gi + 1).padStart(2, '0')}`; });

  const list = chosen.map((c, k) => ({
    id: `c${String(k + 1).padStart(3, '0')}`, t: Number(times[c.i].toFixed(3)), frame: c.i, kind: c.kind,
    motion: Number(smooth[c.i].toFixed(2)), hipsYRatio: poses[k].hipsPosition?.yRatio ?? null,
    group: groupOf[k].id, representative: groupOf[k].rep === k,
    nearest: groupOf[k].rep === k ? null : { id: `c${String(groupOf[k].rep + 1).padStart(3, '0')}`, meanDeg: dist[groupOf[k].rep][k].mean },
  }));

  // 4) 作業用の分身で候補を描画（正しい姿勢＝参照方式、全身が入るよう自動でカメラを合わせる）
  console.log(`候補 ${list.length}件（グループ ${groups.length}）を描画しています（1件数秒）`);
  await lab.call('loadGvrm', { gvrmUrl: gvrm.url, width: 336, height: 464 });
  for (let k = 0; k < list.length; k++) {
    await lab.call('applyPose', { pose: poses[k], mode: 'reference' });
    const cam = await lab.call('fitCamera', { azimuthDeg: 30, elevationDeg: 8, fov: 34, width: 336, height: 464 });
    const r = await lab.call('renderNow', { camera: cam, background: '#eeeef2', settleFrames: 4, settleMs: 60 });
    list[k].thumb = savePng(r.dataUrl, path.join(outDir, 'thumbs', `${list[k].id}_t${list[k].t.toFixed(3)}.png`));
    process.stdout.write('.');
  }
  console.log('');

  // 5) 一覧画像（グループ順。太枠＝グループの代表）
  const ordered = [...list].sort((a, b) => a.group.localeCompare(b.group) || a.t - b.t);
  const per = 30, sheets = [];
  for (let p = 0; p * per < ordered.length; p++) {
    const items = ordered.slice(p * per, (p + 1) * per).map((c) => ({ url: dataUrlOf(c.thumb), label: `${c.id}  ${c.t.toFixed(3)}秒`,
      sub: `${c.group}${c.representative ? ' 代表' : ` ≒${c.nearest.id}`} 動き${c.motion}`, mark: c.representative ? '#e0457b' : null }));
    const png = await lab.call('sheet', { items, cols: 6, cellW: 224, cellH: 309, title: `${fbx.name} ポーズ候補 ${p + 1}（太枠=グループの代表、≒は似ている代表）` });
    sheets.push(savePng(png, path.join(outDir, `candidates_${String(p + 1).padStart(2, '0')}.png`)));
  }

  writeJson(path.join(outDir, 'candidates.json'), { fbx: fbx.name, fbxStamp, gvrm: gvrm.name, gvrmStamp, createdAt: new Date().toISOString(), clip: prof.clipName, duration: prof.duration, fps: Number(fps.toFixed(3)),
    settings: { maxCount, similarDeg, from, to }, groups: groups.map((g) => ({ id: g.id, representative: list[g.rep].id, members: g.members.map((m) => list[m].id) })),
    candidates: list.map(({ thumb, ...c }) => ({ ...c, thumb: rel(thumb) })) });
  writeJson(path.join(WORK_DIR, slug(fbx.name), 'motion.json'), { fbx: fbx.name, clip: prof.clipName, fps, times, motion: smooth.map((v) => Number(v.toFixed(3))), hipsYRatio: prof.hipsYRatio });
  const md = [`# ${fbx.name} のポーズ候補`, '', `- クリップ: ${prof.clipName}（${prof.duration.toFixed(3)}秒、${fps.toFixed(1)}fps）`,
    `- 候補 ${list.length}件、似たポーズのグループ ${groups.length}件（骨の回転差の平均が ${similarDeg}度未満を同じグループ）`,
    '- 「動き」は前後0.2秒の骨の回転の速さ（小さいほど止まっている）。still=静止区間、pause=動きの中の一瞬の溜め', '',
    '| ID | 秒 | フレーム | グループ | 代表 | 動き | 腰の高さ | 種類 |', '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...ordered.map((c) => `| ${c.id} | ${c.t.toFixed(3)} | ${c.frame} | ${c.group} | ${c.representative ? '★' : `≒${c.nearest.id}（${c.nearest.meanDeg}°）`} | ${c.motion} | ${c.hipsYRatio ?? '-'} | ${c.kind} |`)];
  fs.writeFileSync(path.join(outDir, 'candidates.md'), md.join('\n') + '\n');
  console.log(`\n完了: 候補 ${list.length}件・グループ ${groups.length}件`);
  console.log(`  一覧画像: ${sheets.map(rel).join(', ')}`);
  console.log(`  一覧表:   ${rel(path.join(outDir, 'candidates.md'))}`);
  if (lab.external.length) console.log(`  注意: 外部への通信を検出 ${lab.external.length}件`);
} finally { await lab.close(); }
