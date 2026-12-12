import type { ConsentNotice, ErrorResponse, Fortune, LatestFortune, Me } from './types'

export const emptyProfile = { occupation: null, about: null, gender: null, birthDate: null }
export const consentNotice: ConsentNotice = {
  version: 'fixture-v2',
  provider: '架空のLLM提供元',
  purpose: 'あなた向けのオツゲ本文を生成するため',
  fields: ['occupation', 'about', 'gender', 'age'],
  contextFields: ['poseDescription', 'draftBody', 'targetDateTime'],
  accepted: false
}
export const fixtureErrors = {
  unauthenticated: { code: 'unauthenticated' },
  invalidInput: { code: 'invalid_input', fieldErrors: { occupation: 'required' } }
} satisfies Record<string, ErrorResponse>

const registered: Me = {
  profile: {
    occupation: '図書館員', about: '帰り道に新しい喫茶店を探すのが好き。', gender: '回答しない', birthDate: '1995-04-01'
  },
  consent: { version: consentNotice.version, accepted: true },
  avatar: { id: 'fixture-avatar' },
  delivery: { enabled: true, resumeOn: null },
  initialStatus: 'completed'
}

const published = {
  status: 'published',
  fortune: {
    id: 'fixture-1',
    publishDate: '2026-12-10',
    targetDate: '2026-12-11',
    body: '12月11日 21:35、OTUGEを開発中。',
    render: {
      avatar: { bucket: 'avatars', objectKey: 'fixture/avatar.gvrm' },
      pose: { poseId: 'pose_001', assetUrl: '/examples/pose.fbx', frameSeconds: 0.35, cameraId: 'default' },
      image: null
    }
  }
} satisfies LatestFortune

// contracts/fixtures/fortune-latest-static-pose.json の開発用 A ポーズ。
const staticPoseFortune: Fortune = {
  ...published.fortune,
  id: 'fixture-static-pose',
  render: {
    ...published.fortune.render,
    pose: {
      scenarioId: 'scn_dev_apose_station', poseId: 'pose_dev_apose', cameraId: 'cheki_fullbody_angle',
      backgroundId: 'bg_dev_gradient',
      camera: {
        width: 672, height: 928, fov: 34, near: 0.01, far: 100,
        position: [1.38, 0.88, 3.45], lookAt: [0, 0.8, 0], scaleWithAvatar: true, referenceModelScale: 0.894
      },
      staticPose: {
        format: 'otuge-static-pose-v1', coordinateSystem: 'vrm1-normalized-humanoid',
        hipsPosition: { yRatio: 1, inPlace: true },
        bones: {
          hips: [0, 0, 0, 1],
          spine: [0.043619, 0, 0, 0.999048],
          neck: [-0.087156, 0, 0, 0.996195],
          leftUpperArm: [0, 0, -0.5, 0.866025],
          rightUpperArm: [0, 0, 0.5, 0.866025],
          leftLowerArm: [0, 0, -0.087156, 0.996195],
          rightLowerArm: [0, 0, 0.087156, 0.996195]
        }
      }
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
  staticPose: {
    label: '静止ポーズの描画', path: '/fortune', me: registered,
    fortune: { status: 'published', fortune: staticPoseFortune }
  },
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
  settings: { label: '登録情報編集', path: '/settings', me: registered, fortune: published },
  // 同意文の版更新前に登録し、性別・生年月日が未入力の既存利用者。公開済みのオツゲは見られる
  reconsent: {
    label: '再同意が必要', path: '/settings', fortune: published,
    me: {
      ...registered, profile: { ...registered.profile, gender: null, birthDate: null },
      consent: { version: 'fixture-v1', accepted: false }
    }
  }
} satisfies Record<string, Scenario>

export type ScenarioId = keyof typeof scenarios
