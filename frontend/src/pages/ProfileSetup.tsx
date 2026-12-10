import { useState } from 'react'
import type { FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useRuntime } from '../api/runtime'
import { ApiError } from '../api/types'
import type { ConsentNotice, Me, Profile } from '../api/types'
import { AvatarCredits } from '../avatar/AvatarCredits'
import { ForwardButton } from '../components/ForwardAction'
import {
  FieldError, ProfileFields, fieldErrorProps, profileErrorsFromApi, profileValues, toProfileInput, validateProfile
} from '../components/ProfileFields'
import type { ProfileErrors } from '../components/ProfileFields'
import { SubHeader } from '../components/SubHeader'
import './ProfileSetup.css'

type SetupErrors = ProfileErrors & { consent?: string; privacy?: string }

/**
 * Figma: signup (33:67), the form part below the Google button.
 * Shown after Google sign-in, continuing the dark signup page, then leads to avatar (89:550).
 */
export function ProfileSetup({ me, consent }: { me: Me; consent: ConsentNotice }) {
  const { api } = useRuntime()
  const navigate = useNavigate()
  const { search } = useLocation()
  const [values, setValues] = useState(() => profileValues(me.profile))
  // The notice shown on screen; replaced by the latest one if the server reports a newer version.
  const [notice, setNotice] = useState(consent)
  const [agreed, setAgreed] = useState(consent.accepted)
  // Privacy policy agreement is checked on screen only; the API has no field for it yet (spec D-12).
  const [privacyAgreed, setPrivacyAgreed] = useState(false)
  const [errors, setErrors] = useState<SetupErrors>({})
  const [state, setState] = useState<'idle' | 'pending' | 'error'>('idle')

  function update(field: keyof Profile, value: string) {
    setValues(current => ({ ...current, [field]: value }))
    setErrors(({ [field]: _removed, ...rest }) => rest)
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!api) return
    const nextErrors: SetupErrors = {
      ...validateProfile(values),
      ...(!agreed && { consent: '登録には外部LLMへの情報送信への同意が必要です' }),
      ...(!privacyAgreed && { privacy: '登録にはプライバシーポリシーへの同意が必要です' })
    }
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length) return

    setState('pending')
    try {
      await api.saveProfile(toProfileInput(values))
      // Agree only to the version shown on screen; an older version is rejected with 409.
      if (!notice.accepted) await api.acceptConsent({ version: notice.version, accepted: true })
      await navigate({ pathname: '/setup/avatar', search })
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        // The consent text was updated: show the latest version and ask again. Inputs stay as they are.
        try {
          const latest = await api.getConsent()
          setNotice(latest)
          setAgreed(latest.accepted)
          setErrors({ consent: '同意文が更新されました。新しい内容を確認して、もう一度同意してください。' })
          setState('idle')
        } catch {
          setState('error')
        }
        return
      }
      const fieldErrors = error instanceof ApiError ? error.payload.fieldErrors : undefined
      if (fieldErrors) {
        setErrors(profileErrorsFromApi(fieldErrors))
        setState('idle')
      } else {
        setState('error')
      }
    }
  }

  return (
    <form className="setup" noValidate onSubmit={event => void submit(event)}>
      <SubHeader title="新規登録" backTo="/" />
      <div className="setup__body">
        <ProfileFields values={values} errors={errors} onChange={update} />

        <section className="setup__panel setup__panel--consent" aria-labelledby="consent-title">
          <h2 id="consent-title">外部LLMへの情報送信について</h2>
          <ul className="setup__note">
            <li>送信する項目：{notice.fields.join('、')}（必要最小限の形式で送信）</li>
            <li>送信先：{notice.provider}</li>
            <li>送信しない項目：分身3Dモデル（GVRM）、メールアドレス、認証情報</li>
            <li>利用目的：{notice.purpose}（自動生成を含む）</li>
          </ul>
        </section>

        <div className="setup__consent">
          <input id="consent" type="checkbox" checked={agreed}
            onChange={event => { setAgreed(event.target.checked); setErrors(({ consent: _c, ...rest }) => rest) }}
            {...fieldErrorProps('consent', errors.consent)} />
          <label htmlFor="consent">上記の送信項目と利用目的を確認し、外部LLMへの情報送信に同意する</label>
        </div>
        <FieldError id="consent" message={errors.consent} />

        <div className="setup__consent setup__consent--privacy">
          <input id="privacy" type="checkbox" checked={privacyAgreed}
            onChange={event => { setPrivacyAgreed(event.target.checked); setErrors(({ privacy: _p, ...rest }) => rest) }}
            {...fieldErrorProps('privacy', errors.privacy)} />
          <label htmlFor="privacy">プライバシーポリシーに同意する</label>
        </div>
        <FieldError id="privacy" message={errors.privacy} />
        {state === 'error' && <p className="setup__error" role="alert">登録できませんでした。入力内容はそのままです。もう一度お試しください。</p>}

        <AvatarCredits />
        <ForwardButton type="submit" disabled={state === 'pending'}>サインアップ</ForwardButton>
      </div>
    </form>
  )
}
