// モデルの置き場所: public/models/ に同名のファイルがあればそれを使い、なければ公式の配布元から読む(PoseTracker と同じ約束)。
export async function resolveModelUrl(file: string, official: string): Promise<string> {
  const local = `${import.meta.env.BASE_URL}models/${file}`;
  try {
    const res = await fetch(local, { method: 'HEAD' });
    const type = res.headers.get('content-type') ?? '';
    if (res.ok && !type.includes('text/html')) return local;
  } catch {
    /* ローカルにない */
  }
  return official;
}
