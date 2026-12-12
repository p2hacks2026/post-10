import { useLayoutEffect, useRef, useState } from 'react'
import type { Profile, ProfileInput } from '../api/types'
import dropdownIcon from '../assets/figma/dropdown-icon.svg'
import dropdownIconLight from '../assets/figma/dropdown-icon-light.svg'
import triangle from '../assets/figma/disclosure-triangle.svg'
import { summaryPrompt } from '../content/summaryPrompt'
import { useOnDark } from './theme'
import './ProfileFields.css'

const genders = ['男性', '女性', 'その他', '回答しない']

/** Today in JST (the API rejects later birth dates by the JST calendar). */
function todayJst() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

export type ProfileValues = Record<keyof Profile, string>
export type ProfileErrors = Partial<Record<keyof Profile, string>>

export function profileValues(profile: Profile): ProfileValues {
  return {
    occupation: profile.occupation ?? '',
    about: profile.about ?? '',
    gender: profile.gender ?? '',
    birthDate: profile.birthDate ?? ''
  }
}

/** All four items are required (D-13, decided 2026-12-12; Figma 33:67). The API rejects null gender/birthDate. */
export function validateProfile(values: ProfileValues): ProfileErrors {
  return {
    ...(!values.gender && { gender: '性別を選択してください' }),
    ...(!values.birthDate && { birthDate: '生年月日を入力してください' }),
    ...(!values.occupation.trim() && { occupation: '職業を入力してください' }),
    ...(!values.about.trim() && { about: 'あなたについてを入力してください' })
  }
}

/** Contract: unset fields are sent as null, never "". */
export function toProfileInput(values: ProfileValues): ProfileInput {
  return {
    occupation: values.occupation.trim(),
    about: values.about.trim(),
    gender: values.gender || null,
    birthDate: values.birthDate || null
  }
}

/** Maps API fieldErrors (422) to on-screen messages. */
export function profileErrorsFromApi(fieldErrors: Record<string, string>): ProfileErrors {
  return {
    ...(fieldErrors.occupation && { occupation: '職業を確認してください' }),
    ...(fieldErrors.about && { about: 'あなたについてを確認してください' }),
    ...(fieldErrors.gender && { gender: '性別を確認してください' }),
    ...(fieldErrors.birthDate && { birthDate: '生年月日を確認してください' })
  }
}

export function fieldErrorProps(id: string, message: string | undefined) {
  return message ? { 'aria-invalid': true, 'aria-describedby': `${id}-error` } : {}
}

export function FieldError({ id, message }: { id: string; message: string | undefined }) {
  return message ? <p id={`${id}-error`} className="setup__error">{message}</p> : null
}

/**
 * Figma: signup (33:67) / edit (33:723) profile fields, AI assist panel and "あなたについて".
 * Shared by the first-time setup (/setup) and the edit screen (/settings).
 * Controls invert the page color: light controls on the dark setup page, dark controls on the light edit page.
 * The edit frame shows no "必須" tags (showRequired=false).
 */
export function ProfileFields({ values, errors, onChange, showRequired = true }: {
  values: ProfileValues
  errors: ProfileErrors
  onChange: (field: keyof Profile, value: string) => void
  showRequired?: boolean
}) {
  const onDark = useOnDark()
  const tag = showRequired && <span className="setup__tag">必須</span>
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  const aboutRef = useRef<HTMLTextAreaElement>(null)

  // Grow the "あなたについて" field with its text (min/max height come from CSS).
  useLayoutEffect(() => {
    const textarea = aboutRef.current
    if (!textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${textarea.scrollHeight}px`
  }, [values.about])

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(summaryPrompt)
      setCopy('copied')
    } catch {
      setCopy('failed')
    }
  }

  return (
    <>
      <div className="setup__fields">
        <div className="setup__row">
          <label htmlFor="gender">性別{tag}</label>
          <div className="setup__control">
            <span className="setup__select">
              <select id="gender" required value={values.gender} onChange={event => onChange('gender', event.target.value)}
                {...fieldErrorProps('gender', errors.gender)}>
                <option value="" disabled>未選択</option>
                {genders.map(value => <option key={value} value={value}>{value}</option>)}
              </select>
              <img src={onDark ? dropdownIcon : dropdownIconLight} width={16.336} height={16} alt="" />
            </span>
            <FieldError id="gender" message={errors.gender} />
          </div>
        </div>
        <div className="setup__row">
          <label htmlFor="birthDate">生年月日{tag}</label>
          <div className="setup__control">
            <input id="birthDate" type="date" required min="1900-01-01" max={todayJst()}
              value={values.birthDate} onChange={event => onChange('birthDate', event.target.value)}
              {...fieldErrorProps('birthDate', errors.birthDate)} />
            <FieldError id="birthDate" message={errors.birthDate} />
          </div>
        </div>
        <div className="setup__row">
          <label htmlFor="occupation">職業{tag}</label>
          <div className="setup__control">
            <input id="occupation" type="text" maxLength={100} required placeholder="大学生、エンジニアなど自由に記述"
              value={values.occupation} onChange={event => onChange('occupation', event.target.value)}
              {...fieldErrorProps('occupation', errors.occupation)} />
            <FieldError id="occupation" message={errors.occupation} />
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
        <label htmlFor="about">あなたについて{tag}</label>
        <div className="setup__control">
          <textarea ref={aboutRef} id="about" maxLength={1000} required placeholder="あなたについての情報を入力してください。"
            value={values.about} onChange={event => onChange('about', event.target.value)}
            {...fieldErrorProps('about', errors.about)} />
          <FieldError id="about" message={errors.about} />
        </div>
      </div>
    </>
  )
}
