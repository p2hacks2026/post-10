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
  fields: string[]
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

export interface Fortune {
  id: string
  publishDate: string
  targetDate: string
  body: string
  render: {
    avatar: StorageRef
    pose: { poseId: string; assetUrl: string; frameSeconds: number; cameraId: string }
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
  constructor(readonly status: number, readonly payload: ErrorResponse) {
    super(payload.code)
    this.name = 'ApiError'
  }
}

export interface OtugeApi {
  getMe(): Promise<Me>
  saveProfile(profile: ProfileInput): Promise<Profile>
  getConsent(): Promise<ConsentNotice>
  acceptConsent(input: ConsentAcceptance): Promise<ConsentAcceptance>
  startAvatarUpload(input: AvatarUploadInput): Promise<AvatarUpload>
  finishAvatarUpload(uploadId: string): Promise<{ avatarId: string }>
  uploadAvatar(ref: StorageRef, gvrm: Blob): Promise<void>
  download(ref: StorageRef): Promise<Blob>
  getLatestFortune(): Promise<LatestFortune>
  retryInitial(): Promise<{ initialStatus: 'processing' }>
  setDelivery(input: { enabled: boolean }): Promise<Delivery>
}
