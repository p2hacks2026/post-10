// 納品物の組み立て（ブラウザに依存しない部分）。scripts/pack.mjs から使い、テストではダミーの描画で動かす。
// 安全のための決まり:
//  - 出力先は <dataDir>/delivery/ の直下だけ。名前は fs-safe の規則で検査する
//  - 既存の納品物（フォルダ・zip）は消さない。同じ名前があれば _2, _3 … を付ける
//  - 作業は一時フォルダ（.staging-…）で行い、最後に名前を変えて確定する。途中で失敗したら一時フォルダだけを消す
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { validateManifest } from './manifest.mjs';
import { distinctAvatars, deliveryMode } from './avatars.mjs';
import { checkDeliveryName, childOf, nextFreeName, safeRemove } from './fs-safe.mjs';

const writeJson = (dest, value) => { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, JSON.stringify(value, null, 2) + '\n'); };

function findBackground(dataDir, id) {
  for (const ext of ['.png', '.jpg', '.jpeg', '.webp']) {
    const f = path.join(dataDir, 'backgrounds', id + ext);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

export function summarize(results) {
  const lines = ['| シチュエーション | 分身 | 見切れ | 本番方式との一致度 | 一覧画像 |', '| --- | --- | --- | --- | --- |'];
  for (const r of results) for (const a of r.avatars) lines.push(`| ${r.id} | ${a.gvrm} | ${a.empty ? '写っていない' : a.clipped ? 'あり' : 'なし'} | ${a.appParity.alphaIoU} | ${r.sheet} |`);
  return { table: lines.join('\n'), clipped: results.some((r) => r.avatars.some((a) => a.clipped || a.empty)),
    parityNg: results.some((r) => r.avatars.some((a) => a.appParity.alphaIoU < 0.9)) };
}

/**
 * @param o.manifestFile ポーズ定義JSON
 * @param o.dataDir      local-data（delivery/・backgrounds/ を含む）
 * @param o.workDir      local-data/work（poses/<poseId>.source.json を探す）
 * @param o.gvrmFiles    描画検証に使うGVRMの絶対パス
 * @param o.name         希望する納品物の名前（既存と重なれば連番）
 * @param o.provisional  仮納品（1人分から可、検証不足と明記）
 * @param o.runChecks    (targets, { gvrms }) => results。results[].avatars[].previewFile と results[].sheetFile は絶対パス
 */
export async function buildDelivery(o) {
  const log = o.log ?? (() => {});
  const mfile = path.resolve(o.manifestFile);
  const mdir = path.dirname(mfile);
  const m = JSON.parse(fs.readFileSync(mfile, 'utf8'));
  const v = validateManifest(m, (f) => JSON.parse(fs.readFileSync(path.resolve(mdir, f), 'utf8')));
  if (v.errors.length) throw new Error(`エラーがあるため納品物を作れません。\n- ${v.errors.join('\n- ')}`);

  // 分身の数（内容の異なるGVRM）で、正式納品か仮納品かを決める。描画や書き込みの前に判定する
  const avatars = distinctAvatars(o.gvrmFiles);
  const mode = deliveryMode(avatars.unique.length, Boolean(o.provisional));
  if (!mode.ok) throw new Error(mode.message);

  const root = path.join(o.dataDir, 'delivery');
  const name = nextFreeName(root, checkDeliveryName(o.name));
  if (name !== o.name) log(`同じ名前の納品物があるため、${name} として作ります（既存のものは残します）。`);
  const stamp = `${process.pid}_${Date.now()}`;
  const staging = childOf(root, `.staging-${name}-${stamp}`);
  const stagingZip = childOf(root, `.staging-${name}-${stamp}.zip`);
  fs.mkdirSync(staging);

  try {
    // 1) 静止ポーズと抽出元の記録
    const manifest = JSON.parse(JSON.stringify(m));
    const poseById = new Map(v.rows.map((r) => [r.display_settings.poseId, r.display_settings.staticPose]));
    for (const p of manifest.poses) {
      writeJson(path.join(staging, 'poses', `${p.poseId}.json`), poseById.get(p.poseId));
      p.staticPoseFile = `poses/${p.poseId}.json`;
      const src = path.join(o.workDir, 'poses', `${p.poseId}.source.json`);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(staging, 'poses', `${p.poseId}.source.json`));
    }
    writeJson(path.join(staging, 'pose-manifest.json'), manifest);

    // 2) 背景画像
    const bgIds = [...new Set(v.rows.map((r) => r.display_settings.backgroundId))];
    const bgMissing = [];
    for (const id of bgIds) {
      const f = findBackground(o.dataDir, id);
      if (!f) { if (id !== 'bg_dev_gradient') bgMissing.push(id); continue; }
      fs.mkdirSync(path.join(staging, 'backgrounds'), { recursive: true });
      fs.copyFileSync(f, path.join(staging, 'backgrounds', path.basename(f)));
    }

    // 3) 描画検証とプレビュー
    const targets = v.rows.map((r) => ({ id: `${r.pose_id}_r${r.revision}`, poseId: r.display_settings.poseId, backgroundId: r.display_settings.backgroundId, camera: r.display_settings.camera, staticPose: r.display_settings.staticPose }));
    log(`描画検証: シチュエーション ${targets.length}件 × 分身 ${avatars.unique.length}人分`);
    const results = await o.runChecks(targets, { gvrms: avatars.unique });
    fs.mkdirSync(path.join(staging, 'previews'), { recursive: true });
    for (const r of results) {
      for (const a of r.avatars) fs.copyFileSync(a.previewFile, path.join(staging, 'previews', `${r.id}__${a.gvrm.replace(/\.gvrm$/i, '')}.png`));
      fs.copyFileSync(r.sheetFile, path.join(staging, 'previews', `${r.id}__sheet.png`));
    }
    const verified = avatars.unique.length;
    writeJson(path.join(staging, 'check-results.json'), {
      deliveryMode: mode.mode, avatarsVerified: verified, avatarsRequiredForFormal: 2,
      duplicateAvatars: avatars.duplicates,
      results: results.map(({ sheetFile, avatars: av, ...r }) => ({ ...r, sheet: `previews/${r.id}__sheet.png`, avatars: av.map(({ previewFile, ...a }) => a) })),
    });
    const s = summarize(results.map((r) => ({ ...r, sheet: `previews/${r.id}__sheet.png` })));

    // 4) メモと納品書
    const notes = path.join(mdir, 'notes.md');
    if (fs.existsSync(notes)) fs.copyFileSync(notes, path.join(staging, 'notes.md'));
    const provisionalNote = mode.mode === 'provisional'
      ? [`> **仮納品（検証不足）**: 分身 ${verified}人分での描画検証です。${mode.complete ? '' : '正式納品には内容の異なる分身2人分での検証が必要です。'}DB登録・配信の判断は、正式納品の検証を経てから行ってください。`, '']
      : [];
    const rows = v.rows.map((r) => `| ${r.pose_id} | ${r.revision} | ${r.display_settings.poseId} | ${r.display_settings.backgroundId} | ${r.camera_id} | ${r.window_start ? `${r.window_start}〜${r.window_end}` : '終日'} | ${r.is_active ? '対象' : '対象外'} | ${[...r.draft_body.trim()].length} |`);
    const report = [`# ポーズ納品書 ${name}`, '', `- 種別: **${mode.label}**`, `- 作成: ${new Date().toISOString()}（pose-authoring の npm run pack）`, '', ...provisionalNote,
      '## 内容', '', `- ポーズ（素材） ${manifest.poses.length}件、シチュエーション ${v.rows.length}件（配信対象 ${v.rows.filter((r) => r.is_active).length}件）`,
      '- 形式: contracts/pose-render.md の「ポーズ定義JSON」（pose-manifest.json）。静止ポーズは poses/<poseId>.json（DBに入る形に正規化済み）',
      `- 背景: ${bgIds.join(', ')}（bg_dev_gradient はアプリ既定のグラデーションで画像なし）${bgMissing.length ? `（未同梱: ${bgMissing.join(', ')}）` : ''}`, '',
      '| scenarioId | 版 | poseId | 背景 | カメラ | 時間帯 | 配信 | 原案の字数 |', '| --- | --- | --- | --- | --- | --- | --- | --- |', ...rows, '',
      '## 検査', '', '- `npm run validate` 相当の検査に合格（DBの制約と同じ規則）', ...v.warnings.map((w) => `- 注意: ${w}`), '',
      `## 描画検証（分身 ${verified}人分）`, '',
      `- 検証に使った分身: ${verified}人分（内容の異なるGVRM）。正式納品に必要な数: 2人分${verified >= 2 ? '（満たしている）' : '（**不足**）'}`,
      ...avatars.duplicates.map((d) => `- 注意: ${d.name} は ${d.sameAs} と同じ内容のため、1人として数えた`), '',
      s.table, '',
      s.clipped ? '- **見切れ・写っていない画像がある**（要確認）' : `- 検証したすべての分身で全身が写真面に収まっている`,
      s.parityNg ? '- 「本番方式との一致度」が低いものは、FEの静止ポーズ適用（renderStill.ts）にVRM 0.0の分身向けの符号反転（回転の x・z）がないため（既知の課題。素材側の問題ではない）' : '- 本番方式の描画とも一致',
      '', '## 取り扱い', '', '- previews/ には分身（個人の素材）の画像が含まれる。リポジトリ・公開URL・SNS・外部のAIサービスに載せない。',
      '- 利用条件の確認が済むまで、静止ポーズJSONと生成したSQLをリポジトリに入れない（contracts/pose-render.md）。', ''];
    fs.writeFileSync(path.join(staging, 'DELIVERY.md'), report.join('\n'));

    // 5) zip（一時ファイルに書いてから確定）
    const zip = new JSZip();
    const addDir = (dir, prefix) => { for (const f of fs.readdirSync(dir).sort()) { const p = path.join(dir, f); if (fs.statSync(p).isDirectory()) addDir(p, `${prefix}${f}/`); else zip.file(`${prefix}${f}`, fs.readFileSync(p)); } };
    addDir(staging, `${name}/`);
    fs.writeFileSync(stagingZip, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));

    // 6) 確定（直前にもう一度、既存と重ならないことを確かめる）
    const finalDir = childOf(root, name);
    const finalZip = childOf(root, `${name}.zip`);
    if (fs.existsSync(finalDir) || fs.existsSync(finalZip)) throw new Error(`作成中に同じ名前の納品物ができました: ${name}。もう一度実行してください。`);
    fs.renameSync(staging, finalDir);
    fs.renameSync(stagingZip, finalZip);
    return { name, dir: finalDir, zip: finalZip, mode, avatarsVerified: verified, duplicates: avatars.duplicates, bgMissing, summary: s };
  } catch (err) {
    safeRemove(staging, root);
    safeRemove(stagingZip, root);
    throw err;
  }
}
