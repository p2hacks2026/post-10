// 納品物の作成・出力先の安全性・分身の人数判定・候補抽出の再利用条件の回帰テスト。
// 実際の素材は使わない: 一時ディレクトリ、架空のポーズ（examples/delivery-sample）、ダミーのGVRM（乱数のバイト列）、ダミーの描画結果で動かす。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildDelivery } from './pack-core.mjs';
import { checkDeliveryName, childOf, nextFreeName, safeRemove } from './fs-safe.mjs';
import { distinctAvatars, deliveryMode, fileStamp, sameStamp } from './avatars.mjs';

const SAMPLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'examples', 'delivery-sample');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function sandbox(t, { gvrms = 2, sameContent = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pose-authoring-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const data = path.join(dir, 'local-data');
  fs.mkdirSync(path.join(data, 'gvrm'), { recursive: true });
  fs.mkdirSync(path.join(data, 'work'), { recursive: true });
  const draft = path.join(data, 'delivery-draft');
  fs.cpSync(SAMPLE, draft, { recursive: true });
  const bytes = crypto.randomBytes(256);
  const gvrmFiles = [];
  for (let i = 0; i < gvrms; i++) {
    const f = path.join(data, 'gvrm', `dummy${i + 1}.gvrm`);
    fs.writeFileSync(f, sameContent ? bytes : crypto.randomBytes(256));
    gvrmFiles.push(f);
  }
  return { dir, data, manifestFile: path.join(draft, 'pose-manifest.json'), gvrmFiles, delivery: path.join(data, 'delivery') };
}

// ダミーの描画: 1x1 のPNGを書き、check.mjs の runChecks と同じ形の結果を返す
function fakeChecks(outDir, { fail = false } = {}) {
  return async (targets, { gvrms }) => {
    if (fail) throw new Error('描画に失敗（テスト）');
    fs.mkdirSync(outDir, { recursive: true });
    return targets.map((tg) => {
      const sheetFile = path.join(outDir, `${tg.id}_sheet.png`);
      fs.writeFileSync(sheetFile, PNG);
      return { id: tg.id, poseId: tg.poseId, backgroundId: tg.backgroundId, sheetFile, avatars: gvrms.map((g) => {
        const previewFile = path.join(outDir, `${tg.id}_${g.name}.png`);
        fs.writeFileSync(previewFile, PNG);
        return { gvrm: g.name, margins: { top: 10, bottom: 10, left: 10, right: 10 }, clipped: false, empty: false, appParity: { alphaIoU: 0.99 }, previewFile };
      }) };
    });
  };
}

const run = (s, extra = {}) => buildDelivery({ manifestFile: s.manifestFile, dataDir: s.data, workDir: path.join(s.data, 'work'),
  gvrmFiles: s.gvrmFiles, name: 'pose-delivery_20261213', runChecks: fakeChecks(path.join(s.dir, 'checks')), ...extra });
const listDelivery = (s) => (fs.existsSync(s.delivery) ? fs.readdirSync(s.delivery).sort() : []);

test('不適切な納品物の名前を拒否する', () => {
  for (const bad of ['..', '.', '../x', 'a/b', 'a\\b', '', '.hidden', 'x.zip', '/abs', 'a'.repeat(65), 'あ', 'a b']) {
    assert.throws(() => checkDeliveryName(bad), /不正/, bad);
  }
  assert.equal(checkDeliveryName('pose-delivery_20261213'), 'pose-delivery_20261213');
});

test('出力先は必ず delivery の直下になる', (t) => {
  const s = sandbox(t);
  assert.equal(childOf(s.delivery, 'abc'), path.join(fs.realpathSync(s.delivery), 'abc'));
  for (const bad of ['..', '../outside', 'a/b', '']) assert.throws(() => childOf(s.delivery, bad), /直下/);
});

test('safeRemove は親フォルダの外・親そのもの・リンク先を消さない', (t) => {
  const s = sandbox(t);
  const root = path.join(s.data, 'work');
  const outside = path.join(s.dir, 'outside');
  fs.mkdirSync(path.join(outside, 'keep'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'keep', 'file.txt'), 'keep');
  assert.throws(() => safeRemove(root, root), /中止/);
  assert.throws(() => safeRemove(path.join(root, '..'), root), /中止/);
  assert.throws(() => safeRemove(outside, root), /中止/);
  // work の中のリンクが外を指していても、リンクだけを消してリンク先は残す
  const link = path.join(root, 'link');
  fs.symlinkSync(outside, link, 'dir');
  assert.equal(safeRemove(link, root), true);
  assert.ok(fs.existsSync(path.join(outside, 'keep', 'file.txt')));
  // リンクをたどった先（外側）の中身は消さない
  fs.symlinkSync(outside, link, 'dir');
  assert.throws(() => safeRemove(path.join(link, 'keep'), root), /中止/);
  assert.ok(fs.existsSync(path.join(outside, 'keep', 'file.txt')));
  // 中のフォルダは消せる
  fs.mkdirSync(path.join(root, 'candidates', 'thumbs'), { recursive: true });
  assert.equal(safeRemove(path.join(root, 'candidates'), root), true);
  assert.ok(!fs.existsSync(path.join(root, 'candidates')));
});

test('正式納品: 2人分で作成し、納品書に実際の検証数を書く', async (t) => {
  const s = sandbox(t);
  const r = await run(s);
  assert.equal(r.name, 'pose-delivery_20261213');
  assert.equal(r.mode.mode, 'formal');
  assert.deepEqual(listDelivery(s), ['pose-delivery_20261213', 'pose-delivery_20261213.zip']);
  const report = fs.readFileSync(path.join(r.dir, 'DELIVERY.md'), 'utf8');
  assert.match(report, /種別: \*\*正式納品\*\*/);
  assert.match(report, /## 描画検証（分身 2人分）/);
  const cr = JSON.parse(fs.readFileSync(path.join(r.dir, 'check-results.json'), 'utf8'));
  assert.equal(cr.avatarsVerified, 2);
  assert.equal(cr.deliveryMode, 'formal');
  assert.ok(fs.existsSync(path.join(r.dir, 'previews', 'scn_dev_apose_station_r1__dummy2.png')));
  assert.ok(!JSON.stringify(cr).includes(s.dir), '一時ディレクトリの絶対パスを納品物に書かない');
});

test('同日の再納品は連番にし、既存の納品物を消さない', async (t) => {
  const s = sandbox(t);
  const first = await run(s);
  const before = fs.readFileSync(first.zip);
  const second = await run(s);
  const third = await run(s);
  assert.equal(second.name, 'pose-delivery_20261213_2');
  assert.equal(third.name, 'pose-delivery_20261213_3');
  assert.deepEqual(fs.readFileSync(first.zip), before);
  assert.equal(listDelivery(s).length, 6);
});

test('検証に失敗しても前回の納品物を残し、作業中の一時フォルダも残さない', async (t) => {
  const s = sandbox(t);
  const first = await run(s);
  const snapshot = listDelivery(s);
  await assert.rejects(run(s, { runChecks: fakeChecks(path.join(s.dir, 'checks'), { fail: true }) }), /描画に失敗/);
  assert.deepEqual(listDelivery(s), snapshot);
  assert.ok(fs.existsSync(path.join(first.dir, 'DELIVERY.md')));
  // manifest のエラー・名前の不正でも何も変えない
  const broken = JSON.parse(fs.readFileSync(s.manifestFile, 'utf8'));
  broken.scenarios[0].draftBody = 'あ'.repeat(121);
  fs.writeFileSync(s.manifestFile, JSON.stringify(broken));
  await assert.rejects(run(s), /エラーがあるため/);
  fs.cpSync(path.join(SAMPLE, 'pose-manifest.json'), s.manifestFile);
  await assert.rejects(run(s, { name: '../escape' }), /不正/);
  assert.deepEqual(listDelivery(s), snapshot);
  assert.ok(!fs.existsSync(path.join(s.data, 'escape')));
});

test('分身1人分では正式納品を拒否し、何も書き込まない', async (t) => {
  const s = sandbox(t, { gvrms: 1 });
  await assert.rejects(run(s), /2人分での描画検証が必要/);
  assert.deepEqual(listDelivery(s).filter((n) => !n.startsWith('.')), []);
});

test('同じ内容のGVRMを別名で2つ置いても1人として数え、正式納品を拒否する', async (t) => {
  const s = sandbox(t, { gvrms: 2, sameContent: true });
  assert.equal(distinctAvatars(s.gvrmFiles).unique.length, 1);
  await assert.rejects(run(s), /今は 1 人分/);
});

test('仮納品: 1人分でも --provisional なら作成し、検証不足を明記する', async (t) => {
  const s = sandbox(t, { gvrms: 1 });
  const r = await run(s, { provisional: true, name: 'pose-delivery-provisional_20261213' });
  assert.equal(r.mode.mode, 'provisional');
  const report = fs.readFileSync(path.join(r.dir, 'DELIVERY.md'), 'utf8');
  assert.match(report, /仮納品（検証不足）/);
  assert.match(report, /分身 1人分での描画検証/);
  assert.match(report, /正式納品に必要な数: 2人分（\*\*不足\*\*）/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.dir, 'check-results.json'), 'utf8')).avatarsVerified, 1);
});

test('出典未確認（pending）の素材は、正式納品でも配信対象外のまま', async (t) => {
  const s = sandbox(t);
  const m = JSON.parse(fs.readFileSync(s.manifestFile, 'utf8'));
  m.poses[0].licenseStatus = 'pending';
  fs.writeFileSync(s.manifestFile, JSON.stringify(m));
  const r = await run(s);
  const report = fs.readFileSync(path.join(r.dir, 'DELIVERY.md'), 'utf8');
  assert.match(report, /配信対象 0件/);
  assert.match(report, /配信対象外（is_active = false）/);
});

test('deliveryMode の判定', () => {
  assert.equal(deliveryMode(0, false).ok, false);
  assert.equal(deliveryMode(0, true).ok, false);
  assert.equal(deliveryMode(1, false).ok, false);
  assert.equal(deliveryMode(1, true).mode, 'provisional');
  assert.equal(deliveryMode(2, false).mode, 'formal');
  assert.equal(deliveryMode(2, true).complete, true);
});

test('候補抽出の再利用条件: 同名GVRMの差し替え（サイズ・更新日時の変化）を検出する', (t) => {
  const s = sandbox(t, { gvrms: 1 });
  const f = s.gvrmFiles[0];
  const before = fileStamp(f);
  assert.ok(sameStamp(before, fileStamp(f)));
  fs.writeFileSync(f, crypto.randomBytes(300));          // 同名でサイズが変わる
  assert.ok(!sameStamp(before, fileStamp(f)));
  const sized = fileStamp(f);
  fs.writeFileSync(f, crypto.randomBytes(300));          // 同名・同サイズで更新日時だけ変わる
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(f, later, later);
  assert.ok(!sameStamp(sized, fileStamp(f)));
  assert.ok(!sameStamp(undefined, fileStamp(f)), '前回の記録がなければ作り直す');
  assert.ok(!sameStamp({ ...fileStamp(f), name: 'other.gvrm' }, fileStamp(f)));
});

test('nextFreeName は zip だけが残っている名前も使わない', (t) => {
  const s = sandbox(t);
  fs.mkdirSync(s.delivery, { recursive: true });
  fs.writeFileSync(path.join(s.delivery, 'pose-delivery_x.zip'), 'old');
  assert.equal(nextFreeName(s.delivery, 'pose-delivery_x'), 'pose-delivery_x_2');
  assert.equal(fs.readFileSync(path.join(s.delivery, 'pose-delivery_x.zip'), 'utf8'), 'old');
});
