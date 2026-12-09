export const maxAvatarBytes = 50 * 1024 ** 2
export const avatarMediaType = 'application/octet-stream'

export type ConversionRequest = { type: 'convert'; file: File; fitArms: boolean; useGPU: boolean }

export type ConversionMessage =
  | { type: 'ready' }
  | { type: 'stage'; stage: string }
  | { type: 'progress' }
  | { type: 'converted'; gvrm: Blob }
  | { type: 'failed'; reason: 'conversion' | 'preview' | 'size' | 'webgl'; errorId?: string }
