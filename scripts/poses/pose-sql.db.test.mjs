// 生成SQLを、実際のマイグレーション（supabase/migrations）を適用したDBで実行するテスト。
//
// 使い方（リポジトリ直下。ローカルの Supabase が起動していること）:
//   OTUGE_POSE_SQL_DB_CONTAINER=supabase_db_otuge node --test scripts/poses/pose-sql.db.test.mjs
// 環境変数が無ければスキップする（通常の node --test scripts/poses/ ではDBを使わない）。
//
// 隔離: コンテナの中に一時的なデータベース otuge_pose_sql_test_<pid> を作り、auth・storage の最小限の代わり
// （fixtures/supabase-stubs.sql）と 0001〜 の全マイグレーションを入れて試験し、最後に削除する。
// 普段使っている postgres データベース（開発データ）には触れない。共有の Supabase には接続しない。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { planDelivery, generateSql } from './pose-sql.mjs';
import { makeDelivery, scenario, otherPose, writeJson, HERE, REPO_ROOT } from './fixtures/delivery.mjs';

const CONTAINER = process.env.OTUGE_POSE_SQL_DB_CONTAINER;
const DB = `otuge_pose_sql_test_${process.pid}`;
const skip = CONTAINER ? false : 'OTUGE_POSE_SQL_DB_CONTAINER が未設定のためDBテストをスキップ';

function psql(sql, { db = DB } = {}) {
  const r = spawnSync('docker', ['exec', '-i', CONTAINER, 'psql', '-X', '-q', '-At', '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' });
  if (r.error) throw r.error;
  return r;
}
function mustPsql(sql) {
  const r = psql(sql);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
const state = () => mustPsql("SELECT pose_id || ':' || revision || ':' || is_active FROM public.pose_versions WHERE pose_id LIKE 'scn\\_%' ORDER BY pose_id, revision").split('\n').filter(Boolean);
const sqlFor = (t, opts = {}, planOpts = {}) => generateSql(planDelivery(makeDelivery(t, opts).manifestFile, planOpts), { options: planOpts });

test('DB: 実際のマイグレーションを適用したDBで生成SQLを実行する', { skip }, async (t) => {
  // 準備: 隔離したデータベース
  assert.equal(psql(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`, { db: 'postgres' }).status, 0);
  assert.equal(psql(`CREATE DATABASE ${DB}`, { db: 'postgres' }).status, 0);
  t.after(() => psql(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`, { db: 'postgres' }));
  const migrations = fs.readdirSync(path.join(REPO_ROOT, 'supabase', 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  const setup = [path.join(HERE, 'fixtures', 'supabase-stubs.sql'), ...migrations.map((f) => path.join(REPO_ROOT, 'supabase', 'migrations', f))]
    .map((f) => fs.readFileSync(f, 'utf8')).join('\n;\n');
  const r = psql(setup);
  assert.equal(r.status, 0, `マイグレーションの適用に失敗: ${r.stderr}`);
  const reset = () => mustPsql("DELETE FROM public.pose_versions WHERE pose_id LIKE 'scn\\_%'");

  await t.test('正式納品の登録と、同じSQLの再適用（結果が変わらない）', (t) => {
    reset();
    const sql = sqlFor(t);
    const first = psql(sql);
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual(state(), ['scn_dev_apose_evening:1:true', 'scn_dev_apose_station:1:true']);
    assert.match(first.stdout, /scn_dev_apose_station\|1\|t\|pose_dev_apose\|bg_dev_gradient/, '末尾の確認用SELECTが結果を表示する');
    const second = psql(sql);
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(state(), ['scn_dev_apose_evening:1:true', 'scn_dev_apose_station:1:true']);
    assert.equal(mustPsql("SELECT count(*) FROM public.pose_versions WHERE pose_id LIKE 'scn\\_%'"), '2');
  });

  await t.test('DBの検査関数でも display_settings が有効（CHECK制約を通る）', () => {
    assert.equal(mustPsql("SELECT bool_and(public.otuge_pose_render_settings_is_valid(display_settings)) FROM public.pose_versions WHERE pose_id LIKE 'scn\\_%'"), 't');
  });

  await t.test('利用条件が同じID・版で異なる場合は中止する', (t) => {
    reset();
    mustPsql(fs.readFileSync(path.join(REPO_ROOT, 'supabase', 'seeds', 'dev', 'static_pose_dev.sql'), 'utf8'));
    const before = state();
    mustPsql(sqlFor(t));
    assert.deepEqual(state(), before, '既存の開発用seedと同じ行は再登録できる');
    const r = psql(sqlFor(t, { edit: (m) => { m.poses[0].licenseNote = '別の利用条件'; } }));
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /license_note/);
    assert.deepEqual(state(), before);
  });

  await t.test('日本語・改行・引用符・バックスラッシュ・絵文字がそのまま保存される', (t) => {
    reset();
    const tricky = "朝の'改札'で\n深呼吸。\"引用\" \\n $$ $otuge$ ; DROP TABLE x; -- 🌅";
    const r = psql(sqlFor(t, { edit: (m) => { m.scenarios[0].description = tricky; } }));
    assert.equal(r.status, 0, r.stderr);
    const got = mustPsql("SELECT encode(convert_to(description, 'UTF8'), 'base64') FROM public.pose_versions WHERE pose_id = 'scn_dev_apose_station'");
    assert.equal(Buffer.from(got.replaceAll('\n', ''), 'base64').toString('utf8'), tricky);
  });

  await t.test('同じシナリオID・版で内容が違う場合はエラーにし、何も変えない', (t) => {
    reset();
    mustPsql(sqlFor(t));
    const before = state();
    const r = psql(sqlFor(t, { edit: (m) => { m.scenarios[0].draftBody = '書き換えた原案。'; m.scenarios.push(scenario(m, { scenarioId: 'scn_new_one' })); } }));
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /scn_dev_apose_station rev1 は登録済みで、内容が違います（draft_body（原案））/);
    assert.deepEqual(state(), before, '新しいシナリオ（scn_new_one）も入らない');
  });

  await t.test('既存の行と同じ素材IDで骨格が違う場合はエラー（別シナリオでも）', (t) => {
    reset();
    mustPsql(sqlFor(t));
    const r = psql(sqlFor(t, { edit: (m, dir) => {
      writeJson(path.join(dir, 'poses', 'pose_dev_apose.json'), otherPose());
      m.scenarios = [scenario(m, { scenarioId: 'scn_other_place' })];
    } }));
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /素材 pose_dev_apose の骨格データが、登録済みの行（scn_dev_apose_\w+ rev1）と違います/);
    assert.ok(!state().some((s) => s.startsWith('scn_other_place')));
  });

  await t.test('新しい有効版を登録すると、同じシナリオの古い版が配信対象外になる', (t) => {
    reset();
    mustPsql(sqlFor(t));
    const r = psql(sqlFor(t, { edit: (m) => { m.scenarios.push(scenario(m, { revision: 2, draftBody: '版2の原案。' })); } }));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(state(), ['scn_dev_apose_evening:1:true', 'scn_dev_apose_station:1:false', 'scn_dev_apose_station:2:true']);
  });

  await t.test('出典未確認の新版・仮納品の新版を入れても、配信中の旧版はそのまま', (t) => {
    reset();
    mustPsql(sqlFor(t));
    const pendingV2 = sqlFor(t, { edit: (m, dir) => {
      m.poses.push({ ...m.poses[0], poseId: 'pose_dev_apose_v2', staticPoseFile: 'poses/v2.json', licenseStatus: 'pending', licenseNote: '確認中', creditText: '未定' });
      writeJson(path.join(dir, 'poses', 'v2.json'), otherPose());
      m.scenarios = [scenario(m, { revision: 2, poseId: 'pose_dev_apose_v2' })];
    } });
    assert.equal(psql(pendingV2).status, 0);
    assert.deepEqual(state(), ['scn_dev_apose_evening:1:true', 'scn_dev_apose_station:1:true', 'scn_dev_apose_station:2:false']);
    const provisionalV3 = sqlFor(t, { edit: (m) => { m.scenarios = [scenario(m, { revision: 3, draftBody: '仮納品の版3。' })]; }, checksOpts: { mode: 'provisional', avatars: 1 } }, { allowProvisional: true });
    assert.equal(psql(provisionalV3).status, 0);
    assert.deepEqual(state(), ['scn_dev_apose_evening:1:true', 'scn_dev_apose_station:1:true', 'scn_dev_apose_station:2:false', 'scn_dev_apose_station:3:false']);
  });

  await t.test('検証記録なしの新版（--allow-provisional）は配信対象にならず、配信中の正式版も無効化しない', (t) => {
    reset();
    mustPsql(sqlFor(t));
    const unverified = sqlFor(t, { checks: false, edit: (m) => {
      m.scenarios = [scenario(m, { revision: 2, draftBody: '検証記録なしの版2。' }), scenario(m, { scenarioId: 'scn_dev_unverified_new' })];
    } }, { allowProvisional: true });
    const r = psql(unverified);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(state(), ['scn_dev_apose_evening:1:true', 'scn_dev_apose_station:1:true', 'scn_dev_apose_station:2:false', 'scn_dev_unverified_new:1:false']);
  });

  await t.test('正式納品の形式でも --allow-provisional なら新しい行はすべて配信対象外で、配信中の正式版・同じ版の有効行は変えない', (t) => {
    reset();
    mustPsql(sqlFor(t)); // 通常の正式登録（rev1 が配信中）
    const before = state();
    assert.deepEqual(before, ['scn_dev_apose_evening:1:true', 'scn_dev_apose_station:1:true']);
    const pvBefore = mustPsql("SELECT md5(string_agg(t::text, '|' ORDER BY t.id)) FROM public.pose_versions t");

    // 同じ内容の rev1（確認用）を再適用しても、登録済みの有効行は有効のまま・何も変わらない
    const sameRev = sqlFor(t, {}, { allowProvisional: true });
    assert.match(sameRev, /確認用の登録/);
    let r = psql(sameRev);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(mustPsql("SELECT md5(string_agg(t::text, '|' ORDER BY t.id)) FROM public.pose_versions t"), pvBefore);

    // 出典確認済み・2人分の検証記録つきの rev2 と新シナリオを確認用に入れても、すべて配信対象外。rev1 は配信中のまま
    r = psql(sqlFor(t, { edit: (m) => {
      m.scenarios = [scenario(m, { revision: 2, draftBody: '確認用の版2。' }), scenario(m, { scenarioId: 'scn_dev_forced_new' })];
    } }, { allowProvisional: true }));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(state(), ['scn_dev_apose_evening:1:true', 'scn_dev_apose_station:1:true', 'scn_dev_apose_station:2:false', 'scn_dev_forced_new:1:false']);
    assert.equal(mustPsql("SELECT count(*) FROM generate_series(1, 500) n CROSS JOIN LATERAL public.otuge_pick_pose_version(md5('pick' || n)::uuid) p WHERE (p.pose_id, p.revision) IN (('scn_dev_apose_station', 2), ('scn_dev_forced_new', 1))"), '0', '抽選に入らない');

    // 同じID・版で内容が違えば、確認用でも従来どおり拒否し、何も変えない
    const mid = state();
    r = psql(sqlFor(t, { edit: (m) => { m.scenarios[0].draftBody = '書き換えた原案。'; } }, { allowProvisional: true }));
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /scn_dev_apose_station rev1 は登録済みで、内容が違います（draft_body（原案））/);
    assert.deepEqual(state(), mid);

    // 確認用で入れた版を、あとで通常の正式登録（--allow-provisional なし）に使うと同じ内容なので何も変わらない
    // （配信対象にするには revision を上げて登録し直す。README の手順）
    r = psql(sqlFor(t, { edit: (m) => { m.scenarios = [scenario(m, { scenarioId: 'scn_dev_forced_new' })]; } }));
    assert.equal(r.status, 0, r.stderr);
    assert.ok(state().includes('scn_dev_forced_new:1:false'), '登録済みの行の is_active は登録SQLでは戻さない');
  });

  await t.test('1つのシナリオに有効な版を2つ作る手作業の更新は、DBの一意制約（0008）で拒否される', (t) => {
    reset();
    mustPsql(sqlFor(t, { edit: (m) => { m.scenarios.push(scenario(m, { revision: 2, draftBody: '版2。' })); } }));
    const r = psql("UPDATE public.pose_versions SET is_active = true WHERE pose_id = 'scn_dev_apose_station' AND revision = 1");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /pose_versions_one_active_revision/);
    assert.deepEqual(state().filter((s) => s.startsWith('scn_dev_apose_station')), ['scn_dev_apose_station:1:false', 'scn_dev_apose_station:2:true']);
  });

  await t.test('古い版のSQLを後から再適用しても、配信中の最新版は変わらない', (t) => {
    reset();
    const v1 = sqlFor(t);
    const v2 = sqlFor(t, { edit: (m) => { m.scenarios = [scenario(m, { revision: 2, draftBody: '版2の原案。' })]; } });
    mustPsql(v1);
    mustPsql(v2);
    const r = psql(v1);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(state(), ['scn_dev_apose_evening:1:true', 'scn_dev_apose_station:1:false', 'scn_dev_apose_station:2:true']);
  });

  await t.test('新しい版が先に登録されたあとで古い版を初めて登録すると、古い版は配信対象外で入る', (t) => {
    reset();
    const v1 = sqlFor(t);
    const v2 = sqlFor(t, { edit: (m) => { m.scenarios = [scenario(m, { revision: 2, draftBody: '版2の原案。' })]; } });
    mustPsql(v2);
    assert.equal(psql(v1).status, 0);
    assert.deepEqual(state(), ['scn_dev_apose_evening:1:true', 'scn_dev_apose_station:1:false', 'scn_dev_apose_station:2:true']);
  });

  await t.test('複数の版を同時に入れても、配信対象は最新の有効版だけ', (t) => {
    reset();
    const r = psql(sqlFor(t, { edit: (m) => {
      m.scenarios.push(scenario(m, { revision: 2, draftBody: '版2。' }), scenario(m, { revision: 3, draftBody: '版3。' }), scenario(m, { revision: 4, draftBody: '版4（停止中）。', active: false }));
    } }));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(state().filter((s) => s.startsWith('scn_dev_apose_station')), ['scn_dev_apose_station:1:false', 'scn_dev_apose_station:2:false', 'scn_dev_apose_station:3:true', 'scn_dev_apose_station:4:false']);
  });

  await t.test('途中でエラーが起きたら、それまでの登録も含めてすべて取り消される', (t) => {
    reset();
    mustPsql(sqlFor(t));
    // 試験用の遅延制約トリガーで、COMMIT の時点で失敗させる（新しい行の登録・旧版の無効化・最後の検査がすべて終わった後）
    mustPsql(`CREATE FUNCTION public.zz_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.pose_id = 'scn_zz_fail' THEN RAISE EXCEPTION 'test failure at commit'; END IF; RETURN NULL; END $$;
      CREATE CONSTRAINT TRIGGER zz_test_fail AFTER INSERT ON public.pose_versions DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION public.zz_test_fail();`);
    t.after(() => mustPsql('DROP TRIGGER zz_test_fail ON public.pose_versions; DROP FUNCTION public.zz_test_fail();'));
    const before = state();
    const r = psql(sqlFor(t, { edit: (m) => { m.scenarios.push(scenario(m, { revision: 2, draftBody: '版2。' }), scenario(m, { scenarioId: 'scn_zz_fail' })); } }));
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /test failure at commit/);
    assert.deepEqual(state(), before, '版2の登録も、版1の無効化も取り消される');
  });

  await t.test('利用条件確認後は新版を有効にし、未確認の旧版は再適用しても無効のまま', (t) => {
    reset();
    const pending = sqlFor(t, { edit: (m) => { m.poses[0].licenseStatus = 'pending'; } });
    mustPsql(pending);
    assert.ok(state().every((s) => s.endsWith(':false')));
    mustPsql(sqlFor(t, { edit: (m) => {
      m.poses[0].licenseNote = '架空データの利用条件を確認済み';
      m.scenarios = [scenario(m, { revision: 2 })];
    } }));
    mustPsql(pending);
    assert.deepEqual(state(), ['scn_dev_apose_evening:1:false', 'scn_dev_apose_station:1:false', 'scn_dev_apose_station:2:true']);
  });

  await t.test('psql の ON_ERROR_STOP なしで流しても（SQL Editor 相当）、エラー後の COMMIT は取り消しになる', (t) => {
    reset();
    mustPsql(sqlFor(t));
    const before = state();
    const sql = sqlFor(t, { edit: (m) => { m.scenarios[0].draftBody = '書き換え。'; m.scenarios.push(scenario(m, { scenarioId: 'scn_new_two' })); } });
    spawnSync('docker', ['exec', '-i', CONTAINER, 'psql', '-X', '-q', '-U', 'postgres', '-d', DB], { input: sql, encoding: 'utf8' });
    assert.deepEqual(state(), before);
  });
});
