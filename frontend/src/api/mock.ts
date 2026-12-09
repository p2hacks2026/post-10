import { consentNotice, fixtureErrors, scenarios } from './fixtures'
import type { ScenarioId } from './fixtures'
import { ApiError } from './types'
import type { Me, OtugeApi } from './types'

export function createMockApi(scenario: ScenarioId): OtugeApi {
  const fixture = structuredClone(scenarios[scenario])
  let { fortune } = fixture
  const reserved = new Set<string>()
  const uploads = new Map<string, Blob>()
  const finished = new Set<string>()

  function getMe(): Me {
    if (!fixture.me) throw new ApiError(401, fixtureErrors.unauthenticated)
    return fixture.me
  }

  function checkInitial(me: Me) {
    if (me.initialStatus === 'missing_requirements' && me.profile.occupation && me.profile.about &&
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
        ...(!profile.about.trim() && { about: 'required' })
      }
      if (Object.keys(fieldErrors).length) {
        throw new ApiError(422, { ...fixtureErrors.invalidInput, fieldErrors })
      }
      me.profile = { ...profile, gender: profile.gender || null, birthDate: profile.birthDate || null }
      checkInitial(me)
      return { ...me.profile }
    },
    async getConsent() { return { ...structuredClone(consentNotice), ...getMe().consent } },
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
    async download(ref) {
      getMe()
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
