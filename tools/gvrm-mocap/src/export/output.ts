// 書き出し先。ディスクに直接書く(保存ダイアログ)か、メモリにためて最後にダウンロードするか。
// 動画の muxer は先頭へ戻って書く(位置指定の書き込み)ので、どちらも position を受け取る。
import { download } from '../record/project';

export interface Output {
  /** position を省くと、直前の書き込みの続きに書く(GIF・zip のように先頭から順に書く形式用) */
  write(data: Uint8Array, position?: number): void;
  /** ここまでの書き込みが済むのを待つ(書き込みがたまり続けないように、1 コマごとに呼ぶ。失敗もここで分かる) */
  drain(): Promise<void>;
  /** 書き終えて確定する(ディスクなら閉じる、メモリならダウンロードを始める) */
  close(): Promise<void>;
  /** 途中でやめる(ディスクの書きかけのファイルは捨てる) */
  abort(): Promise<void>;
}

/** メモリで確保できる ArrayBuffer の上限の目安(これを超える書き出しはメモリ経由にしない) */
export const MEMORY_LIMIT = 2 * 1024 ** 3 - 1024 ** 2;

/** 保存ダイアログを出せるブラウザか(Chrome・Edge) */
export const canPickFile = () => typeof window.showSaveFilePicker === 'function';

/**
 * 保存ダイアログを出して、書き込み先のファイルを選ばせる。キャンセルされたら null。
 * ダイアログは「ユーザーの操作の直後」でないと開けないので、ボタンを押した直後(await の前)に呼ぶこと
 */
export async function pickFile(suggestedName: string, mime: string, ext: string): Promise<FileSystemFileHandle | null> {
  try {
    return await window.showSaveFilePicker!({ suggestedName, types: [{ description: ext.toUpperCase(), accept: { [mime]: [`.${ext}`] } }] });
  } catch (e) {
    if ((e as DOMException).name === 'AbortError') return null;
    throw e;
  }
}

/** ディスクに直接書く。書き込みは順番を守る必要があるので 1 本の鎖にして、失敗は close / abort で報告する */
export async function fileOutput(handle: FileSystemFileHandle): Promise<Output> {
  const w = await handle.createWritable();
  let chain: Promise<void> = Promise.resolve();
  let error: unknown = null;
  return {
    write(data, position) {
      // 書き込みは呼んだ順にキューに入る(ここで待たない)。失敗は鎖に集めて、close / abort で報告する
      const d = data as Uint8Array<ArrayBuffer>; // muxer が渡すのは普通の ArrayBuffer(型だけ SharedArrayBuffer を含む)
      const p = w.write(position === undefined ? d : { type: 'write', position, data: d });
      chain = chain.then(() => p).catch((e) => void (error ??= e));
    },
    async drain() {
      await chain;
      if (error) throw error;
    },
    async close() {
      await chain;
      if (error) {
        await w.abort().catch(() => {});
        throw error;
      }
      await w.close();
    },
    async abort() {
      await chain.catch(() => {});
      await w.abort().catch(() => {});
    },
  };
}

/** メモリにためる。位置指定の書き込みに対応するため、大きくなる配列に書き込む */
export function memoryOutput(filename: string, mime: string): Output {
  let buf = new Uint8Array(1024 * 1024);
  let end = 0; // 書いた範囲の終わり
  let pos = 0; // 次に書く位置
  return {
    write(data, position) {
      if (position !== undefined) pos = position;
      const need = pos + data.length;
      if (need > MEMORY_LIMIT) throw new Error('メモリに収まらないサイズです。Chrome・Edge の保存ダイアログで書き出してください');
      if (need > buf.length) {
        const bigger = new Uint8Array(Math.min(MEMORY_LIMIT, Math.max(need, buf.length * 2)));
        bigger.set(buf.subarray(0, end));
        buf = bigger;
      }
      buf.set(data, pos);
      pos = need;
      end = Math.max(end, need);
    },
    async drain() {},
    async close() {
      download(buf.subarray(0, end), filename, mime);
    },
    async abort() {
      buf = new Uint8Array(0);
    },
  };
}
