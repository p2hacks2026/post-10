// テスト用の納品フォルダを一時ディレクトリに作る（架空のポーズだけ。実際の素材・分身は使わない）。
// 元: spikes/pose-authoring/examples/delivery-sample（開発用の手作りポーズ pose_dev_apose）
//     ＋ fixtures/check-results.formal.json（正式納品の検証記録の形。分身はダミーの名前）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ROOT = path.resolve(HERE, '..', '..');
export const SAMPLE_DIR = path.join(REPO_ROOT, 'spikes', 'pose-authoring', 'examples', 'delivery-sample');
const CHECKS_FIXTURE = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'check-results.formal.json'), 'utf8'));

export function tmpDir(t, prefix = 'build-pose-sql-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
export const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };

/** 架空の別ポーズ（左腕の角度だけ変えたもの）。 */
export function otherPose() {
  const p = readJson(path.join(SAMPLE_DIR, 'poses', 'pose_dev_apose.json'));
  p.bones.leftUpperArm = [0, 0, -0.258819, 0.965926];
  return p;
}

/** 検証記録を manifest のシナリオに合わせて作る。 */
export function checksFor(manifest, { mode = 'formal', avatars = 2, clipped = [] } = {}) {
  const template = CHECKS_FIXTURE.results[0].avatars;
  return {
    ...CHECKS_FIXTURE, deliveryMode: mode, avatarsVerified: avatars,
    results: manifest.scenarios.map((s) => ({
      id: `${s.scenarioId}_r${s.revision}`, poseId: s.poseId, backgroundId: s.backgroundId,
      sheet: `previews/${s.scenarioId}_r${s.revision}__sheet.png`,
      avatars: template.slice(0, avatars).map((a) => ({ ...a, clipped: clipped.includes(s.scenarioId) })),
    })),
  };
}

/**
 * 一時ディレクトリに納品フォルダを作る。
 * edit(manifest, dir) で manifest を書き換えられる。checks: false で検証記録なし、object で中身を指定。
 */
export function makeDelivery(t, { edit, checks, checksOpts } = {}) {
  const dir = path.join(tmpDir(t), 'pose-delivery_20261213');
  fs.cpSync(SAMPLE_DIR, dir, { recursive: true });
  const mfile = path.join(dir, 'pose-manifest.json');
  const m = readJson(mfile);
  if (edit) edit(m, dir);
  writeJson(mfile, m);
  if (checks !== false) writeJson(path.join(dir, 'check-results.json'), checks ?? checksFor(m, checksOpts));
  return { dir, manifestFile: mfile, manifest: m };
}

/** サンプルのシナリオを元に、別のシナリオ・版を作る。 */
export function scenario(m, over) {
  return { ...structuredClone(m.scenarios[0]), ...over };
}
