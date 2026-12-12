// 録画データの保存と読み込み(F10)
import type { AvatarCalibrationStore } from '../avatar/calibration';
import type { Calibration, ProjectFile, RawFrame, SolverOptions } from '../types';

export function createProject(
  frames: RawFrame[],
  calibration: Calibration | null,
  options: SolverOptions,
  trim: { start: number; end: number } | null,
  avatarCalibration?: AvatarCalibrationStore,
): ProjectFile {
  return {
    format: 'gvrm-mocap-project',
    version: 1,
    createdAt: new Date().toISOString(),
    options,
    calibration,
    // 小数 5 桁に丸めてファイルを小さくする(0.01 mm 程度なので精度には影響しない)
    frames: frames.map((f) => ({
      ...f,
      image: f.image.map(round),
      world: f.world.map(round),
    })),
    trim,
    ...(avatarCalibration ? { avatarCalibration } : {}),
  };
}

const r = (v: number) => Math.round(v * 1e5) / 1e5;
const round = (p: { x: number; y: number; z: number; visibility?: number }) => ({
  x: r(p.x),
  y: r(p.y),
  z: r(p.z),
  visibility: p.visibility === undefined ? undefined : r(p.visibility),
});

export function parseProject(text: string): ProjectFile {
  const data = JSON.parse(text) as ProjectFile;
  if (data.format !== 'gvrm-mocap-project' || !Array.isArray(data.frames)) {
    throw new Error('このアプリのプロジェクトファイルではありません');
  }
  return data;
}

/** 日時入りのファイル名(例: mocap_20261206_113000.vrma) */
export function timestampName(ext: string, prefix = 'mocap') {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${prefix}_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`;
}

export function download(data: BlobPart, filename: string, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
