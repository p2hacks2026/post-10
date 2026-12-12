import { createClient } from '@supabase/supabase-js'
import { avatarMediaType } from '../avatar/convertPly'
import type { Runtime } from './runtime'
import { ApiError } from './types'
import { disconnectBeforeLogout } from '../push/subscriptions'
import type { ErrorResponse, OtugeApi } from './types'

export function createLiveClient(url: string, anonKey: string, configuredBase?: string) {
  const supabase = createClient(url, anonKey, { auth: { flowType: 'pkce' } })
  const base = (configuredBase || url.replace(/\/+$/, '') + '/functions/v1/otuge-api').replace(/\/+$/, '')

  function createApi(getAuthorization: () => Promise<string>): OtugeApi {
    async function request<T>(path: string, method = 'GET', body?: object, signal?: AbortSignal): Promise<T> {
      const headers = new Headers({ Authorization: await getAuthorization(), apikey: anonKey })
      if (body) headers.set('Content-Type', 'application/json')

      const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body), signal })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const errorResponse = payload as Partial<ErrorResponse> | null
        throw new ApiError(response.status, {
          code: errorResponse?.code || (response.status === 401 ? 'unauthenticated' : 'request_failed'),
          fieldErrors: errorResponse?.fieldErrors
        }, response.status === 429 ? response.headers.get('Retry-After') : undefined)
      }
      if (payload === null) throw new ApiError(response.status, { code: 'invalid_response' })
      return payload as T
    }

    return {
      push: {
        config: () => request('/push/config', 'GET', undefined, AbortSignal.timeout(10000)),
        status: endpoint => request('/push/subscriptions/status', 'POST', { endpoint }, AbortSignal.timeout(5000)),
        register: subscription => request('/push/subscriptions', 'POST', subscription, AbortSignal.timeout(10000)),
        remove: id => request('/push/subscriptions/' + encodeURIComponent(id), 'DELETE', undefined, AbortSignal.timeout(5000))
      },
      getMe: () => request('/me'),
      saveProfile: profile => request('/profile', 'PUT', profile),
      getConsent: () => request('/llm-consent'),
      acceptConsent: input => request('/llm-consent', 'PUT', input),
      startAvatarUpload: input => request('/avatars/uploads', 'POST', input),
      finishAvatarUpload: (id, signal) =>
        request(`/avatars/uploads/${encodeURIComponent(id)}/finish`, 'POST', undefined, signal),
      async uploadAvatar(ref, gvrm) {
        const authorization = await getAuthorization()
        const body = gvrm.slice(0, gvrm.size, avatarMediaType)
        const { error } = await supabase.storage.from(ref.bucket).upload(ref.objectKey, body, {
          contentType: avatarMediaType,
          upsert: false,
          // Pin the verified account even if the Storage client reads a newer session.
          headers: { Authorization: authorization }
        })
        if (!error) return
        // A retry after a lost response can find the same reserved object already stored.
        if ('code' in error && ['KeyAlreadyExists', 'ResourceAlreadyExists'].includes(String(error.code))) return
        if (/^(the resource|asset) already exists\.?$/i.test(error.message)) return
        // Storage may report the service status in statusCode alongside HTTP 400.
        const serviceStatus = Number(error.statusCode)
        const code = 'code' in error ? error.code : error.statusCode
        if (error.status === 401 || serviceStatus === 401 ||
          code === 'InvalidJWT' || code === 'ExpiredToken') {
          throw new ApiError(401, { code: 'unauthenticated' })
        }
        if (error.status === 403 || serviceStatus === 403) {
          throw new ApiError(403, { code: 'storage_forbidden' })
        }
        throw error
      },
      async download(ref, signal) {
        const authorization = await getAuthorization()
        signal?.throwIfAborted()
        const { data, error } = await supabase.storage.from(ref.bucket)
          .setHeader('Authorization', authorization)
          .download(ref.objectKey, {}, { signal })
        if (error) throw error
        return data
      },
      getLatestFortune: () => request('/fortunes/latest'),
      retryInitial: () => request('/initial/retry', 'POST'),
      setDelivery: input => request('/delivery', 'PUT', input)
    }
  }

  async function signIn() {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: new URL('/auth/callback', window.location.origin).href }
    })
    if (error) throw error
  }

  // Ends the Supabase session and starts again from the top page (Issue #62).
  async function signOut(api: OtugeApi) {
    if (api.push) await disconnectBeforeLogout(api.push)
    const { error } = await supabase.auth.signOut({ scope: 'local' })
    if (error) {
      // The SDK can clear this device's session before the revocation request fails.
      const { data, error: sessionError } = await supabase.auth.getSession()
      if (sessionError || data.session) throw error
    }
    window.location.replace('/')
  }

  return {
    observeRuntime(onChange: (runtime: Runtime) => void) {
      let activeAccount: { userId: string | null } | undefined
      supabase.auth.onAuthStateChange((_event, session) => {
        const userId = session?.user.id ?? null
        if (activeAccount?.userId === userId) return
        const account = { userId }
        activeAccount = account
        const api = createApi(async () => {
          const { data, error } = await supabase.auth.getSession()
          if (activeAccount !== account) throw new ApiError(401, { code: 'account_changed' })
          if (error || !data.session) throw new ApiError(401, { code: 'unauthenticated' })
          if (data.session.user.id !== account.userId) {
            throw new ApiError(401, { code: 'account_changed' })
          }
          return `Bearer ${data.session.access_token}`
        })
        onChange({ api, signIn, signOut: () => signOut(api), isAuthenticated: userId !== null })
      })
    }
  }
}
