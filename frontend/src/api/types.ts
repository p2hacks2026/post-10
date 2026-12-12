// JSON contract: specs/002-oracle-web-mvp/contracts/api.md
export interface Profile {
  occupation: string | null
  about: string | null
  gender: string | null
  birthDate: string | null
}

export interface ProfileInput extends Profile {
  occupation: string
  about: string
}

export interface Delivery {
  enabled: boolean
  resumeOn: string | null
}

export interface Consent {
  version: string
  accepted: boolean
}

export interface ConsentAcceptance extends Consent {
  accepted: true
}

export interface ConsentNotice extends Consent {
  provider: string
  purpose: string
  /** Profile-derived items sent to the LLM, as keys (e.g. "occupation", "age"). */
  fields: string[]
  /** Items the app adds to the same request (e.g. "poseDescription"). Optional for older servers. */
  contextFields?: string[]
}

/** All four profile items are required (D-13, decided 2026-12-12). */
export function isProfileComplete(profile: Profile): boolean {
  return Boolean(profile.occupation?.trim() && profile.about?.trim() && profile.gender?.trim() && profile.birthDate)
}

export type InitialStatus = 'missing_requirements' | 'processing' | 'failed' | 'paused' | 'completed'

export interface Me {
  profile: Profile
  consent: Consent
  avatar: { id: string } | null
  delivery: Delivery
  initialStatus: InitialStatus
}

export interface StorageRef {
  bucket: string
  objectKey: string
}

export interface AvatarUploadInput {
  byteSize: number
  mediaType: string
  requestKey: string
}

export interface AvatarUpload extends StorageRef {
  uploadId: string
}

export interface StaticPose {
  format: string
  coordinateSystem: string
  hipsPosition: { yRatio: number; inPlace?: boolean; xzRatio?: [number, number] } | null
  bones: Record<string, [number, number, number, number]>
}

export interface FortuneCamera {
  width: number
  height: number
  fov: number
  near: number
  far: number
  position: [number, number, number]
  lookAt: [number, number, number]
  scaleWithAvatar: boolean
  referenceModelScale?: number
}

export type FortunePose = {
  poseId: string
  cameraId: string
} & (
  | { scenarioId: string; backgroundId: string | null; camera: FortuneCamera | null; staticPose: StaticPose | null }
  // 0005 適用前の共有環境では描画データがない。
  | { assetUrl: string; frameSeconds: number; backgroundId?: never; camera?: never; staticPose?: never }
)

export interface Fortune {
  id: string
  publishDate: string
  targetDate: string
  body: string
  render: {
    avatar: StorageRef
    pose: FortunePose
    image: StorageRef | null
  }
}

export type LatestFortune =
  | { status: 'waiting' }
  | { status: 'stopped' }
  | { status: 'published'; fortune: Fortune }

export interface ErrorResponse {
  code: string
  fieldErrors?: Partial<Record<keyof Profile | keyof AvatarUploadInput | 'file', string>>
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly payload: ErrorResponse, readonly retryAfter?: string | null) {
    super(payload.code)
    this.name = 'ApiError'
  }
}

export type PushConfig = { available: true; publicKey: string } | { available: false; publicKey: null }
export type PushRegistration = { subscriptionId: string; enabled: true }
export interface PushApi {
  config(): Promise<PushConfig>
  status(endpoint: string): Promise<PushRegistration | { subscriptionId: null; enabled: false }>
  register(subscription: PushSubscriptionJSON): Promise<PushRegistration>
  remove(id: string): Promise<{ enabled: false }>
}

export interface OtugeApi {
  push?: PushApi
  getMe(): Promise<Me>
  saveProfile(profile: ProfileInput): Promise<Profile>
  getConsent(): Promise<ConsentNotice>
  acceptConsent(input: ConsentAcceptance): Promise<ConsentAcceptance>
  startAvatarUpload(input: AvatarUploadInput): Promise<AvatarUpload>
  finishAvatarUpload(uploadId: string, signal?: AbortSignal): Promise<{ avatarId: string }>
  uploadAvatar(ref: StorageRef, gvrm: Blob): Promise<void>
  download(ref: StorageRef, signal?: AbortSignal): Promise<Blob>
  getLatestFortune(): Promise<LatestFortune>
  retryInitial(): Promise<{ initialStatus: 'processing' }>
  setDelivery(input: { enabled: boolean }): Promise<Delivery>
}
