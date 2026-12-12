// 納品用「ポーズ定義JSON」の検査（外部依存なし）。
// 形と規則は specs/002-oracle-web-mvp/contracts/pose-render.md の
// 「正式なポーズの一括登録」「display_settings の形」と、DBの制約（0001・0003・0005）に合わせる。
// ここで通ったものは、BE担当が一括登録（SQL化）するときにDBのCHECK制約で落ちないことを目指す。

export const VRM1_BONES = new Set([
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head', 'leftEye', 'rightEye', 'jaw',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes',
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
  'leftThumbMetacarpal', 'leftThumbProximal', 'leftThumbDistal', 'leftIndexProximal', 'leftIndexIntermediate', 'leftIndexDistal',
  'leftMiddleProximal', 'leftMiddleIntermediate', 'leftMiddleDistal', 'leftRingProximal', 'leftRingIntermediate', 'leftRingDistal',
  'leftLittleProximal', 'leftLittleIntermediate', 'leftLittleDistal',
  'rightThumbMetacarpal', 'rightThumbProximal', 'rightThumbDistal', 'rightIndexProximal', 'rightIndexIntermediate', 'rightIndexDistal',
  'rightMiddleProximal', 'rightMiddleIntermediate', 'rightMiddleDistal', 'rightRingProximal', 'rightRingIntermediate', 'rightRingDistal',
  'rightLittleProximal', 'rightLittleIntermediate', 'rightLittleDistal',
]);

const ID_RE = /^[a-z0-9_]{1,64}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const round6 = (v) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r; };
const numArray = (v, len, absMax) => Array.isArray(v) && v.length === len && v.every((n) => isNum(n) && Math.abs(n) <= absMax);
const onlyKeys = (o, allowed) => Object.keys(o).filter((k) => !allowed.includes(k));

/** 静止ポーズJSONを、DBに入る形（4キーだけ・四元数を正規化・小数6桁）にそろえる。 */
export function normalizeStaticPose(sp, warn = () => {}) {
  const bones = {};
  for (const [name, q] of Object.entries(sp.bones || {})) {
    if (!VRM1_BONES.has(name)) { warn(`VRM 1.0 のボーン名ではないため除外: ${name}`); continue; }
    if (!Array.isArray(q) || q.length !== 4 || !q.every(isNum)) { bones[name] = q; continue; }
    const len = Math.hypot(...q) || 1;
    bones[name] = q.map((n) => round6(n / len));
  }
  let hipsPosition = sp.hipsPosition ?? null;
  if (isObj(hipsPosition)) {
    const h = { yRatio: isNum(hipsPosition.yRatio) ? round6(hipsPosition.yRatio) : hipsPosition.yRatio };
    if ('inPlace' in hipsPosition) h.inPlace = hipsPosition.inPlace;
    if ('xzRatio' in hipsPosition) h.xzRatio = Array.isArray(hipsPosition.xzRatio) ? hipsPosition.xzRatio.map((n) => (isNum(n) ? round6(n) : n)) : hipsPosition.xzRatio;
    hipsPosition = h;
  }
  return { format: sp.format, coordinateSystem: sp.coordinateSystem, hipsPosition, bones };
}

/** DBの otuge_pose_render_settings_is_valid と同じ規則。問題の一覧を返す（空なら合格）。 */
export function checkDisplaySettings(ds) {
  const e = [];
  if (!isObj(ds)) return ['display_settings が object ではない'];
  const size = Buffer.byteLength(JSON.stringify(ds));
  if (size > 16384) e.push(`display_settings が16KiBを超える（${size} B）`);
  const extra = onlyKeys(ds, ['renderFormat', 'poseId', 'backgroundId', 'camera', 'staticPose']);
  if (extra.length) e.push(`display_settings に不明なキー: ${extra.join(', ')}`);
  if (ds.renderFormat !== 'otuge-pose-render-v1') e.push('renderFormat が otuge-pose-render-v1 ではない');
  if (typeof ds.poseId !== 'string' || !ID_RE.test(ds.poseId)) e.push(`poseId の形式が不正: ${ds.poseId}`);
  if (typeof ds.backgroundId !== 'string' || !ID_RE.test(ds.backgroundId)) e.push(`backgroundId の形式が不正（英小文字・数字・_ の64字以内）: ${ds.backgroundId}`);
  e.push(...checkCamera(ds.camera).map((m) => `camera: ${m}`));
  e.push(...checkStaticPose(ds.staticPose).map((m) => `staticPose: ${m}`));
  return e;
}

export function checkCamera(c) {
  const e = [];
  if (!isObj(c)) return ['object ではない'];
  const req = ['width', 'height', 'fov', 'near', 'far', 'position', 'lookAt', 'scaleWithAvatar'];
  const missing = req.filter((k) => !(k in c));
  if (missing.length) e.push(`必須キーがない: ${missing.join(', ')}`);
  const extra = onlyKeys(c, [...req, 'referenceModelScale']);
  if (extra.length) e.push(`不明なキー: ${extra.join(', ')}`);
  for (const k of ['width', 'height']) if (!(Number.isInteger(c[k]) && c[k] >= 64 && c[k] <= 2048)) e.push(`${k} は整数64〜2048`);
  if (!(isNum(c.fov) && c.fov >= 1 && c.fov <= 120)) e.push('fov は1〜120');
  if (!(isNum(c.near) && isNum(c.far) && c.near > 0 && c.near < c.far && c.far <= 10000)) e.push('0 < near < far <= 10000 を満たさない');
  if (!numArray(c.position, 3, 100)) e.push('position は数値3つ（各|x|≤100）');
  if (!numArray(c.lookAt, 3, 100)) e.push('lookAt は数値3つ（各|x|≤100）');
  if (numArray(c.position, 3, 100) && numArray(c.lookAt, 3, 100) && c.position.every((v, i) => v === c.lookAt[i])) e.push('position と lookAt が同じ');
  if (typeof c.scaleWithAvatar !== 'boolean') e.push('scaleWithAvatar は true/false');
  if (c.scaleWithAvatar === true && !(isNum(c.referenceModelScale) && c.referenceModelScale > 0 && c.referenceModelScale <= 100)) e.push('scaleWithAvatar が true のとき referenceModelScale（0より大きく100以下）が必要');
  if ('referenceModelScale' in c && !(isNum(c.referenceModelScale) && c.referenceModelScale > 0 && c.referenceModelScale <= 100)) e.push('referenceModelScale は0より大きく100以下');
  if (c.width && c.height && Math.abs(c.width / c.height - 21 / 29) > 0.01) e.push(`縦横比が写真面の21:29ではない（${c.width}×${c.height}。標準は672×928）`);
  return e;
}

export function checkStaticPose(sp) {
  const e = [];
  if (!isObj(sp)) return ['object ではない'];
  const extra = onlyKeys(sp, ['format', 'coordinateSystem', 'hipsPosition', 'bones']);
  if (extra.length) e.push(`不明なキー（抽出メタ情報は入れない）: ${extra.join(', ')}`);
  if (sp.format !== 'otuge-static-pose-v1') e.push('format が otuge-static-pose-v1 ではない');
  if (sp.coordinateSystem !== 'vrm1-normalized-humanoid') e.push('coordinateSystem が vrm1-normalized-humanoid ではない');
  if (!('hipsPosition' in sp)) e.push('hipsPosition がない（null は可）');
  else if (sp.hipsPosition !== null) {
    const h = sp.hipsPosition;
    if (!isObj(h)) e.push('hipsPosition は null か object');
    else {
      const x = onlyKeys(h, ['yRatio', 'inPlace', 'xzRatio']);
      if (x.length) e.push(`hipsPosition に不明なキー: ${x.join(', ')}`);
      if (!(isNum(h.yRatio) && h.yRatio > 0 && h.yRatio <= 3)) e.push('hipsPosition.yRatio は0より大きく3以下');
      if ('inPlace' in h && typeof h.inPlace !== 'boolean') e.push('hipsPosition.inPlace は true/false');
      if ('xzRatio' in h && !numArray(h.xzRatio, 2, 10)) e.push('hipsPosition.xzRatio は数値2つ（各|x|≤10）');
    }
  }
  if (!isObj(sp.bones)) e.push('bones が object ではない');
  else {
    const entries = Object.entries(sp.bones);
    if (entries.length < 1 || entries.length > 55) e.push(`bones は1〜55件（${entries.length}件）`);
    for (const [name, q] of entries) {
      if (!VRM1_BONES.has(name)) e.push(`VRM 1.0 のボーン名ではない: ${name}`);
      if (!numArray(q, 4, 1)) { e.push(`${name} の四元数が数値4つ（各|x|≤1）ではない`); continue; }
      if (Math.abs(Math.hypot(...q) - 1) > 0.001) e.push(`${name} の四元数の長さが1ではない`);
    }
  }
  return e;
}

/**
 * ポーズ定義JSON全体を検査する。
 * readPose(path) は poses[].staticPoseFile を読み込んで object を返す関数（読めなければ例外）。
 * 戻り値: { errors, warnings, rows }。rows はシチュエーション1件＝pose_versions 1行の内容（SQL化の前段の確認用）。
 */
export function validateManifest(m, readPose) {
  const errors = [], warnings = [], rows = [];
  if (!isObj(m)) return { errors: ['トップレベルが object ではない'], warnings, rows };
  if (m.manifestVersion !== 1) errors.push('manifestVersion は 1');
  const top = onlyKeys(m, ['manifestVersion', 'poses', 'scenarios']);
  if (top.length) warnings.push(`契約にないトップレベルのキーは登録に使われない: ${top.join(', ')}`);
  if (!Array.isArray(m.poses) || !m.poses.length) errors.push('poses が空');
  if (!Array.isArray(m.scenarios) || !m.scenarios.length) errors.push('scenarios が空');
  if (errors.length) return { errors, warnings, rows };

  const poses = new Map();
  m.poses.forEach((p, i) => {
    const at = `poses[${i}]${p?.poseId ? `（${p.poseId}）` : ''}`;
    if (!isObj(p)) { errors.push(`${at}: object ではない`); return; }
    const extra = onlyKeys(p, ['poseId', 'staticPoseFile', 'sourceLabel', 'frameSeconds', 'licenseStatus', 'licenseNote', 'creditText']);
    if (extra.length) warnings.push(`${at}: 契約にないキーは登録に使われない: ${extra.join(', ')}`);
    if (typeof p.poseId !== 'string' || !ID_RE.test(p.poseId)) errors.push(`${at}: poseId は英小文字・数字・_ の64字以内`);
    else if (!p.poseId.startsWith('pose_')) warnings.push(`${at}: poseId は pose_ で始める慣例`);
    if (poses.has(p.poseId)) errors.push(`${at}: poseId が重複`);
    if (typeof p.sourceLabel !== 'string' || !p.sourceLabel.trim()) errors.push(`${at}: sourceLabel（抽出元の記録。例 static-pose:otuge_all_motions@60.767）が空`);
    if (!(isNum(p.frameSeconds) && p.frameSeconds >= 0 && p.frameSeconds <= 99999.999)) errors.push(`${at}: frameSeconds は0以上の数値`);
    else if (Math.round(p.frameSeconds * 1000) / 1000 !== p.frameSeconds) warnings.push(`${at}: frameSeconds はDBで小数3桁に丸められる`);
    if (!['confirmed', 'pending'].includes(p.licenseStatus)) errors.push(`${at}: licenseStatus は "confirmed" か "pending"`);
    else if (p.licenseStatus !== 'confirmed') warnings.push(`${at}: licenseStatus が confirmed ではないため、このポーズを使うシチュエーションは配信対象外（is_active = false）で登録される`);
    for (const k of ['licenseNote', 'creditText']) {
      if (typeof p[k] !== 'string' || !p[k].trim()) errors.push(`${at}: ${k} が空`);
      else if (/^（.*）$/.test(p[k].trim())) errors.push(`${at}: ${k} がテンプレートの記入例のまま`);
    }
    let staticPose = null;
    if (typeof p.staticPoseFile !== 'string' || !p.staticPoseFile.trim()) errors.push(`${at}: staticPoseFile が空`);
    else {
      try {
        const raw = readPose(p.staticPoseFile);
        staticPose = normalizeStaticPose(raw, (w) => warnings.push(`${at}: ${w}`));
        const extraRaw = onlyKeys(raw, ['format', 'coordinateSystem', 'hipsPosition', 'bones']);
        if (extraRaw.length) warnings.push(`${at}: 静止ポーズJSONの余分なキーは登録時に捨てられる: ${extraRaw.join(', ')}`);
        const pe = checkStaticPose(staticPose);
        pe.forEach((x) => errors.push(`${at}: staticPose: ${x}`));
      } catch (err) { errors.push(`${at}: staticPoseFile を読めない（${p.staticPoseFile}）: ${err.message}`); }
    }
    poses.set(p.poseId, { ...p, staticPose, used: 0 });
  });

  const seen = new Set();
  m.scenarios.forEach((s, i) => {
    const at = `scenarios[${i}]${s?.scenarioId ? `（${s.scenarioId} rev${s.revision}）` : ''}`;
    if (!isObj(s)) { errors.push(`${at}: object ではない`); return; }
    const allowed = ['scenarioId', 'revision', 'poseId', 'cameraId', 'camera', 'backgroundId', 'description', 'draftBody', 'windowStart', 'windowEnd', 'active'];
    const extra = onlyKeys(s, allowed);
    if (extra.length) warnings.push(`${at}: 契約にないキーは登録に使われない: ${extra.join(', ')}`);
    if (typeof s.scenarioId !== 'string' || !ID_RE.test(s.scenarioId)) errors.push(`${at}: scenarioId は英小文字・数字・_ の64字以内`);
    else if (!s.scenarioId.startsWith('scn_')) warnings.push(`${at}: scenarioId は scn_ で始める慣例`);
    if (!(Number.isInteger(s.revision) && s.revision >= 1 && s.revision <= 2147483647)) errors.push(`${at}: revision は1〜2147483647の整数`);
    const key = `${s.scenarioId}#${s.revision}`;
    if (seen.has(key)) errors.push(`${at}: scenarioId と revision の組が重複`);
    seen.add(key);
    const pose = poses.get(s.poseId);
    if (!pose) errors.push(`${at}: poseId ${s.poseId} が poses にない`); else pose.used++;
    if (typeof s.cameraId !== 'string' || !s.cameraId.trim()) errors.push(`${at}: cameraId（カメラの呼び名。例 cheki_fullbody_angle）が空`);
    if (typeof s.description !== 'string' || !s.description.trim()) errors.push(`${at}: description（LLMに渡すポーズの説明）が空`);
    else if (/^（.*）$/.test(s.description.trim())) errors.push(`${at}: description がテンプレートの記入例のまま`);
    if (typeof s.draftBody !== 'string' || !s.draftBody.trim()) errors.push(`${at}: draftBody（原案）が空`);
    else {
      const len = [...s.draftBody.trim()].length;
      if (len > 120) errors.push(`${at}: draftBody は120字以内（${len}字）`);
      if (/^（.*）$/.test(s.draftBody.trim())) errors.push(`${at}: draftBody がテンプレートの記入例のまま`);
      if (/\d{1,2}月\d{1,2}日|\d{1,2}:\d{2}/.test(s.draftBody)) warnings.push(`${at}: draftBody に日付・時刻らしき文字がある（日時はBEが本文の前に付ける）`);
    }
    const ws = s.windowStart ?? null, we = s.windowEnd ?? null;
    if ((ws === null) !== (we === null)) errors.push(`${at}: windowStart と windowEnd は両方指定するか両方 null`);
    for (const [k, v] of [['windowStart', ws], ['windowEnd', we]]) {
      if (v === null) continue;
      const mt = typeof v === 'string' && TIME_RE.exec(v);
      if (!mt) errors.push(`${at}: ${k} は "HH:MM"（00:00〜23:55）`);
      else if (Number(mt[2]) % 5) errors.push(`${at}: ${k} は5分刻み`);
    }
    if (ws !== null && ws === we) warnings.push(`${at}: windowStart と windowEnd が同じ（その時刻だけになる）`);
    if (typeof s.active !== 'boolean') errors.push(`${at}: active は true/false`);
    const ds = { renderFormat: 'otuge-pose-render-v1', poseId: s.poseId, backgroundId: s.backgroundId, camera: s.camera, staticPose: pose?.staticPose ?? null };
    if (pose?.staticPose) checkDisplaySettings(ds).forEach((x) => errors.push(`${at}: ${x}`));
    else {
      if (typeof s.backgroundId !== 'string' || !ID_RE.test(s.backgroundId)) errors.push(`${at}: backgroundId は英小文字・数字・_ の64字以内`);
      checkCamera(s.camera).forEach((x) => errors.push(`${at}: camera: ${x}`));
    }
    if (typeof s.backgroundId === 'string' && ID_RE.test(s.backgroundId) && !s.backgroundId.startsWith('bg_')) warnings.push(`${at}: backgroundId は bg_ で始める慣例`);
    rows.push({
      pose_id: s.scenarioId, revision: s.revision, asset_url: pose?.sourceLabel, frame_seconds: pose?.frameSeconds,
      description: s.description, draft_body: s.draftBody, camera_id: s.cameraId,
      license_note: pose?.licenseNote, credit_text: pose?.creditText,
      is_active: Boolean(s.active && pose?.licenseStatus === 'confirmed'), window_start: ws, window_end: we,
      display_settings: ds, display_settings_bytes: Buffer.byteLength(JSON.stringify(ds)),
    });
  });
  for (const p of poses.values()) if (p.poseId && !p.used) warnings.push(`poses（${p.poseId}）: どのシチュエーションからも使われていない`);
  const byScenario = new Map();
  for (const r of rows) { if (!byScenario.has(r.pose_id)) byScenario.set(r.pose_id, []); byScenario.get(r.pose_id).push(r); }
  for (const [id, list] of byScenario) if (list.filter((r) => r.is_active).length > 1) warnings.push(`${id}: 有効な版が複数ある（登録時は最新版以外が無効化される）`);
  return { errors, warnings, rows };
}
