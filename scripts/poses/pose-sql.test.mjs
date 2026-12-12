// build-pose-sql の単体テスト（DBに接続しない）。実行: node --test scripts/poses/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { planDelivery, generateSql, sqlString, DeliveryError } from './pose-sql.mjs';
import { makeDelivery, checksFor, otherPose, scenario, writeJson, tmpDir, HERE, REPO_ROOT } from './fixtures/delivery.mjs';

const errorsOf = (fn) => {
  try { fn(); } catch (err) { if (err instanceof DeliveryError) return err.errors; throw err; }
  assert.fail('DeliveryError になるはず');
};

test('正常な正式納品: 1ポーズ2シナリオがそのまま配信対象になる', (t) => {
  const d = makeDelivery(t);
  const plan = planDelivery(d.manifestFile);
  assert.equal(plan.deliveryMode, 'formal');
  assert.deepEqual(plan.rows.map((r) => [r.pose_id, r.revision, r.is_active]), [['scn_dev_apose_station', 1, true], ['scn_dev_apose_evening', 1, true]]);
  assert.equal(plan.summary.poses, 1);
  assert.equal(plan.summary.scenarios, 2);
  const sql = generateSql(plan);
  assert.match(sql, /^BEGIN ISOLATION LEVEL READ COMMITTED;$/m);
  assert.match(sql, /^COMMIT;$/m);
  assert.ok(sql.indexOf('BEGIN ISOLATION LEVEL READ COMMITTED;') < sql.indexOf('INSERT INTO public.pose_versions') && sql.indexOf('INSERT INTO public.pose_versions') < sql.indexOf('COMMIT;'));
  assert.match(sql, /ON CONFLICT \(pose_id, revision\) DO NOTHING/);
  assert.doesNotMatch(sql, /DELETE|TRUNCATE|DROP TABLE/i, '既存データを削除しない');
  assert.ok(!sql.includes(d.dir), '納品フォルダの絶対パスをSQLに書かない');
});

test('1つのポーズに3つ目のシナリオを追加できる', (t) => {
  const d = makeDelivery(t, { edit: (m) => m.scenarios.push(scenario(m, { scenarioId: 'scn_dev_apose_night', windowStart: '21:00', windowEnd: '01:55' })) });
  const plan = planDelivery(d.manifestFile);
  assert.equal(plan.summary.poses, 1);
  assert.equal(plan.summary.scenarios, 3);
  assert.equal(new Set(plan.rows.map((r) => JSON.stringify(r.display_settings.staticPose))).size, 1);
  assert.equal(plan.rows[2].window_start, '21:00');
});

test('仮納品は既定で拒否し、--allow-provisional ならすべて配信対象外', (t) => {
  const d = makeDelivery(t, { checksOpts: { mode: 'provisional', avatars: 1 } });
  assert.match(errorsOf(() => planDelivery(d.manifestFile)).join(), /仮納品.*登録しません/);
  const plan = planDelivery(d.manifestFile, { allowProvisional: true });
  assert.equal(plan.deliveryMode, 'provisional');
  assert.ok(plan.rows.every((r) => !r.is_active && r.reasons.includes('仮納品')));
  assert.equal(plan.summary.active, 0);
});

test('検証記録がなければ正式納品として扱わない', (t) => {
  const d = makeDelivery(t, { checks: false });
  assert.match(errorsOf(() => planDelivery(d.manifestFile)).join(), /検証記録（check-results.json）がありません/);
  const plan = planDelivery(d.manifestFile, { allowProvisional: true });
  assert.equal(plan.deliveryMode, 'unverified');
  assert.ok(plan.rows.every((r) => !r.is_active && r.reasons.includes('検証記録なし')));
});

test('検証記録に種別がない・正式なのに1人分・シナリオの結果がない場合は拒否する', (t) => {
  const noMode = makeDelivery(t, { edit: () => {}, checks: { results: [] } });
  assert.match(errorsOf(() => planDelivery(noMode.manifestFile)).join(), /納品の種別（deliveryMode）がありません/);
  const one = makeDelivery(t, { checksOpts: { mode: 'formal', avatars: 1 } });
  assert.match(errorsOf(() => planDelivery(one.manifestFile)).join(), /検証した分身が 1 人分/);
  const stale = makeDelivery(t);
  const m = JSON.parse(fs.readFileSync(stale.manifestFile, 'utf8'));
  m.scenarios.push(scenario(m, { scenarioId: 'scn_added_after_pack' }));
  writeJson(stale.manifestFile, m);
  assert.match(errorsOf(() => planDelivery(stale.manifestFile)).join(), /scn_added_after_pack rev1: 検証記録にこのシナリオの描画結果がありません/);
});

test('不正なJSON（manifest・静止ポーズ・検証記録）は拒否する', (t) => {
  const a = makeDelivery(t);
  fs.writeFileSync(a.manifestFile, '{ "manifestVersion": 1, ');
  assert.match(errorsOf(() => planDelivery(a.manifestFile)).join(), /pose-manifest.json がJSONとして正しくありません/);
  const b = makeDelivery(t);
  fs.writeFileSync(path.join(b.dir, 'poses', 'pose_dev_apose.json'), '{ bones: }');
  assert.match(errorsOf(() => planDelivery(b.manifestFile)).join(), /JSONとして正しくありません/);
  const c = makeDelivery(t);
  fs.writeFileSync(path.join(c.dir, 'check-results.json'), 'not json');
  assert.match(errorsOf(() => planDelivery(c.manifestFile)).join(), /check-results.json がJSONとして正しくありません/);
});

test('静止ポーズJSONが無い・納品フォルダの外を指す場合は拒否する', (t) => {
  const a = makeDelivery(t);
  fs.rmSync(path.join(a.dir, 'poses', 'pose_dev_apose.json'));
  assert.match(errorsOf(() => planDelivery(a.manifestFile)).join(), /staticPoseFile を読めない.*ファイルがありません/);
  const outside = path.join(tmpDir(t), 'outside.json');
  fs.copyFileSync(path.join(makeDelivery(t).dir, 'poses', 'pose_dev_apose.json'), outside);
  for (const ref of ['../outside.json', outside]) {
    const b = makeDelivery(t, { edit: (m) => { m.poses[0].staticPoseFile = ref; } });
    assert.match(errorsOf(() => planDelivery(b.manifestFile)).join(), /納品フォルダの外/, ref);
  }
  const c = makeDelivery(t, { edit: (m, dir) => { fs.symlinkSync(outside, path.join(dir, 'poses', 'link.json')); m.poses[0].staticPoseFile = 'poses/link.json'; } });
  assert.match(errorsOf(() => planDelivery(c.manifestFile)).join(), /納品フォルダの外/, 'シンボリックリンクで外を指す');
});

test('同じ poseId を骨格の違う2つの素材として書くとエラー', (t) => {
  const d = makeDelivery(t, { edit: (m, dir) => {
    writeJson(path.join(dir, 'poses', 'other.json'), otherPose());
    m.poses.push({ ...m.poses[0], staticPoseFile: 'poses/other.json' });
  } });
  assert.match(errorsOf(() => planDelivery(d.manifestFile)).join(), /poseId が重複/);
});

test('出典未確認（pending）の素材のシナリオは必ず配信対象外', (t) => {
  const d = makeDelivery(t, { edit: (m) => { m.poses[0].licenseStatus = 'pending'; } });
  const plan = planDelivery(d.manifestFile);
  assert.ok(plan.rows.every((r) => !r.is_active && r.reasons.some((x) => x.startsWith('出典未確認'))));
  assert.deepEqual(plan.summary.licensePending, ['pose_dev_apose']);
  assert.match(generateSql(plan), /'scn_dev_apose_station', 1, .*, false, NULL, NULL\)/);
});

test('背景画像の不足: 画像が無い背景のシナリオは配信対象外。FEに組み込み済みの指定・納品物の画像があれば配信対象', (t) => {
  const edit = (m) => { m.scenarios[0].backgroundId = 'bg_test_park'; };
  const missing = makeDelivery(t, { edit });
  const p1 = planDelivery(missing.manifestFile);
  assert.deepEqual(p1.rows.map((r) => r.is_active), [false, true]);
  assert.ok(p1.rows[0].reasons.includes('背景画像なし（bg_test_park）'));
  assert.equal(p1.summary.backgrounds.bg_test_park.kind, 'missing');
  assert.equal(p1.summary.backgrounds.bg_dev_gradient.kind, 'builtin', '既定の背景は画像が無くてよい');
  assert.ok(p1.warnings.some((w) => w.includes('bg_test_park')));
  assert.equal(planDelivery(missing.manifestFile, { knownBackgrounds: ['bg_test_park'] }).rows[0].is_active, true);
  const delivered = makeDelivery(t, { edit: (m, dir) => { edit(m); fs.mkdirSync(path.join(dir, 'backgrounds')); fs.writeFileSync(path.join(dir, 'backgrounds', 'bg_test_park.png'), 'png'); } });
  const p2 = planDelivery(delivered.manifestFile);
  assert.equal(p2.rows[0].is_active, true);
  assert.deepEqual(p2.summary.backgrounds.bg_test_park, { kind: 'delivered', file: 'bg_test_park.png' });
});

test('描画検証で見切れた分身があるシナリオは配信対象外', (t) => {
  const d = makeDelivery(t, { checksOpts: { clipped: ['scn_dev_apose_evening'] } });
  assert.deepEqual(planDelivery(d.manifestFile).rows.map((r) => r.is_active), [true, false]);
});

test('同じシナリオの複数の版を同時に入れると、最新の有効版だけが配信対象', (t) => {
  const d = makeDelivery(t, { edit: (m) => {
    m.scenarios.push(scenario(m, { revision: 2, draftBody: '版2の原案。' }), scenario(m, { revision: 3, draftBody: '版3の原案。', active: false }));
  } });
  const plan = planDelivery(d.manifestFile);
  const st = plan.rows.filter((r) => r.pose_id === 'scn_dev_apose_station').map((r) => [r.revision, r.is_active]);
  assert.deepEqual(st, [[1, false], [2, true], [3, false]]);
});

test('日本語・改行・引用符・バックスラッシュ・絵文字を安全にSQLへ埋め込む', (t) => {
  const tricky = "朝の'改札'で\n深呼吸。\"引用\" \\n $$ $otuge$ ; DROP TABLE x; -- 🌅";
  const d = makeDelivery(t, { edit: (m) => { m.scenarios[0].description = tricky; } });
  const sql = generateSql(planDelivery(d.manifestFile));
  assert.ok(sql.includes(sqlString(tricky)));
  assert.equal(sqlString("a'b"), "'a''b'");
  assert.equal(sqlString('a\\b'), "'a\\b'", 'standard_conforming_strings = on ではバックスラッシュはそのまま');
  assert.match(sql, /SET LOCAL standard_conforming_strings = on;/);
  assert.throws(() => sqlString('a\0b'), /NUL/);
});

test('同じ入力からは同じSQLを生成する（場所・時刻に依存しない）', (t) => {
  const a = makeDelivery(t);
  const b = makeDelivery(t);
  const s1 = generateSql(planDelivery(a.manifestFile));
  const s2 = generateSql(planDelivery(a.manifestFile));
  const s3 = generateSql(planDelivery(b.manifestFile));
  assert.equal(s1, s2);
  assert.equal(s1, s3, '別の場所に展開しても同じ');
  assert.doesNotMatch(s1, /20\d\d-\d\d-\d\dT/, '生成日時を入れない');
  const c = makeDelivery(t, { edit: (m) => { m.scenarios[1].draftBody += '！'; } });
  assert.notEqual(s1.match(/入力の指紋.*: (\w+)/)[1], generateSql(planDelivery(c.manifestFile)).match(/入力の指紋.*: (\w+)/)[1]);
});

test('validateManifest の検査（原案121字など）でエラーがあればSQLを作らない', (t) => {
  const d = makeDelivery(t, { edit: (m) => { m.scenarios[0].draftBody = 'あ'.repeat(121); m.scenarios[1].windowStart = '17:03'; } });
  const errors = errorsOf(() => planDelivery(d.manifestFile));
  assert.ok(errors.some((e) => e.includes('120字以内')));
  assert.ok(errors.some((e) => e.includes('5分刻み')));
});

// ---- CLI ----
const CLI = path.join(HERE, 'build-pose-sql.mjs');
const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: REPO_ROOT });

test('CLI: 実行結果に件数・配信対象外の理由・背景・保存先を表示し、上書きは --force のときだけ', (t) => {
  const d = makeDelivery(t, { edit: (m) => { m.poses[0].licenseStatus = 'pending'; } });
  const out = path.join(tmpDir(t), 'register-poses.sql');
  const r = cli('--manifest', d.manifestFile, '--out', out);
  assert.equal(r.status, 0, r.stderr);
  for (const s of ['ポーズ（素材）: 1件', 'シナリオ: 2件', '配信対象の予定: 0件', '配信対象外: 2件', '出典未確認（licenseStatus が confirmed ではない）: 2件', '出典未確認の素材: 1件', '背景素材の不足: なし', `SQLを保存しました: ${out}`]) assert.ok(r.stdout.includes(s), s);
  assert.equal(cli('--manifest', d.manifestFile, '--out', out).status, 2);
  assert.equal(cli('--manifest', d.manifestFile, '--out', out, '--force').status, 0);
});

test('CLI: エラーがあればSQLファイルを作らず、終了コード1', (t) => {
  const d = makeDelivery(t, { checks: false });
  const out = path.join(tmpDir(t), 'register-poses.sql');
  const r = cli('--manifest', d.manifestFile, '--out', out);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /SQLは作っていません/);
  assert.ok(!fs.existsSync(out));
});

test('CLI: リポジトリの中でGitの管理対象になる場所には出力しない', (t) => {
  const d = makeDelivery(t);
  const r = cli('--manifest', d.manifestFile, '--out', path.join(REPO_ROOT, 'docs', 'register-poses.sql'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Gitの管理対象になりえます/);
  assert.ok(!fs.existsSync(path.join(REPO_ROOT, 'docs', 'register-poses.sql')));
});

test('CLI: マニフェストのみの検証で配信対象を表示する', (t) => {
  const d = makeDelivery(t, { checks: false });
  const result = cli('--manifest', d.manifestFile, '--manifest-only', '--validate-only');
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /scn_dev_apose_station rev1 \/ pose_dev_apose/);
  assert.doesNotMatch(result.stdout, /SQLを保存/);
});

test('原案の日時、マークアップ、未置換テンプレートを拒否し、短い原案は許容する', (t) => {
  for (const body of ['１２月３日 １７：００、寝ている。', '午後3時に寝ている。', '{{予言原案}}', '**寝ている。**', '行1\n行2']) {
    const d = makeDelivery(t, { edit: (m) => { m.scenarios[0].draftBody = body; } });
    assert.ok(errorsOf(() => planDelivery(d.manifestFile)).some((e) => e.includes('scenarios[0].draftBody')));
  }
  const d = makeDelivery(t, { edit: (m) => { m.scenarios[0].draftBody = '寝ている。'; } });
  assert.equal(planDelivery(d.manifestFile).summary.active, 2);
});

test('参照不整合、シナリオ版の重複、不正なボーンと四元数を拒否する', (t) => {
  const d = makeDelivery(t, { edit: (m, dir) => {
    m.scenarios.push(scenario(m, { poseId: 'pose_missing' }));
    const invalidPose = otherPose();
    invalidPose.bones.unknown = [0, 0, 0, 1];
    invalidPose.bones.hips = [0, 0, 0, 2];
    writeJson(path.join(dir, 'poses', 'pose_dev_apose.json'), invalidPose);
  } });
  const errors = errorsOf(() => planDelivery(d.manifestFile)).join('\n');
  for (const message of ['pose_missing', '重複', 'unknown', 'hips の四元数']) assert.ok(errors.includes(message), errors);
});

test('過大な入力と丸め後に無効になるカメラを拒否する', (t) => {
  const oversized = makeDelivery(t, { edit: (m) => { m.scenarios[0].description = 'x'.repeat(1024 * 1024); } });
  assert.match(errorsOf(() => planDelivery(oversized.manifestFile)).join('\n'), /1 MiB/);
  const invalidCamera = makeDelivery(t, { edit: (m) => { m.scenarios[0].camera.near = 1e-8; } });
  assert.match(errorsOf(() => planDelivery(invalidCamera.manifestFile)).join('\n'), /scenarios\[0\].display_settings.*near/);
});
