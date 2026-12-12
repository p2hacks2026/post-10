import { useEffect, useState } from 'react'
import { Navigate, useLocation } from 'react-router'
import { useRuntime } from '../api/runtime'
import { isStandalone } from '../standalone'
import { ApiError, isProfileComplete } from '../api/types'
import type { ConsentNotice, LatestFortune, Me, OtugeApi } from '../api/types'
import { AppLink } from '../components/AppLink'
import { AvatarRegistration } from '../avatar/registration'
import { useFortuneStill } from '../avatar/useFortuneStill'
import { EditProfile } from '../pages/EditProfile'
import { FortunePage } from '../pages/FortunePage'
import { ProfileSetup } from '../pages/ProfileSetup'

type Screen = 'callback' | 'setup' | 'avatar' | 'fortune' | 'settings'
type AccountData =
  | { state: 'loading' }
  | { state: 'error'; unauthenticated: boolean }
  | { state: 'ready'; me: Me; latest?: LatestFortune; consent?: ConsentNotice }

function nextSetup(me: Me, isMock: boolean) {
  // A user whose first fortune is out can always see it again; an outdated consent or a missing
  // profile item is asked for on the settings page instead (EditProfile).
  if (me.initialStatus === 'completed') return '/fortune'
  if (!isProfileComplete(me.profile) || !me.consent.accepted) return '/setup'
  // Only the mock allows skipping avatar registration while D-11 is undecided.
  if (!isMock && !me.avatar) return '/setup/avatar'
  return '/fortune'
}

export function AccountRoute({ screen }: { screen: Screen }) {
  const { isAuthenticated } = useRuntime()
  if (screen === 'fortune' && !isAuthenticated && isStandalone()) {
    return <Navigate to="/" replace />
  }
  // Remount on route changes so each screen starts with fresh account data.
  return <AccountScreen key={screen} screen={screen} />
}

function AccountScreen({ screen }: { screen: Screen }) {
  const { api, isMock = false } = useRuntime()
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
        const latest = screen === 'fortune' && nextSetup(me, isMock) === '/fortune'
          ? await api.getLatestFortune() : undefined
        const consent = screen === 'setup' ? await api.getConsent() : undefined
        if (active) setData({ state: 'ready', me, latest, consent })
      } catch (error) {
        if (active) setData({ state: 'error', unauthenticated: error instanceof ApiError && error.status === 401 })
      }
    }
    void load()
    return () => { active = false }
  }, [api, isMock, screen, revision])

  function reload() {
    setData({ state: 'loading' })
    setRevision(value => value + 1)
  }

  if (!api) return <p role="alert">接続設定を確認してください。</p>
  if (data.state === 'loading') return <p className="screen-status" role="status">読み込み中…</p>
  if (data.state === 'error') {
    if (data.unauthenticated && screen === 'fortune' && isStandalone()) {
      return <Navigate to="/" replace />
    }
    return data.unauthenticated
      ? <><p role="alert">ログインが必要です。</p><AppLink to="/login">ログインへ</AppLink></>
      : <><p role="alert">登録情報を読み込めませんでした。</p><button onClick={reload}>再読み込み</button></>
  }

  const { me, latest, consent } = data
  const next = nextSetup(me, isMock)
  if (screen === 'callback' || ((screen === 'fortune' || screen === 'settings') && next !== '/fortune')) {
    return <Navigate to={{ pathname: next, search }} replace />
  }

  if (screen === 'setup' && consent) return <ProfileSetup me={me} consent={consent} />
  if (screen === 'avatar') return <AvatarRegistration avatar={me.avatar} api={api} isMock={isMock} />
  if (screen === 'settings') return <EditProfile me={me} />
  if (latest) return <FortuneScreen key={latest.status === 'published' ? latest.fortune.id : latest.status}
    api={api} isMock={isMock} me={me} latest={latest} onRefresh={reload} />
  return null
}

function FortuneScreen({ api, isMock, me, latest, onRefresh }: {
  api: OtugeApi; isMock: boolean; me: Me; latest: LatestFortune; onRefresh: () => void
}) {
  const fortune = latest.status === 'published' && me.delivery.enabled && !me.delivery.resumeOn &&
    me.initialStatus !== 'paused' ? latest.fortune : null
  const still = useFortuneStill(api, fortune)
  // 既存の画面確認モックは仮画像の分岐を使う。
  const useMockPhoto = __ALLOW_MOCK__ && isMock && fortune &&
    !fortune.render.image && 'assetUrl' in fortune.render.pose
  return <FortunePage me={me} latest={latest} onRefresh={onRefresh}
    still={fortune && !useMockPhoto ? still : undefined} />
}
