import { consentNotice, fixtureErrors, scenarios } from './fixtures'
import type { ScenarioId } from './fixtures'
import { ApiError, isProfileComplete } from './types'
import type { LatestFortune, Me, OtugeApi } from './types'

export function createMockApi(scenario: ScenarioId, localGvrm?: File): OtugeApi {
  const fixture = structuredClone(scenarios[scenario])
  const fixtureUrl = import.meta.env.VITE_MOCK_GVRM_URL
  let fortune: LatestFortune = fixture.fortune
  // 公開済みの画面確認では、GVRMなしで実際の写真面の背景を表示する。
  if ((scenario === 'published' || scenario === 'saveFailed') && fortune.status === 'published') {
    fortune.fortune.render.image = { bucket: 'mock', objectKey: 'fixture/background.png' }
  }
  if (scenario === 'staticPose' && !localGvrm && !fixtureUrl && fortune.status === 'published') {
    const pose = fortune.fortune.render.pose
    if ('scenarioId' in pose) {
      fortune.fortune.render.pose = { ...pose, staticPose: null, camera: null, backgroundId: null }
    }
  }
  const reserved = new Set<string>()
  const uploads = new Map<string, Blob>()
  const finished = new Set<string>()

  function getMe(): Me {
    if (!fixture.me) throw new ApiError(401, fixtureErrors.unauthenticated)
    return fixture.me
  }

  function checkInitial(me: Me) {
    if (me.initialStatus === 'missing_requirements' && isProfileComplete(me.profile) &&
        me.consent.accepted && me.avatar && me.delivery.enabled && !me.delivery.resumeOn) {
      me.initialStatus = 'processing'
    }
  }

  function uploadRef(requestKey: string) {
    const uploadId = 'fixture-' + requestKey
    return { uploadId, bucket: 'avatars', objectKey: `fixture/${uploadId}.gvrm` }
  }

  return {
    async getMe() { return structuredClone(getMe()) },
    async saveProfile(profile) {
      const me = getMe()
      const fieldErrors = {
        ...(!profile.occupation.trim() && { occupation: 'required' }),
        ...(!profile.about.trim() && { about: 'required' }),
        ...(!profile.gender?.trim() && { gender: 'required' }),
        ...(!profile.birthDate && { birthDate: 'required' })
      }
      if (Object.keys(fieldErrors).length) {
        throw new ApiError(422, { ...fixtureErrors.invalidInput, fieldErrors })
      }
      me.profile = { ...profile, gender: profile.gender || null, birthDate: profile.birthDate || null }
      checkInitial(me)
      return { ...me.profile }
    },
    async getConsent() {
      // Like the API: always the current notice; accepted only for that version.
      const { consent } = getMe()
      return { ...structuredClone(consentNotice), accepted: consent.accepted && consent.version === consentNotice.version }
    },
    async acceptConsent(input) {
      const me = getMe()
      if (input.version !== consentNotice.version) throw new ApiError(409, { code: 'stale_consent_version' })
      me.consent = { ...input }
      checkInitial(me)
      return { ...input }
    },
    async startAvatarUpload({ requestKey, byteSize }) {
      getMe()
      if (!Number.isInteger(byteSize) || byteSize < 1 || byteSize > 52_428_800) {
        throw new ApiError(422, { code: 'invalid_input' })
      }
      const upload = uploadRef(requestKey)
      reserved.add(upload.objectKey)
      return upload
    },
    async finishAvatarUpload(uploadId) {
      const me = getMe()
      if (!uploads.has(`fixture/${uploadId}.gvrm`)) throw new ApiError(404, { code: 'not_found' })
      if (!finished.has(uploadId)) {
        finished.add(uploadId)
        me.avatar = { id: uploadId }
        checkInitial(me)
      }
      return { avatarId: uploadId }
    },
    async uploadAvatar(ref, gvrm) {
      getMe()
      if (ref.bucket !== 'avatars' || !reserved.has(ref.objectKey)) {
        throw new ApiError(404, { code: 'not_found' })
      }
      if (uploads.has(ref.objectKey)) throw new ApiError(409, { code: 'object_already_exists' })
      uploads.set(ref.objectKey, gvrm)
    },
    async download(ref, signal) {
      getMe()
      signal?.throwIfAborted()
      if (ref.bucket === 'mock' && ref.objectKey === 'fixture/background.png' && fortune.status === 'published') {
        const { composeStill } = await import('../avatar/composeStill')
        signal?.throwIfAborted()
        return composeStill(null, fortune.fortune.id)
      }
      if (scenario === 'staticPose' && ref.bucket === 'avatars' && ref.objectKey === 'fixture/avatar.gvrm') {
        if (localGvrm) return localGvrm
        if (fixtureUrl) {
          const response = await fetch(fixtureUrl, { signal })
          if (response.ok) return response.blob()
        }
      }
      const body = uploads.get(ref.objectKey)
      if (!body) throw new ApiError(404, { code: 'not_found' })
      return body
    },
    async getLatestFortune() {
      getMe()
      return structuredClone(fortune)
    },
    async retryInitial() {
      const me = getMe()
      if (!me.delivery.enabled || me.delivery.resumeOn ||
          (me.initialStatus !== 'failed' && me.initialStatus !== 'processing')) {
        throw new ApiError(409, { code: 'initial_retry_unavailable' })
      }
      me.initialStatus = 'processing'
      return { initialStatus: 'processing' }
    },
    async setDelivery({ enabled }) {
      const me = getMe()
      if (enabled !== me.delivery.enabled) {
        me.delivery = { enabled, resumeOn: enabled ? '2026-12-11' : null }
        if (me.initialStatus !== 'completed') me.initialStatus = 'paused'
        fortune = { status: 'stopped' }
      }
      return { ...me.delivery }
    }
  }
}
