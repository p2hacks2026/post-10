// 出力フォルダの安全な扱い（外部依存なし）。
// 再帰削除は「決めた親フォルダの中」だけに限り、親そのもの・外側・シンボリックリンクの先は消さない。
import fs from 'node:fs';
import path from 'node:path';

/** 納品物の名前: 英数字で始まり、英数字・_・- の64字以内（. や / は使えない＝ .. や別フォルダを指せない） */
export const DELIVERY_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function checkDeliveryName(name) {
  if (typeof name !== 'string' || !DELIVERY_NAME_RE.test(name)) {
    throw new Error(`納品物の名前が不正です: ${JSON.stringify(name)}（英数字で始まり、英数字・_・- の64字以内）`);
  }
  return name;
}

function realDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return fs.realpathSync(dir);
}

/** child が root の直下（1階層だけ下）であることを確かめ、正規化した絶対パスを返す。 */
export function childOf(root, name) {
  const base = realDir(root);
  const target = path.resolve(base, name);
  if (path.dirname(target) !== base || path.basename(target) !== name) throw new Error(`出力先が ${base} の直下ではありません: ${target}`);
  return target;
}

/** target が root の中（root 自身は不可）のときだけ再帰削除する。シンボリックリンクはリンク自体だけを消す。 */
export function safeRemove(target, root) {
  if (!fs.existsSync(root)) return false;
  const base = fs.realpathSync(root);
  const abs = path.resolve(target);
  const parentReal = fs.existsSync(path.dirname(abs)) ? fs.realpathSync(path.dirname(abs)) : path.dirname(abs);
  const resolved = path.join(parentReal, path.basename(abs));
  if (resolved === base || !resolved.startsWith(base + path.sep)) throw new Error(`削除を中止しました（${base} の外か、そのものです）: ${resolved}`);
  let st;
  try { st = fs.lstatSync(resolved); } catch { return false; }
  if (st.isSymbolicLink() || !st.isDirectory()) fs.rmSync(resolved, { force: true });
  else fs.rmSync(resolved, { recursive: true, force: true });
  return true;
}

/** 既存の納品物（フォルダ・zip）と重ならない名前を返す。同じ名前があれば _2, _3 … を付ける。既存は消さない。 */
export function nextFreeName(root, base) {
  checkDeliveryName(base);
  const dir = realDir(root);
  const taken = (n) => fs.existsSync(path.join(dir, n)) || fs.existsSync(path.join(dir, `${n}.zip`));
  if (!taken(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const n = `${base}_${i}`;
    if (n.length > 64) break;
    if (!taken(n)) return checkDeliveryName(n);
  }
  throw new Error(`空いている名前が見つかりません: ${base}`);
}
