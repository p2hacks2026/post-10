import { useState } from 'react'
import type { FormEvent } from 'react'
import { useRuntime } from '../api/runtime'
import { ApiError, isProfileComplete } from '../api/types'
import { AppLink } from '../components/AppLink'
import type { Me, Profile } from '../api/types'
import { AvatarRegistration } from '../avatar/registration'
import { ForwardButton } from '../components/ForwardAction'
import {
  ProfileFields, profileErrorsFromApi, profileValues, toProfileInput, validateProfile
} from '../components/ProfileFields'
import type { ProfileErrors } from '../components/ProfileFields'
import { SubHeader } from '../components/SubHeader'
import './EditProfile.css'

const saveLabel = 'プロフィール・配信設定を保存'
const saveSuccess = 'プロフィール・配信設定の変更を保存しました。'

/**
 * Figma: edit (33:723). Light page.
 * - Delivery: "配信を停止" (102:816) / "配信を再開" (102:818). Resume starts from the next day (FR-007).
 * Profile and delivery share a save action.
 * - Profile: the shared ProfileFields, with the AI assist panel (not in the frame; kept for Issue #22).
 * Each API call has its own result. Only changed items are sent, so saving again after a partial failure
 * retries just the part that failed.
 * - Avatar replacement has its own confirmation and result.
 */
export function EditProfile({ me }: { me: Me }) {
  const { api, isMock = false } = useRuntime()
  // Last state known to be on the server. The form below is compared with it to find what changed.
  const [saved, setSaved] = useState(me)
  const [values, setValues] = useState(() => profileValues(me.profile))
  const [deliveryEnabled, setDeliveryEnabled] = useState(me.delivery.enabled)
  const [errors, setErrors] = useState<ProfileErrors>({})
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<{ failed: boolean; text: string } | null>(null)

  const { delivery } = saved
  const deliveryChanged = deliveryEnabled !== delivery.enabled
  const savedValues = profileValues(saved.profile)
  const profileChanged = (Object.keys(values) as (keyof Profile)[])
    .some(field => values[field].trim() !== savedValues[field])

  function clearSuccess() {
    setResult(current => current?.failed ? current : null)
  }

  function update(field: keyof Profile, value: string) {
    setValues(current => ({ ...current, [field]: value }))
    setErrors(({ [field]: _removed, ...rest }) => rest)
    clearSuccess()
  }

  function toggleDelivery() {
    setDeliveryEnabled(value => !value)
    clearSuccess()
  }

  function show(latest: Me) {
    setSaved(latest)
    setValues(profileValues(latest.profile))
    setDeliveryEnabled(latest.delivery.enabled)
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!api || pending) return
    const nextErrors = profileChanged ? validateProfile(values) : {}
    setErrors(nextErrors)
    setResult(null)
    if (Object.keys(nextErrors).length) return
    if (!profileChanged && !deliveryChanged) {
      setResult({ failed: false, text: 'プロフィール・配信設定に変更はありません。' })
      return
    }

    setPending(true)
    let current = saved
    let profileFailed = false
    let deliveryFailed = false
    let apiErrors: ProfileErrors = {}
    if (profileChanged) {
      try {
        current = { ...current, profile: await api.saveProfile(toProfileInput(values)) }
      } catch (error) {
        profileFailed = true
        apiErrors = profileErrorsFromApi(error instanceof ApiError ? error.payload.fieldErrors ?? {} : {})
      }
    }
    if (deliveryChanged) {
      try {
        current = { ...current, delivery: await api.setDelivery({ enabled: deliveryEnabled }) }
      } catch {
        deliveryFailed = true
      }
    }

    if (profileFailed || deliveryFailed) {
      // Keep the inputs; only what was saved moves into `saved`.
      setSaved(current)
      setErrors(apiErrors)
      const partly = profileChanged && deliveryChanged && profileFailed !== deliveryFailed
      setResult({
        failed: true,
        text: !partly
          ? Object.keys(apiErrors).length
            ? 'プロフィール・配信設定を保存できませんでした。入力内容を確認してください。'
            : 'プロフィール・配信設定を保存できませんでした。入力内容はそのままです。もう一度お試しください。'
          : deliveryFailed
            ? 'プロフィールは保存しました。配信設定を更新できませんでした。'
            : '配信設定は更新しました。プロフィールを保存できませんでした。'
      })
    } else {
      try {
        show(await api.getMe())
        setResult({ failed: false, text: saveSuccess })
      } catch {
        show(current)
        setResult({ failed: false, text: `${saveSuccess}最新情報を取得できませんでした。` })
      }
    }
    setPending(false)
  }

  return (
    <form className="edit" noValidate onSubmit={event => void submit(event)}>
      <SubHeader title="登録情報変更" backTo="/fortune" />
      {/* Locked while saving, so nothing typed after sending can look saved. */}
      <fieldset className="edit__body" disabled={pending}>
        <section className="edit__delivery" aria-labelledby="delivery-title">
          <h2 id="delivery-title">お告げの配信</h2>
          <button type="button" className={deliveryEnabled ? 'edit__delivery-button' : 'edit__delivery-button is-stopped'}
            aria-pressed={!deliveryEnabled} disabled={!api} onClick={toggleDelivery}>
            {deliveryEnabled ? '配信を停止' : '配信を再開'}
          </button>
          <p className="edit__note" role="status">
            {deliveryChanged
              ? `「${saveLabel}」で配信を${deliveryEnabled ? '翌日から再開' : '停止'}します。`
              : delivery.enabled && delivery.resumeOn && `${delivery.resumeOn}から配信を再開します。`}
          </p>
        </section>

        {(!saved.consent.accepted || !isProfileComplete(saved.profile)) && (
          <section className="edit__notice" aria-labelledby="reconsent-title">
            <h2 id="reconsent-title">登録内容の確認が必要です</h2>
            <p className="edit__note">
              性別・生年月日が必須になり、外部LLMへ送信する項目が変わりました。確認と同意が済むまで、新しいオツゲの生成と外部LLMへの送信は行いません。公開済みのオツゲはそのまま見られます。
            </p>
            <AppLink to="/setup">登録内容を確認する</AppLink>
          </section>
        )}

        <div className="edit__profile">
          <ProfileFields values={values} errors={errors} onChange={update} showRequired={false} />
        </div>

        {result?.failed && <p className="setup__error" role="alert">{result.text}</p>}
        <p className="edit__note edit__note--saved" role="status">{!result?.failed && result?.text}</p>
        <ForwardButton type="submit" disabled={!api}>{saveLabel}</ForwardButton>

        <section className="edit__avatar" aria-labelledby="avatar-title">
          <h2 id="avatar-title">分身を登録</h2>
          {api && <AvatarRegistration avatar={saved.avatar} api={api} isMock={isMock} embedded />}
        </section>
      </fieldset>
    </form>
  )
}
