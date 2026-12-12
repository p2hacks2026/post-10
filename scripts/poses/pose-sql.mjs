// 納品物（pose-authoring の npm run pack が作るフォルダ）から、public.pose_versions に登録するSQLを作る。
// 外部依存なし（Node.js 22 以上）。DBには接続しない。
//
// 仕様: specs/002-oracle-web-mvp/contracts/pose-render.md「正式なポーズの一括登録」
// 検査の規則は spikes/pose-authoring/src/manifest.mjs（validateManifest）を共有し、ここでは二重に持たない。
// ここで追加するのは、納品フォルダの扱い（外のファイルを読まない・検証記録）と、SQLの生成だけ。
// 背景はFEの抽象背景（オツゲIDで背景と切り出し位置が決まる。2026-12-12 PO決定、PR #72）。個別の背景画像は登録の条件にしない。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { checkDisplaySettings, checkStaticPose, validateManifest } from '../../spikes/pose-authoring/src/manifest.mjs';

/**
 * 背景ID（display_settings.backgroundId）はDB・APIの互換のために残す。FEは背景の選択に使わず、組み込みの抽象背景から
 * オツゲIDから選ぶ（contracts/pose-render.md「背景」）。新しい納品は共通ID COMMON_BACKGROUND_ID を推奨する。
 * bg_dev_gradient は開発用seedで使っている以前の既定値。
 */
export const COMMON_BACKGROUND_ID = 'bg_cheki_abstract';
export const BUILTIN_BACKGROUNDS = new Set(['bg_dev_gradient', COMMON_BACKGROUND_ID]);
export const FORMAL_MIN_AVATARS = 2;
const BG_EXTS = ['.png', '.jpg', '.jpeg', '.webp'];
const ID_RE = /^[a-z0-9_]{1,64}$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const RERUN_PACK = '検証記録（check-results.json）が pose-manifest.json と一致しません。納品物を作り直す必要があります。デザイナーに、pose-authoring で npm run pack をもう一度実行して正式納品を作り直すよう依頼してください（manifest を手で直した後に pack していない場合などに起こります）';

/**
 * 正式納品の1シナリオ分の描画検証結果（check-results.json の results[] の1件）を、manifest から作った行と突き合わせる。
 * 形式は pose-authoring の pack が書くもの: { id, poseId, backgroundId, sheet, avatars: [{ gvrm, clipped, empty, ... }] }
 * @returns {{ errors: string[], clipped: boolean }}
 */
export function checkFormalResult(row, cr) {
  const at = `${row.pose_id} rev${row.revision}`;
  const errors = [];
  if (!cr) return { errors: [`${at}: 検証記録にこのシナリオの描画検証結果がありません`], clipped: false };
  const ds = row.display_settings;
  if (cr.poseId !== ds.poseId) errors.push(`${at}: 検証記録の素材（poseId: ${JSON.stringify(cr.poseId)}）が manifest の素材（${ds.poseId}）と違います`);
  if (cr.backgroundId !== ds.backgroundId) errors.push(`${at}: 検証記録の背景（backgroundId: ${JSON.stringify(cr.backgroundId)}）が manifest の背景（${ds.backgroundId}）と違います`);
  if (!Array.isArray(cr.avatars)) return { errors: [...errors, `${at}: 検証記録に分身ごとの結果（avatars）がありません`], clipped: false };
  const names = new Set();
  cr.avatars.forEach((a, i) => {
    const where = `${at}: 検証記録の avatars[${i}]`;
    if (!isObj(a)) { errors.push(`${where} が正しい形式ではありません`); return; }
    if (typeof a.gvrm !== 'string' || !a.gvrm.trim()) errors.push(`${where} に分身のファイル名（gvrm）がありません`);
    else names.add(a.gvrm);
    for (const k of ['clipped', 'empty']) if (typeof a[k] !== 'boolean') errors.push(`${where} の ${k} が true/false ではありません（${a[k] === undefined ? '値がない' : JSON.stringify(a[k])}）`);
  });
  if (names.size < FORMAL_MIN_AVATARS) errors.push(`${at}: 異なる分身での描画検証結果が ${names.size} 人分しかありません（${FORMAL_MIN_AVATARS}人分以上が必要）`);
  return { errors, clipped: !errors.length && cr.avatars.some((a) => a.clipped || a.empty) };
}

export class DeliveryError extends Error {
  constructor(errors, warnings = []) {
    super(errors.join('\n'));
    this.errors = errors;
    this.warnings = warnings;
  }
}

/** dir の中（シンボリックリンクをたどった先も dir の中）にあるファイルだけを返す。外なら null。 */
function insideFile(dir, rel) {
  if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || rel.includes('\0')) return null;
  const abs = path.resolve(dir, rel);
  if (!abs.startsWith(dir + path.sep)) return null;
  if (!fs.existsSync(abs)) return abs; // 無い場合は呼び出し側で「読めない」とする
  const real = fs.realpathSync(abs);
  return real.startsWith(dir + path.sep) ? real : null;
}

function readJsonFile(file, label) {
  let text;
  try {
    if (fs.statSync(file).size > 1024 * 1024) throw new Error('1 MiBを超えています');
    text = fs.readFileSync(file, 'utf8');
  } catch (err) { throw new Error(`${label} を読めません: ${err.code ?? err.message}`); }
  try { return { value: JSON.parse(text, (key, value) => {
    if ([key, value].some((item) => typeof item === 'string' && (item.includes('\0') || !item.isWellFormed()))) {
      throw new Error('NULまたは不正なUnicode文字が含まれています: ' + key);
    }
    return value;
  }), bytes: Buffer.from(text) }; } catch (err) { throw new Error(`${label} がJSONとして正しくありません: ${err.message}`); }
}

/**
 * 納品フォルダを読み、検査して、登録する行を決める。
 * @param {string} manifestFile 納品フォルダの pose-manifest.json
 * @param {object} [o]
 * @param {boolean} [o.allowProvisional] 確認用の登録。仮納品・検証記録なしも受け付け、正式納品の形式でも新しく登録する全行を配信対象外にする
 * @param {string[]} [o.knownBackgrounds] 以前の背景方式の指定（互換のため受け付けるだけで、結果は変わらない）
 * @returns {{ rows, warnings, summary, digest, deliveryMode }}
 * @throws {DeliveryError} エラーが1件でもあれば（SQLは作らない）
 */
export function planDelivery(manifestFile, o = {}) {
  const errors = [], warnings = [];
  let dir;
  try { dir = fs.realpathSync(path.dirname(path.resolve(manifestFile))); }
  catch (err) { throw new DeliveryError(['マニフェストのフォルダを開けません: ' + err.message]); }
  const hash = crypto.createHash('sha256');
  const add = (label, bytes) => { hash.update(`${label}\0${bytes.length}\0`); hash.update(bytes); };

  // 1) pose-manifest.json と静止ポーズJSON（納品フォルダの中だけを読む）
  let manifest;
  try {
    const r = readJsonFile(path.join(dir, path.basename(manifestFile)), 'pose-manifest.json');
    manifest = r.value; add('pose-manifest.json', r.bytes);
  } catch (err) { throw new DeliveryError([err.message]); }
  const poseFiles = new Map();
  const readPose = (rel) => {
    const file = insideFile(dir, rel);
    if (!file) throw new Error('納品フォルダの外を指しています（相対パスで poses/ の中を指定してください）');
    if (!fs.existsSync(file)) throw new Error('ファイルがありません');
    const r = readJsonFile(file, rel);
    // Reject malformed source rotations before normalization can hide them.
    const { format, coordinateSystem, hipsPosition, bones } = r.value ?? {};
    const issues = checkStaticPose({ format, coordinateSystem, hipsPosition, bones });
    if (issues.length) throw new Error(issues.join('、'));
    poseFiles.set(rel, r.bytes);
    return r.value;
  };
  const v = validateManifest(manifest, readPose);
  errors.push(...v.errors);
  warnings.push(...v.warnings);
  for (const rel of [...poseFiles.keys()].sort()) add(`pose:${rel}`, poseFiles.get(rel));

  // 2) 検証記録（check-results.json）と納品の種別
  let deliveryMode = null;
  let checks = null;
  const crFile = path.join(dir, 'check-results.json');
  if (!fs.existsSync(crFile)) {
    if (o.allowProvisional) { deliveryMode = 'unverified'; warnings.push('検証記録（check-results.json）がありません。--allow-provisional のため、すべて配信対象外で登録します'); }
    else errors.push('検証記録（check-results.json）がありません。正式納品として扱えません（npm run pack で作った納品フォルダを指定してください。確認用に登録するだけなら --allow-provisional）');
  } else {
    try {
      const r = readJsonFile(crFile, 'check-results.json');
      add('check-results.json', r.bytes);
      checks = r.value;
    } catch (err) { errors.push(err.message); }
    if (checks) {
      const mode = checks.deliveryMode;
      const n = checks.avatarsVerified;
      if (mode === 'formal') {
        if (!(Number.isInteger(n) && n >= FORMAL_MIN_AVATARS)) errors.push(`検証記録の種別は正式納品ですが、検証した分身が ${n ?? '不明'} 人分です（${FORMAL_MIN_AVATARS}人分以上が必要）`);
        else deliveryMode = 'formal';
      } else if (mode === 'provisional') {
        if (o.allowProvisional) { deliveryMode = 'provisional'; warnings.push(`仮納品（分身 ${n ?? '不明'} 人分で検証）です。--allow-provisional のため、すべて配信対象外で登録します`); }
        else errors.push(`仮納品（検証不足、分身 ${n ?? '不明'} 人分）は登録しません。確認用に配信対象外で登録するなら --allow-provisional を付けてください`);
      } else {
        errors.push('検証記録に納品の種別（deliveryMode）がありません。古い形式の納品物は正式納品として扱えません（pose-authoring の最新版で npm run pack をやり直してください。確認用なら --allow-provisional）');
        if (o.allowProvisional) { errors.pop(); deliveryMode = 'unverified'; warnings.push('検証記録に納品の種別がありません。--allow-provisional のため、すべて配信対象外で登録します'); }
      }
    }
  }
  // 正式納品の描画検証結果をシナリオ（scenarioId_r版）ごとに引けるようにする。形の崩れ・重複は不整合として扱う
  const checkErrors = [];
  const resultsById = new Map();
  if (deliveryMode === 'formal') {
    if (!Array.isArray(checks.results)) checkErrors.push('検証記録に描画検証の結果（results）がありません');
    else checks.results.forEach((r, i) => {
      if (!isObj(r) || typeof r.id !== 'string' || !r.id) { checkErrors.push(`検証記録の results[${i}] にシナリオの識別子（id）がありません`); return; }
      if (resultsById.has(r.id)) { checkErrors.push(`検証記録に ${r.id} の描画検証結果が重複しています`); return; }
      resultsById.set(r.id, r);
    });
  }

  // 3) 背景ID（FEの抽象背景で表示するので、個別の画像の有無は配信対象の条件にしない）
  const known = o.knownBackgrounds ?? [];
  for (const id of known) if (!ID_RE.test(id)) errors.push(`--known-backgrounds の背景IDが不正です: ${id}`);
  if (known.length) warnings.push('--known-backgrounds は不要になりました（背景はFEの抽象背景。個別の背景画像の有無は登録の条件ではありません）。指定しても結果は変わりません');
  const bgFiles = new Map();
  const bgStatus = (id) => {
    if (bgFiles.has(id)) return bgFiles.get(id);
    const f = BG_EXTS.map((e) => insideFile(dir, `backgrounds/${id}${e}`)).find((x) => x && fs.existsSync(x));
    const st = { kind: id === COMMON_BACKGROUND_ID ? 'common' : BUILTIN_BACKGROUNDS.has(id) ? 'builtin' : 'scenario', ...(f ? { unusedFile: path.basename(f) } : {}) };
    bgFiles.set(id, st);
    return st;
  };

  // --allow-provisional は「確認用の登録」。納品物の種別・出典・背景・検証人数に関係なく、新しく登録する全行を配信対象外にする
  // （POが仮納品として受け取った場合に、正式納品の形式の納品物が意図せず有効になるのを防ぐ）
  const forcedInactive = Boolean(o.allowProvisional);
  if (forcedInactive && deliveryMode === 'formal') {
    warnings.push('検証記録は正式納品の形式ですが、--allow-provisional のため確認用として扱い、すべて配信対象外で登録します（配信するときは --allow-provisional を付けずにSQLを作り直してください）');
  }

  if (errors.length) throw new DeliveryError(errors, warnings);

  // 4) 行ごとの配信対象の判定（理由を記録）
  const licenseOf = new Map(manifest.poses.map((p) => [p.poseId, p.licenseStatus]));
  const rows = v.rows.map((r, i) => {
    const reasons = [];
    const s = manifest.scenarios[i];
    if (!s.active) reasons.push('manifest で active: false');
    if (licenseOf.get(r.display_settings.poseId) !== 'confirmed') reasons.push('出典未確認（licenseStatus が confirmed ではない）');
    if (deliveryMode !== 'formal') reasons.push(deliveryMode === 'provisional' ? '仮納品' : '検証記録なし');
    else if (forcedInactive) reasons.push(FORCED_INACTIVE_REASON);
    bgStatus(r.display_settings.backgroundId);
    if (deliveryMode === 'formal' && Array.isArray(checks.results)) {
      const c = checkFormalResult(r, resultsById.get(`${r.pose_id}_r${r.revision}`));
      checkErrors.push(...c.errors);
      if (!c.errors.length && c.clipped) reasons.push('描画検証で見切れ・写っていない分身がある');
    }
    const round = (value) => typeof value === 'number' ? Number(value.toFixed(6)) : value;
    const camera = Object.fromEntries(Object.entries(r.display_settings.camera).map(([key, value]) => [
      key, Array.isArray(value) ? value.map(round) : round(value),
    ]));
    const display_settings = { ...r.display_settings, camera };
    for (const error of checkDisplaySettings(display_settings)) {
      errors.push('scenarios[' + i + '].display_settings（小数6桁に丸めた値）: ' + error);
    }
    // Check PostgreSQL's formatted jsonb size, including spaces after delimiters.
    const pgJson = JSON.stringify(display_settings).replace(/"(?:[^"\\]|\\.)*"|[:,]/g,
      (token) => token.length === 1 ? token + ' ' : token);
    if (Buffer.byteLength(pgJson) > 16384) {
      errors.push('scenarios[' + i + '].display_settings は16 KiB以下にしてください');
    }
    const draft = r.draft_body.normalize('NFKC');
    const at = 'scenarios[' + i + '].draftBody';
    if (/\p{Cc}|[\u2028\u2029]|<[^>]+>|https?:\/\/|`|\[[^\]]+\]\(|^\s*(?:#{1,6}\s|[-*>]\s|\d+[.)]\s)|\*\*|__|~~/iu.test(draft)) {
      errors.push(at + ' は1行のプレーンテキストにしてください（URL、HTML、Markdown不可）');
    }
    if (/\{[^{}]*\}|\$\{|\[\[[\s\S]*?\]\]|<[^>]+>|\b(?:TODO|TBD|XXX)\b|^[(（].*[)）]$/iu.test(draft.trim())) {
      errors.push(at + ' に未置換プレースホルダーがあります');
    }
    if (/\d{1,4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?|\d{1,2}:\d{2}|\d{1,4}年|\d{1,2}月|\d{1,2}日(?:に|の|[、。]|$)|(?:午前|午後)|[0-9〇零一二三四五六七八九十]+時(?!間)|^(?:今日|明日|明後日|あさって|きょう|あした)|[月火水木金土日]曜日/u.test(draft)) {
      errors.push(at + ' に日付・時刻があります。日時は配信時に付与されます');
    }
    return { ...r, display_settings, frame_seconds: Number(r.frame_seconds.toFixed(3)), requested_active: s.active, is_active: reasons.length === 0, reasons };
  });
  if (checkErrors.length) {
    errors.push(...checkErrors, RERUN_PACK);
  }
  if (errors.length) throw new DeliveryError(errors, warnings);

  // 5) 同じシナリオの有効版は、入力の中で最も新しい1つだけ
  const latestActive = new Map();
  for (const r of rows) if (r.is_active && r.revision > (latestActive.get(r.pose_id) ?? 0)) latestActive.set(r.pose_id, r.revision);
  for (const r of rows) if (r.is_active && r.revision < latestActive.get(r.pose_id)) { r.is_active = false; r.reasons.push(`同じシナリオの新しい有効版（rev${latestActive.get(r.pose_id)}）が入力にある`); }

  const unused = [...bgFiles].filter(([, st]) => st.unusedFile).map(([, st]) => st.unusedFile);
  if (unused.length) warnings.push(`納品物の背景画像（backgrounds/ の ${unused.join(', ')}）は使われません。背景はFEの抽象背景です（背景素材はFEで管理）`);

  const summary = {
    poses: manifest.poses.length,
    scenarios: new Set(rows.map((r) => r.pose_id)).size,
    rows: rows.length,
    active: rows.filter((r) => r.is_active).length,
    inactive: rows.filter((r) => !r.is_active).length,
    inactiveReasons: countReasons(rows),
    licensePending: manifest.poses.filter((p) => p.licenseStatus !== 'confirmed').map((p) => p.poseId),
    backgrounds: Object.fromEntries([...bgFiles].sort()),
    deliveryMode,
    forcedInactive,
  };
  return { rows, warnings, summary, digest: hash.digest('hex'), deliveryMode };
}

/** --allow-provisional で正式納品の形式の納品物を確認用に登録したときの、配信対象外の理由 */
export const FORCED_INACTIVE_REASON = '確認用の登録（--allow-provisional）';

/** 納品の種別の表示（CLIとSQLの冒頭で同じ文言を使う） */
export function deliveryModeLabel(summary) {
  if (summary.deliveryMode === 'formal') return summary.forcedInactive ? '正式納品の形式（--allow-provisional のため確認用。すべて配信対象外）' : '正式納品';
  return { provisional: '仮納品（すべて配信対象外）', unverified: '検証記録なし（すべて配信対象外）' }[summary.deliveryMode];
}

function countReasons(rows) {
  const m = new Map();
  for (const r of rows) for (const x of r.reasons) m.set(x, (m.get(x) ?? 0) + 1);
  return Object.fromEntries([...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
}

// ---------------------------------------------------------------------------
// SQL生成
// ---------------------------------------------------------------------------

/** SQLの文字列リテラル（standard_conforming_strings = on を前提にし、SQL内でも明示する）。 */
export function sqlString(s) {
  if (typeof s !== 'string') throw new TypeError(`文字列ではありません: ${s}`);
  if (s.includes('\0')) throw new Error('NUL文字を含む文字列はSQLにできません');
  return `'${s.replaceAll("'", "''")}'`;
}
const sqlTime = (t) => (t === null || t === undefined ? 'NULL' : `${sqlString(t)}::time`);
const sqlNum3 = (n) => {
  if (!Number.isFinite(n)) throw new Error(`数値ではありません: ${n}`);
  return n.toFixed(3);
};
const sqlInt = (n) => {
  if (!Number.isInteger(n)) throw new Error(`整数ではありません: ${n}`);
  return String(n);
};

const COLS = ['pose_id', 'revision', 'asset_url', 'frame_seconds', 'description', 'draft_body', 'camera_id', 'display_settings', 'license_note', 'credit_text', 'is_active', 'window_start', 'window_end'];

/** 計画（planDelivery の結果）から、1トランザクションの登録SQLを作る。同じ入力なら同じ文字列になる。 */
export function generateSql(plan, { options = {} } = {}) {
  const { rows, summary, digest } = plan;
  const values = rows.map((r, i) => `  (${[
    sqlInt(i + 1), sqlString(r.pose_id), sqlInt(r.revision), sqlString(r.asset_url), sqlNum3(r.frame_seconds),
    sqlString(r.description), sqlString(r.draft_body), sqlString(r.camera_id),
    `${sqlString(JSON.stringify(r.display_settings))}::jsonb`, sqlString(r.license_note), sqlString(r.credit_text),
    r.is_active ? 'true' : 'false', sqlTime(r.window_start), sqlTime(r.window_end),
  ].join(', ')})`).join(',\n');
  const scenarioList = [...new Set(rows.map((r) => r.pose_id))].sort().map(sqlString).join(', ');
  const opt = [options.allowProvisional ? '--allow-provisional' : null, options.knownBackgrounds?.length ? `--known-backgrounds ${[...options.knownBackgrounds].sort().join(',')}` : null].filter(Boolean).join(' ') || 'なし';
  const rowNotes = rows.map((r) => `--   ${r.pose_id} rev${r.revision}（素材 ${r.display_settings.poseId}・背景 ${r.display_settings.backgroundId}）: ${r.is_active ? '配信対象' : `配信対象外（${r.reasons.join('、')}）`}`).join('\n');

  return `-- オツゲ ポーズ登録SQL（scripts/poses/build-pose-sql.mjs で生成。手で編集しない）
--
-- 入力の指紋（sha256、pose-manifest.json・静止ポーズJSON・check-results.json）: ${digest}
-- 納品の種別: ${deliveryModeLabel(summary)}（${summary.deliveryMode}）  生成時のオプション: ${opt}${summary.forcedInactive ? `
-- 確認用の登録: 新しく登録する行はすべて is_active = false。登録済みの行の is_active は変えない（配信中の版はそのまま）` : ''}
-- 素材（poseId） ${summary.poses}件、シナリオ ${summary.scenarios}件、版（行） ${summary.rows}件
-- 登録時に配信対象 ${summary.active}件、配信対象外 ${summary.inactive}件（DBの状態により、配信対象の行も配信対象外で入ることがある。下の説明を参照）
${rowNotes}
--
-- 実行のしかた（ローカルDB。リポジトリ直下）:
--   docker exec -i supabase_db_otuge psql -U postgres -d postgres -v ON_ERROR_STOP=1 < <このファイル>
-- 共有環境は Supabase の SQL Editor に全文を貼って実行する（scripts/poses/README.md）。
--
-- このSQLがすること（1つのトランザクション。途中で失敗したら何も変わらない）:
--   1. 同じ素材IDの既存行と骨格データ（staticPose）が違えばエラーで中止する
--   2. 同じシナリオID・版の既存行と内容（不変項目と時間帯）が違えばエラーで中止する
--      （出典とクレジットを含む。同じ内容なら何度実行しても同じ結果）
--   3. 各行が登録後に配信対象になるかを決める。同じシナリオの、より新しい有効な版がDBにすでにある場合は
--      配信対象外で入れる（古い版のSQLを後から実行しても、配信中の最新版を壊さない）
--   4. 配信対象になる最新版があるシナリオだけ、古い版を配信対象外にする
--      （出典未確認・仮納品の新しい版を入れただけでは、配信中の旧版はそのまま）
--   5. 新しい行を登録する
--   6. 1つのシナリオに配信対象の版が2つ以上残っていればエラーで中止する
--   既存の行は削除しない。既存の行で変えるのは is_active だけ（4.）。

BEGIN ISOLATION LEVEL READ COMMITTED;

-- Serialize imports and other writers across validation and insertion.
LOCK TABLE public.pose_versions IN SHARE ROW EXCLUSIVE MODE;

SET LOCAL standard_conforming_strings = on;

CREATE TEMP TABLE otuge_pose_import (
  ord integer NOT NULL,
  pose_id text NOT NULL,
  revision integer NOT NULL,
  asset_url text NOT NULL,
  frame_seconds numeric(8,3) NOT NULL,
  description text NOT NULL,
  draft_body text NOT NULL,
  camera_id text NOT NULL,
  display_settings jsonb NOT NULL,
  license_note text NOT NULL,
  credit_text text NOT NULL,
  is_active boolean NOT NULL,
  window_start time NULL,
  window_end time NULL,
  PRIMARY KEY (pose_id, revision)
) ON COMMIT DROP;

INSERT INTO otuge_pose_import (ord, ${COLS.join(', ')}) VALUES
${values};

-- 1. 骨格データの一貫性（同じ素材IDは同じ staticPose）
DO $otuge$
DECLARE
  r record;
BEGIN
  SELECT i.display_settings->>'poseId' AS material, p.pose_id, p.revision INTO r
  FROM otuge_pose_import i
  JOIN public.pose_versions p
    ON p.display_settings->>'poseId' = i.display_settings->>'poseId'
  WHERE p.display_settings->'staticPose' IS DISTINCT FROM i.display_settings->'staticPose'
  ORDER BY 1, 2, 3
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION '素材 % の骨格データが、登録済みの行（% rev%）と違います。骨格を直すときは新しい poseId にしてください', r.material, r.pose_id, r.revision
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT a.display_settings->>'poseId' AS material INTO r
  FROM otuge_pose_import a
  JOIN otuge_pose_import b
    ON a.display_settings->>'poseId' = b.display_settings->>'poseId'
   AND a.display_settings->'staticPose' IS DISTINCT FROM b.display_settings->'staticPose'
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION '入力の中で素材 % の骨格データが一致しません', r.material USING ERRCODE = 'check_violation';
  END IF;
END
$otuge$;

-- 2. 同じシナリオID・版の既存行との内容の一致
DO $otuge$
DECLARE
  r record;
BEGIN
  SELECT i.pose_id, i.revision, concat_ws(', ',
      CASE WHEN p.asset_url IS DISTINCT FROM i.asset_url THEN 'asset_url（抽出元）' END,
      CASE WHEN p.frame_seconds IS DISTINCT FROM i.frame_seconds THEN 'frame_seconds' END,
      CASE WHEN p.description IS DISTINCT FROM i.description THEN 'description（説明）' END,
      CASE WHEN p.draft_body IS DISTINCT FROM i.draft_body THEN 'draft_body（原案）' END,
      CASE WHEN p.camera_id IS DISTINCT FROM i.camera_id THEN 'camera_id' END,
      CASE WHEN p.display_settings IS DISTINCT FROM i.display_settings THEN 'display_settings（素材・背景・カメラ・骨格）' END,
      CASE WHEN p.license_note IS DISTINCT FROM i.license_note THEN 'license_note' END,
      CASE WHEN p.credit_text IS DISTINCT FROM i.credit_text THEN 'credit_text' END,
      CASE WHEN p.window_start IS DISTINCT FROM i.window_start OR p.window_end IS DISTINCT FROM i.window_end THEN '時間帯' END
    ) AS cols INTO r
  FROM otuge_pose_import i
  JOIN public.pose_versions p USING (pose_id, revision)
  WHERE (p.asset_url, p.frame_seconds, p.description, p.draft_body, p.camera_id, p.display_settings, p.license_note, p.credit_text, p.window_start, p.window_end)
        IS DISTINCT FROM
        (i.asset_url, i.frame_seconds, i.description, i.draft_body, i.camera_id, i.display_settings, i.license_note, i.credit_text, i.window_start, i.window_end)
  ORDER BY i.ord
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION '% rev% は登録済みで、内容が違います（%）。内容を変えるときは revision を上げてください', r.pose_id, r.revision, r.cols
      USING ERRCODE = 'check_violation';
  END IF;

END
$otuge$;

-- 3. 登録後に配信対象になる版を決める（まだ書き込まない）
--    登録済みの版はDBの状態のまま。新しい版は、同じシナリオのより新しい有効版がDBか入力にあれば配信対象外
CREATE TEMP TABLE otuge_pose_effect ON COMMIT DROP AS
SELECT i.pose_id, i.revision, i.is_active AS requested_active,
  CASE WHEN p.id IS NOT NULL THEN p.is_active
       ELSE i.is_active
         AND NOT EXISTS (SELECT 1 FROM public.pose_versions q WHERE q.pose_id = i.pose_id AND q.revision > i.revision AND q.is_active)
         AND NOT EXISTS (SELECT 1 FROM otuge_pose_import j WHERE j.pose_id = i.pose_id AND j.revision > i.revision AND j.is_active)
  END AS active_after
FROM otuge_pose_import i
LEFT JOIN public.pose_versions p USING (pose_id, revision);

-- 4. 版の切り替え（配信対象になる最新版があるシナリオだけ、古い版を配信対象外にする。is_active は不変項目ではない）
--    1シナリオ1有効版の一意制約（0008）を満たすため、新しい版の登録より先に行う
UPDATE public.pose_versions p
SET is_active = false
FROM (
  SELECT e.pose_id, max(e.revision) AS revision
  FROM otuge_pose_effect e
  WHERE e.requested_active AND e.active_after
  GROUP BY e.pose_id
) w
WHERE p.pose_id = w.pose_id
  AND p.revision < w.revision
  AND p.is_active;

-- 5. 新しい行の登録（登録済みの版は何もしない）
INSERT INTO public.pose_versions (${COLS.join(', ')})
SELECT i.pose_id, i.revision, i.asset_url, i.frame_seconds, i.description, i.draft_body, i.camera_id,
  i.display_settings, i.license_note, i.credit_text, e.active_after, i.window_start, i.window_end
FROM otuge_pose_import i
JOIN otuge_pose_effect e USING (pose_id, revision)
ORDER BY i.ord
ON CONFLICT (pose_id, revision) DO NOTHING;

-- 6. 1つのシナリオに配信対象の版は1つまで（0008の一意制約と同じ。制約がないDBでも中止する）
DO $otuge$
DECLARE
  r record;
BEGIN
  SELECT p.pose_id, count(*) AS n INTO r
  FROM public.pose_versions p
  WHERE p.is_active AND p.pose_id IN (SELECT pose_id FROM otuge_pose_import)
  GROUP BY p.pose_id
  HAVING count(*) > 1
  ORDER BY 1
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'シナリオ % に配信対象の版が % 件あります。どの版を配信するか確認してください', r.pose_id, r.n
      USING ERRCODE = 'check_violation';
  END IF;
END
$otuge$;

COMMIT;

-- 確認1: 今回のシナリオの全版（is_active = t が配信対象。シナリオごとに多くて1件）
SELECT p.pose_id AS scenario_id, p.revision, p.is_active,
  p.display_settings->>'poseId' AS material_pose_id,
  p.display_settings->>'backgroundId' AS background_id,
  p.camera_id, p.window_start, p.window_end,
  char_length(btrim(p.draft_body)) AS draft_chars,
  octet_length(p.display_settings::text) AS display_settings_bytes
FROM public.pose_versions p
WHERE p.pose_id IN (${scenarioList})
ORDER BY p.pose_id, p.revision;

-- 確認2: 抽選対象（is_active）の行数。legacy は描画情報のない旧ポーズ（dev_disable_legacy_poses.sql で外せる）
SELECT count(*) FILTER (WHERE display_settings <> '{}'::jsonb) AS active_with_render,
  count(*) FILTER (WHERE display_settings = '{}'::jsonb) AS active_legacy
FROM public.pose_versions
WHERE is_active;
`;
}
