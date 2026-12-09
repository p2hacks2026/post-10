import { createClient } from '@supabase/supabase-js'
import { ApiError } from './types'
import type { ErrorResponse, OtugeApi } from './types'

export function createLiveClient(url: string, anonKey: string, configuredBase?: string) {
  const supabase = createClient(url, anonKey, { auth: { flowType: 'pkce' } })
  const base = (configuredBase || url.replace(/\/+$/, '') + '/functions/v1/otuge-api').replace(/\/+$/, '')

  async function request<T>(path: string, method = 'GET', body?: object): Promise<T> {
    const { data: { session }, error } = await supabase.auth.getSession()
    if (error || !session) throw new ApiError(401, { code: 'unauthenticated' })

    const headers = new Headers({
      Authorization: `Bearer ${session.access_token}`,
      apikey: anonKey
    })
    if (body) headers.set('Content-Type', 'application/json')

    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) })
    const payload: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const errorResponse = payload as Partial<ErrorResponse> | null
      throw new ApiError(response.status, {
        code: errorResponse?.code || (response.status === 401 ? 'unauthenticated' : 'request_failed'),
        fieldErrors: errorResponse?.fieldErrors
      })
    }
    if (payload === null) throw new ApiError(response.status, { code: 'invalid_response' })
    return payload as T
  }

  const api: OtugeApi = {
    getMe: () => request('/me'),
    saveProfile: profile => request('/profile', 'PUT', profile),
    getConsent: () => request('/llm-consent'),
    acceptConsent: input => request('/llm-consent', 'PUT', input),
    startAvatarUpload: input => request('/avatars/uploads', 'POST', input),
    finishAvatarUpload: id => request(`/avatars/uploads/${encodeURIComponent(id)}/finish`, 'POST'),
    async uploadAvatar(ref, gvrm) {
      const { error } = await supabase.storage.from(ref.bucket).upload(ref.objectKey, gvrm, {
        contentType: 'application/octet-stream'
      })
      if (error) throw error
    },
    async download(ref) {
      const { data, error } = await supabase.storage.from(ref.bucket).download(ref.objectKey)
      if (error) throw error
      return data
    },
    getLatestFortune: () => request('/fortunes/latest'),
    retryInitial: () => request('/initial/retry', 'POST'),
    setDelivery: input => request('/delivery', 'PUT', input)
  }
  return {
    api,
    async signIn() {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: new URL('/auth/callback', window.location.origin).href }
      })
      if (error) throw error
    }
  }
}
