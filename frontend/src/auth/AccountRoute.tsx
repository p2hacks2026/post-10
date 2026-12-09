import { useEffect, useState } from 'react'
import { Navigate, useLocation } from 'react-router'
import { useRuntime } from '../api/runtime'
import { ApiError } from '../api/types'
import type { ConsentNotice, LatestFortune, Me } from '../api/types'
import { AppLink } from '../components/AppLink'
import { AvatarRegistration } from '../avatar/registration'
import { EditProfile } from '../pages/EditProfile'
import { FortunePage } from '../pages/FortunePage'
import { ProfileSetup } from '../pages/ProfileSetup'

type Screen = 'callback' | 'setup' | 'avatar' | 'fortune' | 'settings'
type AccountData =
  | { state: 'loading' }
  | { state: 'error'; unauthenticated: boolean }
  | { state: 'ready'; me: Me; latest?: LatestFortune; consent?: ConsentNotice }

// The avatar is optional for now: a default GVRM avatar is planned so users can skip
// PLY upload/conversion (spec D-11, not yet agreed). The avatar screen is reached from
// the profile setup flow, but a missing avatar no longer blocks the fortune page.
function nextSetup(me: Me) {
  if (!me.profile.occupation || !me.profile.about || !me.consent.accepted) return '/setup'
  return '/fortune'
}

export function AccountRoute({ screen }: { screen: Screen }) {
  // Remount on route changes so each screen starts with fresh account data.
  return <AccountScreen key={screen} screen={screen} />
}

function AccountScreen({ screen }: { screen: Screen }) {
  const { api } = useRuntime()
  const { search } = useLocation()
  const [data, setData] = useState<AccountData>({ state: 'loading' })
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!api) return
    let active = true
    async function load() {
      if (!api) return
      try {
        const me = await api.getMe()
        const latest = screen === 'fortune' && nextSetup(me) === '/fortune'
          ? await api.getLatestFortune() : undefined
        const consent = screen === 'setup' ? await api.getConsent() : undefined
        if (active) setData({ state: 'ready', me, latest, consent })
      } catch (error) {
        if (active) setData({ state: 'error', unauthenticated: error instanceof ApiError && error.status === 401 })
      }
    }
    void load()
    return () => { active = false }
  }, [api, screen, revision])

  function reload() {
    setData({ state: 'loading' })
    setRevision(value => value + 1)
  }

  if (!api) return <p role="alert">接続設定を確認してください。</p>
  if (data.state === 'loading') return <p role="status">読み込み中…</p>
  if (data.state === 'error') {
    return data.unauthenticated
      ? <><p role="alert">ログインが必要です。</p><AppLink to="/login">ログインへ</AppLink></>
      : <><p role="alert">登録情報を読み込めませんでした。</p><button onClick={reload}>再読み込み</button></>
  }

  const { me, latest, consent } = data
  const next = nextSetup(me)
  if (screen === 'callback' || ((screen === 'fortune' || screen === 'settings') && next !== '/fortune')) {
    return <Navigate to={{ pathname: next, search }} replace />
  }

  if (screen === 'setup' && consent) return <ProfileSetup me={me} consent={consent} />
  if (screen === 'avatar') return <AvatarRegistration avatar={me.avatar} />
  if (screen === 'settings') return <EditProfile me={me} />
  if (latest) return <FortunePage me={me} latest={latest} onRefresh={reload} />
  return null
}
