// build-pose-sql の単体テスト（DBに接続しない）。実行: node --test scripts/poses/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { planDelivery, generateSql, sqlString, DeliveryError, checkFormalResult, RERUN_PACK, FORCED_INACTIVE_REASON } from './pose-sql.mjs';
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

test('--allow-provisional は正式納品の形式でも全件を配信対象外にする（出典確認済み・背景あり・分身2人分でも）', (t) => {
  // 既定背景（bg_dev_gradient）と、納品物に画像がある背景の両方を含める
  const d = makeDelivery(t, { edit: (m, dir) => {
    m.scenarios[1].backgroundId = 'bg_test_room';
    fs.mkdirSync(path.join(dir, 'backgrounds'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'backgrounds', 'bg_test_room.png'), 'png');
  } });
  assert.ok(d.manifest.poses.every((p) => p.licenseStatus === 'confirmed'), '前提: 出典確認済み');
  const normal = planDelivery(d.manifestFile);
  assert.equal(normal.summary.active, 2, '通常の正式登録では配信対象になる（既存の流れを維持）');
  assert.equal(normal.summary.forcedInactive, false);

  const plan = planDelivery(d.manifestFile, { allowProvisional: true });
  assert.equal(plan.deliveryMode, 'formal');
  assert.equal(plan.summary.forcedInactive, true);
  assert.equal(plan.summary.active, 0);
  assert.ok(plan.rows.every((r) => !r.is_active && r.reasons.length === 1 && r.reasons[0] === FORCED_INACTIVE_REASON));
  assert.deepEqual(plan.summary.inactiveReasons, { [FORCED_INACTIVE_REASON]: 2 });
  assert.deepEqual(plan.summary.backgrounds.bg_test_room, { kind: 'scenario', unusedFile: 'bg_test_room.png' });
  assert.ok(plan.warnings.some((w) => /正式納品の形式ですが、--allow-provisional のため確認用/.test(w)));
  assert.equal(plan.digest, normal.digest, '入力の指紋は同じ（違うのは登録のしかただけ）');

  const sql = generateSql(plan, { options: { allowProvisional: true } });
  assert.match(sql, /^-- 納品の種別: 正式納品の形式（--allow-provisional のため確認用。すべて配信対象外）（formal）  生成時のオプション: --allow-provisional$/m);
  assert.match(sql, /^-- 確認用の登録: 新しく登録する行はすべて is_active = false。登録済みの行の is_active は変えない/m);
  assert.match(sql, /登録時に配信対象 0件、配信対象外 2件/);
  assert.doesNotMatch(sql.slice(sql.indexOf('INSERT INTO otuge_pose_import'), sql.indexOf('-- 1. ')), /, true, /, 'SQLの入力行はすべて is_active = false');
  assert.doesNotMatch(generateSql(normal), /確認用の登録/);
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
  assert.match(errorsOf(() => planDelivery(stale.manifestFile)).join(), /scn_added_after_pack rev1: 検証記録にこのシナリオの描画検証結果がありません.*npm run pack をもう一度実行/);
});

// ---- 正式納品の検証記録と manifest の突き合わせ ----
// edit(checks) で、正しく作った検証記録の一部を壊して試す
const formalWith = (t, edit, deliveryEdit) => {
  const base = makeDelivery(t, { edit: deliveryEdit });
  const m = JSON.parse(fs.readFileSync(base.manifestFile, 'utf8'));
  const checks = checksFor(m);
  edit(checks);
  writeJson(path.join(base.dir, 'check-results.json'), checks);
  return base.manifestFile;
};
const rejectsWithRerun = (file, re) => {
  const errors = errorsOf(() => planDelivery(file));
  assert.match(errors.join('\n'), re);
  assert.equal(errors.at(-1), RERUN_PACK, '最後に npm run pack のやり直しを案内する');
  return errors;
};

test('検証記録の整合: 正しい正式納品の形はそのまま通る（既存の形式と互換）', (t) => {
  const plan = planDelivery(formalWith(t, () => {}));
  assert.equal(plan.summary.active, 2);
  const fixture = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'check-results.formal.json'), 'utf8'));
  const d = makeDelivery(t, { checks: fixture });
  assert.equal(planDelivery(d.manifestFile).summary.active, 2, 'pack が書く形（fixtures/check-results.formal.json）で通る');
});

test('検証記録の整合: poseId が manifest の素材と違えばエラー', (t) => {
  rejectsWithRerun(formalWith(t, (c) => { c.results[0].poseId = 'pose_other'; }), /scn_dev_apose_station rev1: 検証記録の素材（poseId: "pose_other"）が manifest の素材（pose_dev_apose）と違います/);
  rejectsWithRerun(formalWith(t, (c) => { delete c.results[1].poseId; }), /scn_dev_apose_evening rev1: 検証記録の素材（poseId: undefined）/);
});

test('検証記録の整合: backgroundId が manifest の背景と違えばエラー', (t) => {
  rejectsWithRerun(formalWith(t, (c) => { c.results[0].backgroundId = 'bg_test_old'; }), /検証記録の背景（backgroundId: "bg_test_old"）が manifest の背景（bg_dev_gradient）と違います/);
  // manifest 側だけ背景を変えた（pack の後に manifest を書き換えた）場合
  const m = makeDelivery(t);
  const manifest = JSON.parse(fs.readFileSync(m.manifestFile, 'utf8'));
  manifest.scenarios[1].backgroundId = 'bg_test_park';
  writeJson(m.manifestFile, manifest);
  rejectsWithRerun(m.manifestFile, /scn_dev_apose_evening rev1: 検証記録の背景（backgroundId: "bg_dev_gradient"）が manifest の背景（bg_test_park）と違います/);
});

test('検証記録の整合: 異なるGVRM名の結果が2件以上ないとエラー（同じ名前の2件・名前なしは数えない）', (t) => {
  rejectsWithRerun(formalWith(t, (c) => { c.results[0].avatars[1].gvrm = c.results[0].avatars[0].gvrm; }), /scn_dev_apose_station rev1: 異なる分身での描画検証結果が 1 人分しかありません/);
  rejectsWithRerun(formalWith(t, (c) => { c.results[0].avatars.pop(); }), /異なる分身での描画検証結果が 1 人分しかありません/);
  rejectsWithRerun(formalWith(t, (c) => { c.results[0].avatars[1].gvrm = ''; }), /avatars\[1\] に分身のファイル名（gvrm）がありません/);
  rejectsWithRerun(formalWith(t, (c) => { delete c.results[0].avatars; }), /分身ごとの結果（avatars）がありません/);
  const three = planDelivery(formalWith(t, (c) => { c.results[0].avatars.push({ ...c.results[0].avatars[0], gvrm: 'fixture_avatar_c.gvrm' }); }));
  assert.equal(three.rows[0].is_active, true, '3人分でも通る');
});

test('検証記録の整合: avatars の各要素の形式と、clipped・empty が true/false であること', (t) => {
  rejectsWithRerun(formalWith(t, (c) => { delete c.results[0].avatars[0].clipped; }), /avatars\[0\] の clipped が true\/false ではありません（値がない）/);
  rejectsWithRerun(formalWith(t, (c) => { c.results[1].avatars[1].empty = 'false'; }), /scn_dev_apose_evening rev1: 検証記録の avatars\[1\] の empty が true\/false ではありません（"false"）/);
  rejectsWithRerun(formalWith(t, (c) => { c.results[0].avatars[0].clipped = null; }), /clipped が true\/false ではありません（null）/);
  rejectsWithRerun(formalWith(t, (c) => { c.results[0].avatars[0] = 'fixture_avatar_a.gvrm'; }), /avatars\[0\] が正しい形式ではありません/);
  const emptyTrue = planDelivery(formalWith(t, (c) => { c.results[0].avatars[1].empty = true; }));
  assert.deepEqual(emptyTrue.rows.map((r) => r.is_active), [false, true], 'empty: true は形式どおりなので、配信対象外（エラーではない）');
});

test('検証記録の整合: 同じシナリオID・版の結果が重複すればエラー。results が無い・id が無い場合もエラー', (t) => {
  rejectsWithRerun(formalWith(t, (c) => { c.results.push(structuredClone(c.results[0])); }), /検証記録に scn_dev_apose_station_r1 の描画検証結果が重複しています/);
  rejectsWithRerun(formalWith(t, (c) => { delete c.results; }), /描画検証の結果（results）がありません/);
  rejectsWithRerun(formalWith(t, (c) => { delete c.results[1].id; }), /results\[1\] にシナリオの識別子（id）がありません/);
});

test('検証記録の整合: 不整合があればCLIはSQLを作らず、npm run pack のやり直しを案内する', (t) => {
  const file = formalWith(t, (c) => { c.results[0].poseId = 'pose_other'; });
  const out = path.join(tmpDir(t), 'register-poses.sql');
  const r = spawnSync(process.execPath, [path.join(HERE, 'build-pose-sql.mjs'), '--manifest', file, '--out', out], { encoding: 'utf8', cwd: REPO_ROOT });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /SQLは作っていません/);
  assert.match(r.stderr, /npm run pack をもう一度実行/);
  assert.ok(!fs.existsSync(out));
});

test('checkFormalResult: 単体でも、正しい結果は問題なし・見切れは clipped として返す', () => {
  const row = { pose_id: 'scn_a', revision: 1, display_settings: { poseId: 'pose_a', backgroundId: 'bg_a' } };
  const ok = { id: 'scn_a_r1', poseId: 'pose_a', backgroundId: 'bg_a', avatars: [{ gvrm: 'a.gvrm', clipped: false, empty: false }, { gvrm: 'b.gvrm', clipped: true, empty: false }] };
  assert.deepEqual(checkFormalResult(row, ok), { errors: [], clipped: true });
  assert.equal(checkFormalResult(row, undefined).errors.length, 1);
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

test('背景: 個別の背景画像が無いことだけでは配信対象外にしない（FEの抽象背景。共通ID・以前の既定値・シナリオ固有のIDのどれでも）', (t) => {
  for (const id of ['bg_cheki_abstract', 'bg_dev_gradient', 'bg_test_park']) {
    const d = makeDelivery(t, { edit: (m) => { m.scenarios[0].backgroundId = id; } });
    const p = planDelivery(d.manifestFile);
    assert.deepEqual(p.rows.map((r) => r.is_active), [true, true], id);
    assert.ok(!p.rows.some((r) => r.reasons.some((x) => x.includes('背景'))), id);
    assert.ok(!p.warnings.some((w) => w.includes('背景')), id);
  }
  const d = makeDelivery(t, { edit: (m) => { m.scenarios[0].backgroundId = 'bg_test_park'; } });
  const p = planDelivery(d.manifestFile);
  assert.deepEqual(p.summary.backgrounds, { bg_dev_gradient: { kind: 'builtin' }, bg_test_park: { kind: 'scenario' } });
  // 以前の --known-backgrounds は受け付けるが結果は変わらない（警告だけ）
  const k = planDelivery(d.manifestFile, { knownBackgrounds: ['bg_test_park'] });
  assert.deepEqual(k.rows.map((r) => r.is_active), [true, true]);
  assert.ok(k.warnings.some((w) => w.includes('--known-backgrounds は不要')));
  assert.match(errorsOf(() => planDelivery(d.manifestFile, { knownBackgrounds: ['BG-bad'] })).join(), /--known-backgrounds の背景IDが不正/);
  // 納品物に背景画像が入っていても使われない（警告）。配信対象の判定は変わらない
  const withFile = makeDelivery(t, { edit: (m, dir) => { m.scenarios[0].backgroundId = 'bg_test_park'; fs.mkdirSync(path.join(dir, 'backgrounds')); fs.writeFileSync(path.join(dir, 'backgrounds', 'bg_test_park.png'), 'png'); } });
  const p2 = planDelivery(withFile.manifestFile);
  assert.equal(p2.rows[0].is_active, true);
  assert.deepEqual(p2.summary.backgrounds.bg_test_park, { kind: 'scenario', unusedFile: 'bg_test_park.png' });
  assert.ok(p2.warnings.some((w) => /bg_test_park.png）は使われません/.test(w)));
});

test('背景が抽象背景になっても、ほかの配信条件（出典・見切れ・正式納品・確認用の登録）は維持する', (t) => {
  const edit = (m) => { for (const s of m.scenarios) s.backgroundId = 'bg_cheki_abstract'; };
  assert.equal(planDelivery(makeDelivery(t, { edit }).manifestFile).summary.active, 2);
  assert.equal(planDelivery(makeDelivery(t, { edit: (m) => { edit(m); m.poses[0].licenseStatus = 'pending'; } }).manifestFile).summary.active, 0, '出典未確認');
  assert.deepEqual(planDelivery(makeDelivery(t, { edit, checksOpts: { clipped: ['scn_dev_apose_evening'] } }).manifestFile).rows.map((r) => r.is_active), [true, false], '見切れ');
  assert.match(errorsOf(() => planDelivery(makeDelivery(t, { edit, checksOpts: { mode: 'provisional', avatars: 1 } }).manifestFile)).join(), /仮納品/);
  assert.match(errorsOf(() => planDelivery(makeDelivery(t, { edit, checks: false }).manifestFile)).join(), /検証記録/);
  assert.equal(planDelivery(makeDelivery(t, { edit }).manifestFile, { allowProvisional: true }).summary.active, 0, '確認用の登録');
  // 検証記録と manifest の背景IDの不一致は、背景方式に関係なく納品物の作り直しを求める（pack の後の書き換えの検出）
  const changed = makeDelivery(t, { edit });
  const m = JSON.parse(fs.readFileSync(changed.manifestFile, 'utf8')); m.scenarios[0].backgroundId = 'bg_test_park';
  fs.writeFileSync(changed.manifestFile, JSON.stringify(m));
  assert.match(errorsOf(() => planDelivery(changed.manifestFile)).join(), /検証記録の背景/);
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
  for (const s of ['ポーズ（素材）: 1件', 'シナリオ: 2件', '配信対象の予定: 0件', '配信対象外: 2件', '出典未確認（licenseStatus が confirmed ではない）: 2件', '出典未確認の素材: 1件', '背景: FEの抽象背景（オツゲIDで背景と切り出し位置が決まる）。backgroundId は互換のため記録: bg_dev_gradient（以前の既定値）', `SQLを保存しました: ${out}`]) assert.ok(r.stdout.includes(s), s);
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

test('CLI: --manifest-only は廃止。検証記録なしでは --validate-only でも --out でも受け付けない', (t) => {
  const d = makeDelivery(t, { checks: false });
  const out = path.join(tmpDir(t), 'register-poses.sql');
  for (const args of [['--manifest-only', '--validate-only'], ['--manifest-only', '--out', out], ['--manifest-only', '--allow-provisional', '--out', out]]) {
    const r = cli('--manifest', d.manifestFile, ...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /--manifest-only は廃止/);
    assert.doesNotMatch(r.stdout, /配信対象の予定/);
  }
  assert.ok(!fs.existsSync(out), 'SQLを作らない');
});

test('CLI: 検証記録なしは配信対象にできない（--validate-only はエラー、--allow-provisional は全件配信対象外）', (t) => {
  const d = makeDelivery(t, { checks: false });
  const v = cli('--manifest', d.manifestFile, '--validate-only');
  assert.equal(v.status, 1);
  assert.match(v.stderr, /検証記録（check-results.json）がありません/);
  assert.doesNotMatch(v.stdout, /正式納品/);
  const out = path.join(tmpDir(t), 'register-poses.sql');
  const p = cli('--manifest', d.manifestFile, '--allow-provisional', '--out', out);
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /納品の種別: 検証記録なし（すべて配信対象外）/);
  assert.match(p.stdout, /配信対象の予定: 0件/);
  const sql = fs.readFileSync(out, 'utf8');
  assert.match(sql, /納品の種別: 検証記録なし（すべて配信対象外）（unverified）/);
  assert.doesNotMatch(sql.slice(sql.indexOf('INSERT INTO otuge_pose_import'), sql.indexOf('-- 1. ')), /, true, /, 'SQLの入力行はすべて is_active = false');
});

test('CLI: 仮納品は --validate-only でも配信対象として表示しない', (t) => {
  const d = makeDelivery(t, { checksOpts: { mode: 'provisional', avatars: 1 } });
  const r = cli('--manifest', d.manifestFile, '--validate-only');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /仮納品.*登録しません/);
  const ok = cli('--manifest', d.manifestFile, '--validate-only', '--allow-provisional');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /納品の種別: 仮納品（すべて配信対象外）/);
  assert.match(ok.stdout, /配信対象の予定: 0件/);
});

test('CLI: 正式納品の形式に --allow-provisional を付けると、表示・SQLとも確認用（全件配信対象外）になる', (t) => {
  const d = makeDelivery(t);
  const normal = cli('--manifest', d.manifestFile, '--validate-only');
  assert.equal(normal.status, 0, normal.stderr);
  assert.match(normal.stdout, /^納品の種別: 正式納品$/m);
  assert.match(normal.stdout, /配信対象の予定: 2件/);

  const v = cli('--manifest', d.manifestFile, '--validate-only', '--allow-provisional');
  assert.equal(v.status, 0, v.stderr);
  assert.match(v.stdout, /^納品の種別: 正式納品の形式（--allow-provisional のため確認用。すべて配信対象外）$/m);
  assert.match(v.stdout, /配信対象の予定: 0件/);
  assert.match(v.stdout, /確認用の登録（--allow-provisional）: 2件/);
  assert.doesNotMatch(v.stdout, /^ {2}- scn_\w+ rev\d+ \/ pose_/m, '配信対象の一覧を出さない');

  const out = path.join(tmpDir(t), 'register-poses.sql');
  const p = cli('--manifest', d.manifestFile, '--allow-provisional', '--out', out);
  assert.equal(p.status, 0, p.stderr);
  assert.equal(p.stdout.split('\nSQLを保存しました')[0].trimEnd(), v.stdout.trimEnd(), '--validate-only と --out で同じ結果を表示する');
  const sql = fs.readFileSync(out, 'utf8');
  assert.match(sql, /納品の種別: 正式納品の形式（--allow-provisional のため確認用。すべて配信対象外）（formal）/);
  assert.match(sql, /scn_dev_apose_station rev1（素材 pose_dev_apose・背景 bg_dev_gradient）: 配信対象外（確認用の登録（--allow-provisional））/);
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
