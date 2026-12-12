const bundledBaseVrm = new URL('../models/sakurada-fumiriya.vrm', import.meta.url);

export const bundledBaseVrmName = '桜田 史利矢（腕の比率を調整）';

export async function openBundledBaseVrm() {
  // Preprocessing loads the model more than once and embeds it in the result.
  // Fetch it once, then pass the same local object URL to all of those steps.
  const response = await fetch(bundledBaseVrm);
  if (!response.ok) throw new Error(`同梱の素体 VRM を読み込めない（HTTP ${response.status}）。`);
  return URL.createObjectURL(await response.blob());
}
