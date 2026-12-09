import { useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useRuntime } from '../api/runtime'
import { ApiError } from '../api/types'
import type { ConsentNotice, Me, Profile } from '../api/types'
import dropdownIcon from '../assets/figma/dropdown-icon.svg'
import triangle from '../assets/figma/disclosure-triangle.svg'
import { AvatarCredits } from '../avatar/AvatarCredits'
import { ForwardButton } from '../components/ForwardAction'
import { SubHeader } from '../components/SubHeader'
import { summaryPrompt } from '../content/summaryPrompt'
import './ProfileSetup.css'

const genders = ['男性', '女性', 'その他', '回答しない']
type FieldErrors = Partial<Record<keyof Profile | 'consent' | 'privacy', string>>

/**
 * Figma: signup (33:67), the form part below the Google button.
 * Shown after Google sign-in, continuing the dark signup page, then leads to avatar (89:550).
 */
export function ProfileSetup({ me, consent }: { me: Me; consent: ConsentNotice }) {
  const { api } = useRuntime()
  const navigate = useNavigate()
  const { search } = useLocation()
  const [form, setForm] = useState({
    occupation: me.profile.occupation ?? '',
    about: me.profile.about ?? '',
    gender: me.profile.gender ?? '',
    birthDate: me.profile.birthDate ?? ''
  })
  const [agreed, setAgreed] = useState(consent.accepted)
  // Privacy policy agreement is checked on screen only; the API has no field for it yet (spec D-12).
  const [privacyAgreed, setPrivacyAgreed] = useState(false)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [state, setState] = useState<'idle' | 'pending' | 'error'>('idle')
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  const aboutRef = useRef<HTMLTextAreaElement>(null)

  // Grow the "あなたについて" field with its text (min/max height come from CSS).
  useLayoutEffect(() => {
    const textarea = aboutRef.current
    if (!textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${textarea.scrollHeight}px`
  }, [form.about])

  function update(field: keyof typeof form, value: string) {
    setForm(current => ({ ...current, [field]: value }))
    setErrors(({ [field]: _removed, ...rest }) => rest)
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(summaryPrompt)
      setCopy('copied')
    } catch {
      setCopy('failed')
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!api) return
    const nextErrors: FieldErrors = {
      // Gender and birth date are required on this screen (spec D-13, not yet agreed); the API still allows null.
      ...(!form.gender && { gender: '性別を選択してください' }),
      ...(!form.birthDate && { birthDate: '生年月日を入力してください' }),
      ...(!form.occupation.trim() && { occupation: '職業を入力してください' }),
      ...(!form.about.trim() && { about: 'あなたについてを入力してください' }),
      ...(!agreed && { consent: '登録には外部LLMへの情報送信への同意が必要です' }),
      ...(!privacyAgreed && { privacy: '登録にはプライバシーポリシーへの同意が必要です' })
    }
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length) return

    setState('pending')
    try {
      await api.saveProfile({
        occupation: form.occupation.trim(),
        about: form.about.trim(),
        // Contract: unset fields are null, never "" (kept for the edit screen, where they may stay optional).
        gender: form.gender || null,
        birthDate: form.birthDate || null
      })
      if (!consent.accepted) await api.acceptConsent({ version: consent.version, accepted: true })
      await navigate({ pathname: '/setup/avatar', search })
    } catch (error) {
      const fieldErrors = error instanceof ApiError ? error.payload.fieldErrors : undefined
      if (fieldErrors) {
        setErrors({
          ...(fieldErrors.occupation && { occupation: '職業を確認してください' }),
          ...(fieldErrors.about && { about: 'あなたについてを確認してください' }),
          ...(fieldErrors.gender && { gender: '性別を確認してください' }),
          ...(fieldErrors.birthDate && { birthDate: '生年月日を確認してください' })
        })
        setState('idle')
      } else {
        setState('error')
      }
    }
  }

  const errorProps = (field: keyof FieldErrors) => errors[field]
    ? { 'aria-invalid': true, 'aria-describedby': `${field}-error` } : {}
  const fieldError = (field: keyof FieldErrors) => errors[field] &&
    <p id={`${field}-error`} className="setup__error">{errors[field]}</p>

  return (
    <form className="setup" noValidate onSubmit={event => void submit(event)}>
      <SubHeader title="新規登録" backTo="/" />
      <div className="setup__body">
        <div className="setup__fields">
          <div className="setup__row">
            <label htmlFor="gender">性別<span className="setup__tag">必須</span></label>
            <div className="setup__control">
              <span className="setup__select">
                <select id="gender" required value={form.gender} onChange={event => update('gender', event.target.value)}
                  {...errorProps('gender')}>
                  <option value="" disabled>未選択</option>
                  {genders.map(value => <option key={value} value={value}>{value}</option>)}
                </select>
                <img src={dropdownIcon} width={16.336} height={16} alt="" />
              </span>
              {fieldError('gender')}
            </div>
          </div>
          <div className="setup__row">
            <label htmlFor="birthDate">生年月日<span className="setup__tag">必須</span></label>
            <div className="setup__control">
              <input id="birthDate" type="date" required min="1900-01-01" max={new Date().toISOString().slice(0, 10)}
                value={form.birthDate} onChange={event => update('birthDate', event.target.value)}
                {...errorProps('birthDate')} />
              {fieldError('birthDate')}
            </div>
          </div>
          <div className="setup__row">
            <label htmlFor="occupation">職業<span className="setup__tag">必須</span></label>
            <div className="setup__control">
              <input id="occupation" type="text" maxLength={100} required placeholder="大学生、エンジニアなど自由に記述"
                value={form.occupation} onChange={event => update('occupation', event.target.value)}
                {...errorProps('occupation')} />
              {fieldError('occupation')}
            </div>
          </div>
        </div>

        <section className="setup__panel" aria-labelledby="assist-title">
          <h2 id="assist-title">AIによるプロフィール入力支援（任意）</h2>
          <p className="setup__note">
            要約用プロンプトをコピーし、普段使うChatGPTやClaude等に貼り付けて自己紹介文を下書きできます。生成文を確認・編集して「あなたについて」に貼り付けてください。手動入力のみでも登録できます。
          </p>
          <button type="button" className="setup__copy" onClick={() => void copyPrompt()}>プロンプトをコピー</button>
          <p className="setup__note" role="status">
            {copy === 'copied' && 'コピーしました。'}
            {copy === 'failed' && 'コピーできませんでした。下のプロンプト文を選択してコピーしてください。'}
          </p>
          <details className="setup__disclosure">
            <summary><img src={triangle} width={5.196} height={4.5} alt="" />コピーされるプロンプト文を確認</summary>
            <p className="setup__note setup__prompt">{summaryPrompt}</p>
          </details>
        </section>

        <div className="setup__row setup__row--about">
          <label htmlFor="about">あなたについて<span className="setup__tag">必須</span></label>
          <div className="setup__control">
            <textarea ref={aboutRef} id="about" maxLength={1000} required placeholder="あなたについての情報を入力してください。"
              value={form.about} onChange={event => update('about', event.target.value)} {...errorProps('about')} />
            {fieldError('about')}
          </div>
        </div>

        <section className="setup__panel setup__panel--consent" aria-labelledby="consent-title">
          <h2 id="consent-title">外部LLMへの情報送信について</h2>
          <ul className="setup__note">
            <li>送信する項目：{consent.fields.join('、')}（必要最小限の形式で送信）</li>
            <li>送信先：{consent.provider}</li>
            <li>送信しない項目：分身3Dモデル（GVRM）、メールアドレス、認証情報</li>
            <li>利用目的：{consent.purpose}（自動生成を含む）</li>
          </ul>
        </section>

        <div className="setup__consent">
          <input id="consent" type="checkbox" checked={agreed}
            onChange={event => { setAgreed(event.target.checked); setErrors(({ consent: _c, ...rest }) => rest) }}
            {...errorProps('consent')} />
          <label htmlFor="consent">上記の送信項目と利用目的を確認し、外部LLMへの情報送信に同意する</label>
        </div>
        {fieldError('consent')}

        <div className="setup__consent setup__consent--privacy">
          <input id="privacy" type="checkbox" checked={privacyAgreed}
            onChange={event => { setPrivacyAgreed(event.target.checked); setErrors(({ privacy: _p, ...rest }) => rest) }}
            {...errorProps('privacy')} />
          <label htmlFor="privacy">プライバシーポリシーに同意する</label>
        </div>
        {fieldError('privacy')}
        {state === 'error' && <p className="setup__error" role="alert">登録できませんでした。入力内容はそのままです。もう一度お試しください。</p>}

        <AvatarCredits />
        <ForwardButton type="submit" disabled={state === 'pending'}>サインアップ</ForwardButton>
      </div>
    </form>
  )
}
