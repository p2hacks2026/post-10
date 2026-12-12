// 描画検証に使う分身（GVRM）の数え方と、納品の種別の判定（外部依存なし）。
// 「異なる2人分」は、ファイルの内容（SHA-256）が異なるGVRMが2件以上あることで確かめる。
// 同じファイルを別名で置いても1人として数える。別人かどうかの最終確認は、置いた人が行う。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const FORMAL_MIN_AVATARS = 2;

export function fileStamp(file) {
  const st = fs.statSync(file);
  return { name: path.basename(file), size: st.size, mtimeMs: Math.round(st.mtimeMs) };
}

export function sameStamp(a, b) {
  return Boolean(a && b && a.name === b.name && a.size === b.size && a.mtimeMs === b.mtimeMs);
}

function sha256(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

/** files: GVRMの絶対パスの配列 → { unique: [{ name, file, sha256 }], duplicates: [{ name, sameAs }] } */
export function distinctAvatars(files) {
  const seen = new Map();
  const unique = [], duplicates = [];
  for (const file of files) {
    const hash = sha256(file);
    const name = path.basename(file);
    if (seen.has(hash)) duplicates.push({ name, sameAs: seen.get(hash) });
    else { seen.set(hash, name); unique.push({ name, file, sha256: hash }); }
  }
  return { unique, duplicates };
}

/** 正式納品は異なる2人分以上が必要。仮納品（provisional）は1人分から可。 */
export function deliveryMode(uniqueCount, provisional) {
  if (uniqueCount < 1) return { ok: false, message: '分身（GVRM）が1件もありません。local-data/gvrm/ に置いてください。' };
  if (provisional) {
    return { ok: true, mode: 'provisional', label: '仮納品（検証不足）', complete: uniqueCount >= FORMAL_MIN_AVATARS };
  }
  if (uniqueCount < FORMAL_MIN_AVATARS) {
    return { ok: false, message: `正式納品には、内容の異なる分身（GVRM）${FORMAL_MIN_AVATARS}人分での描画検証が必要です（今は ${uniqueCount} 人分）。` +
      '2人目を local-data/gvrm/ に置くか、検証不足と明記した仮納品にする場合は --provisional を付けてください。' };
  }
  return { ok: true, mode: 'formal', label: '正式納品', complete: true };
}
