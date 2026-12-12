// #53 の制作ツール（pose-authoring の npm run pack と同じ buildDelivery）が作った納品フォルダを、
// 手で直さずにそのまま登録ツールへ渡せることを確かめる互換テスト。DBには接続しない。
// 実際の素材・分身は使わない: 架空のポーズ（examples/delivery-sample）、乱数のバイト列のダミーGVRM、
// 1x1 のPNGを書くダミーの描画（pack-core.test.mjs と同じ形）で動かす。
// 実行: node --test scripts/poses/pack-compat.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildDelivery } from '../../spikes/pose-authoring/src/pack-core.mjs';
import { planDelivery, generateSql, DeliveryError } from './pose-sql.mjs';
import { SAMPLE_DIR } from './fixtures/delivery.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** デザイナーの local-data と同じ並びの一時フォルダで、pack の処理（buildDelivery）を実行する。 */
async function pack(t, { gvrms = 2, provisional = false, clippedIds = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pose-pack-compat-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const data = path.join(dir, 'local-data');
  for (const sub of ['gvrm', 'work', 'checks']) fs.mkdirSync(path.join(data, sub), { recursive: true });
  const draft = path.join(data, 'delivery-draft');
  fs.cpSync(SAMPLE_DIR, draft, { recursive: true });
  const gvrmFiles = Array.from({ length: gvrms }, (_, i) => {
    const f = path.join(data, 'gvrm', `dummy${i + 1}.gvrm`);
    fs.writeFileSync(f, crypto.randomBytes(256));
    return f;
  });
  const out = path.join(data, 'checks');
  const runChecks = async (targets, { gvrms: avatars }) => targets.map((tg) => {
    const sheetFile = path.join(out, `${tg.id}_sheet.png`);
    fs.writeFileSync(sheetFile, PNG);
    return { id: tg.id, poseId: tg.poseId, backgroundId: tg.backgroundId, sheetFile, avatars: avatars.map((g) => {
      const previewFile = path.join(out, `${tg.id}_${g.name}.png`);
      fs.writeFileSync(previewFile, PNG);
      const clipped = clippedIds.includes(tg.id);
      return { gvrm: g.name, margins: { top: 10, bottom: clipped ? -5 : 10, left: 10, right: 10 }, clipped, empty: false, appParity: { alphaIoU: 0.99 }, previewFile };
    }) };
  });
  const r = await buildDelivery({ manifestFile: path.join(draft, 'pose-manifest.json'), dataDir: data, workDir: path.join(data, 'work'),
    gvrmFiles, name: 'pose-delivery_20261213', provisional, runChecks });
  return path.join(r.dir, 'pose-manifest.json');
}

test('pack の正式納品（分身2人分）を手修正なしで受理し、配信対象のSQLを作れる', async (t) => {
  const manifestFile = await pack(t);
  const before = fs.readdirSync(path.dirname(manifestFile)).sort();
  const plan = planDelivery(manifestFile);
  assert.equal(plan.deliveryMode, 'formal');
  assert.deepEqual(plan.rows.map((r) => [r.pose_id, r.is_active]), [['scn_dev_apose_station', true], ['scn_dev_apose_evening', true]]);
  assert.equal(new Set(plan.rows.map((r) => JSON.stringify(r.display_settings.staticPose))).size, 1, '同じ骨格を2つのシナリオが参照する');
  assert.match(generateSql(plan), /納品の種別: 正式納品（formal）/);
  assert.deepEqual(fs.readdirSync(path.dirname(manifestFile)).sort(), before, '納品フォルダを書き換えない');
});

test('pack の仮納品（分身1人分）は既定で拒否し、--allow-provisional では全件配信対象外', async (t) => {
  const manifestFile = await pack(t, { gvrms: 1, provisional: true });
  assert.throws(() => planDelivery(manifestFile), (err) => err instanceof DeliveryError && /仮納品.*登録しません/.test(err.errors.join()));
  const plan = planDelivery(manifestFile, { allowProvisional: true });
  assert.equal(plan.deliveryMode, 'provisional');
  assert.equal(plan.summary.active, 0);
});

test('pack の正式納品でも --allow-provisional なら確認用として全件配信対象外', async (t) => {
  const manifestFile = await pack(t);
  const plan = planDelivery(manifestFile, { allowProvisional: true });
  assert.equal(plan.deliveryMode, 'formal');
  assert.equal(plan.summary.active, 0);
  assert.ok(plan.rows.every((r) => !r.is_active && r.reasons.includes('確認用の登録（--allow-provisional）')));
});

test('pack で見切れと判定されたシナリオは配信対象外', async (t) => {
  const manifestFile = await pack(t, { clippedIds: ['scn_dev_apose_evening_r1'] });
  const plan = planDelivery(manifestFile);
  assert.deepEqual(plan.rows.map((r) => [r.pose_id, r.is_active]), [['scn_dev_apose_station', true], ['scn_dev_apose_evening', false]]);
});

test('pack の正式納品から検証記録を除くと、配信対象にできない', async (t) => {
  const manifestFile = await pack(t);
  fs.rmSync(path.join(path.dirname(manifestFile), 'check-results.json'));
  assert.throws(() => planDelivery(manifestFile), (err) => err instanceof DeliveryError && /検証記録（check-results.json）がありません/.test(err.errors.join()));
  assert.equal(planDelivery(manifestFile, { allowProvisional: true }).summary.active, 0);
});
