import type { ConsentNotice, ErrorResponse, LatestFortune, Me } from './types'

export const emptyProfile = { occupation: null, about: null, gender: null, birthDate: null }
export const consentNotice: ConsentNotice = {
  version: 'fixture-v1',
  provider: '架空のLLM提供元',
  purpose: 'オツゲの本文を生成する',
  fields: ['職業', 'あなたについて'],
  accepted: false
}
export const fixtureErrors = {
  unauthenticated: { code: 'unauthenticated' },
  invalidInput: { code: 'invalid_input', fieldErrors: { occupation: 'required' } }
} satisfies Record<string, ErrorResponse>

const registered: Me = {
  profile: { ...emptyProfile, occupation: '図書館員', about: '帰り道に新しい喫茶店を探すのが好き。' },
  consent: { version: consentNotice.version, accepted: true },
  avatar: { id: 'fixture-avatar' },
  delivery: { enabled: true, resumeOn: null },
  initialStatus: 'completed'
}

const published: LatestFortune = {
  status: 'published',
  fortune: {
    id: 'fixture-1',
    publishDate: '2026-12-10',
    targetDate: '2026-12-11',
    body: '駅の階段で思わず決めた妙なポーズを見て、知らない誰かが先に笑い、いつもの通勤路が少しだけ楽しくなりそう。',
    render: {
      avatar: { bucket: 'avatars', objectKey: 'fixture/avatar.gvrm' },
      pose: { poseId: 'pose_001', assetUrl: '/examples/pose.fbx', frameSeconds: 0.35, cameraId: 'default' },
      image: null
    }
  }
}

interface Scenario {
  label: string
  path: string
  me: Me | null
  fortune: LatestFortune
}

const waiting = { status: 'waiting' } as const
const stopped = { status: 'stopped' } as const

export const scenarios = {
  guest: { label: '未ログイン', path: '/', me: null, fortune: waiting },
  setup: {
    label: '初回登録', path: '/setup', fortune: waiting,
    me: {
      ...registered, profile: emptyProfile, avatar: null, initialStatus: 'missing_requirements',
      consent: { version: consentNotice.version, accepted: false }
    }
  },
  avatar: {
    label: '分身登録', path: '/setup/avatar', fortune: waiting,
    me: { ...registered, avatar: null, initialStatus: 'missing_requirements' }
  },
  waiting: {
    label: 'オツゲ生成中', path: '/fortune', fortune: waiting,
    me: { ...registered, initialStatus: 'processing' }
  },
  published: { label: 'オツゲ表示', path: '/fortune', me: registered, fortune: published },
  stopped: {
    label: '配信停止中', path: '/fortune', fortune: stopped,
    me: { ...registered, delivery: { enabled: false, resumeOn: null }, initialStatus: 'paused' }
  },
  resuming: {
    label: '再開待ち', path: '/fortune', fortune: stopped,
    me: { ...registered, delivery: { enabled: true, resumeOn: '2026-12-11' }, initialStatus: 'paused' }
  },
  failed: {
    label: '生成エラー', path: '/fortune', fortune: waiting,
    me: { ...registered, initialStatus: 'failed' }
  },
  nextWaiting: { label: '公開待ち', path: '/fortune', me: registered, fortune: waiting },
  // 描画失敗は FortunePage が開発用モックでだけ再現する（描画処理の接続まで）
  renderFailed: { label: '描画失敗', path: '/fortune', me: registered, fortune: published },
  // 画像URLの読込失敗も FortunePage が開発用モックでだけ再現する（描画処理の接続まで）
  imageFailed: { label: '画像読込失敗', path: '/fortune', me: registered, fortune: published },
  // 保存失敗は FortunePage が開発用モックでだけ再現する（保存処理の接続まで）
  saveFailed: { label: '保存失敗', path: '/fortune', me: registered, fortune: published },
  expired: { label: '認証切れ', path: '/fortune', me: null, fortune: waiting },
  settings: { label: '登録情報編集', path: '/settings', me: registered, fortune: published }
} satisfies Record<string, Scenario>

export type ScenarioId = keyof typeof scenarios
