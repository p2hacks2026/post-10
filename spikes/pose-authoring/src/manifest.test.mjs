// node --test src/  （架空のポーズだけを使う）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateManifest, normalizeStaticPose, checkStaticPose } from './manifest.mjs';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'examples', 'delivery-sample');
const sample = () => JSON.parse(fs.readFileSync(path.join(dir, 'pose-manifest.json'), 'utf8'));
const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));

test('サンプルの納品データは合格し、1ポーズ2シチュエーションの2行になる', () => {
  const r = validateManifest(sample(), read);
  assert.deepEqual(r.errors, []);
  assert.equal(r.rows.length, 2);
  assert.deepEqual(r.rows.map((x) => x.display_settings.poseId), ['pose_dev_apose', 'pose_dev_apose']);
  assert.equal(r.rows[1].window_start, '17:00');
  assert.ok(r.rows.every((x) => x.is_active));
});

test('テンプレートは記入前なのでエラーになる', () => {
  const tpl = JSON.parse(fs.readFileSync(path.join(dir, '..', '..', 'templates', 'pose-manifest.template.json'), 'utf8'));
  const r = validateManifest(tpl, () => read('poses/pose_dev_apose.json'));
  assert.ok(r.errors.some((e) => e.includes('記入例のまま')));
});

test('原案121字・時間帯の片側だけ・5分刻みでない時刻・重複版を拒否する', () => {
  const m = sample();
  m.scenarios[0].draftBody = 'あ'.repeat(121);
  m.scenarios[1].windowEnd = null;
  m.scenarios.push({ ...m.scenarios[1], windowStart: '17:03', windowEnd: '18:00' });
  const r = validateManifest(m, read);
  assert.ok(r.errors.some((e) => e.includes('120字以内')));
  assert.ok(r.errors.some((e) => e.includes('両方指定')));
  assert.ok(r.errors.some((e) => e.includes('5分刻み')));
  assert.ok(r.errors.some((e) => e.includes('重複')));
});

test('存在しない poseId・不正な backgroundId・カメラ不足を拒否する', () => {
  const m = sample();
  m.scenarios[0].poseId = 'pose_nothing';
  m.scenarios[1].backgroundId = 'BG-Evening';
  delete m.scenarios[1].camera.referenceModelScale;
  const r = validateManifest(m, read);
  assert.ok(r.errors.some((e) => e.includes('poses にない')));
  assert.ok(r.errors.some((e) => e.includes('backgroundId')));
  assert.ok(r.errors.some((e) => e.includes('referenceModelScale')));
});

test('利用条件が pending のポーズは警告し、登録行は無効になる', () => {
  const m = sample();
  m.poses[0].licenseStatus = 'pending';
  const r = validateManifest(m, read);
  assert.deepEqual(r.errors, []);
  assert.ok(r.warnings.some((w) => w.includes('配信対象外')));
  assert.ok(r.rows.every((x) => !x.is_active));
});

test('抽出メタ情報は捨て、四元数は正規化して小数6桁にする', () => {
  const sp = normalizeStaticPose({ format: 'otuge-static-pose-v1', coordinateSystem: 'vrm1-normalized-humanoid',
    hipsPosition: { yRatio: 0.4579281234, inPlace: true }, bones: { hips: [0, 0, 0, 2], mixamorigFoo: [0, 0, 0, 1] }, sourceClipName: 'x' });
  assert.deepEqual(Object.keys(sp), ['format', 'coordinateSystem', 'hipsPosition', 'bones']);
  assert.deepEqual(sp.bones, { hips: [0, 0, 0, 1] });
  assert.equal(sp.hipsPosition.yRatio, 0.457928);
  assert.deepEqual(checkStaticPose(sp), []);
});
