import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import { useRuntime } from '../api/runtime'
import { ApiError } from '../api/types'
import type { Me, Profile } from '../api/types'
import { ForwardButton } from '../components/ForwardAction'
import {
  ProfileFields, profileErrorsFromApi, profileValues, toProfileInput, validateProfile
} from '../components/ProfileFields'
import type { ProfileErrors } from '../components/ProfileFields'
import { SubHeader } from '../components/SubHeader'
import '../avatar/registration.css'
import './EditProfile.css'

/**
 * Figma: edit (33:723). Light page.
 * - Delivery: "配信を停止" (102:816) / "配信を再開" (102:818). Resume starts from the next day (FR-007).
 * Nothing is sent until "保存する": "←戻る" leaves the page and discards every change (delivery, profile, file).
 * - Profile: the shared ProfileFields, with the AI assist panel (not in the frame; kept for Issue #22).
 * Each API call has its own result. Only changed items are sent, so saving again after a partial failure
 * retries just the part that failed.
 * - Avatar: file picking only. PLY -> GVRM conversion and replacement are connected in T010.
 */
export function EditProfile({ me }: { me: Me }) {
  const { api } = useRuntime()
  const inputId = useId()
  // Last state known to be on the server. The form below is compared with it to find what changed.
  const [saved, setSaved] = useState(me)
  const [values, setValues] = useState(() => profileValues(me.profile))
  const [deliveryEnabled, setDeliveryEnabled] = useState(me.delivery.enabled)
  const [file, setFile] = useState<File | null>(null)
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
      setResult({ failed: false, text: '変更はありません。' })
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
            ? '保存できませんでした。入力内容を確認してください。'
            : '保存できませんでした。入力内容はそのままです。もう一度お試しください。'
          : deliveryFailed
            ? 'プロフィールは保存しました。配信設定を更新できませんでした。'
            : '配信設定は更新しました。プロフィールを保存できませんでした。'
      })
    } else {
      try {
        show(await api.getMe())
        setResult({ failed: false, text: '保存しました。' })
      } catch {
        show(current)
        setResult({ failed: false, text: '保存しました。最新情報を取得できませんでした。' })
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
              ? `「保存する」で配信を${deliveryEnabled ? '翌日から再開' : '停止'}します。`
              : delivery.enabled && delivery.resumeOn && `${delivery.resumeOn}から配信を再開します。`}
          </p>
        </section>

        <div className="edit__profile">
          <ProfileFields values={values} errors={errors} onChange={update} showRequired={false} />
        </div>

        <section className="edit__avatar" aria-labelledby="avatar-title">
          <h2 id="avatar-title">分身を登録</h2>
          <p className="avatar-setup__text">
            外部アプリの<a href="https://scaniverse.com/" target="_blank" rel="noopener noreferrer">Scaniverse</a>で撮影した自分の3DデータをPLY形式で書き出し、ここで読み込んでGVRMに変換・登録します。
          </p>
          <input id={inputId} className="avatar-setup__input" type="file" accept=".ply"
            onChange={event => setFile(event.target.files?.[0] ?? null)} />
          <label htmlFor={inputId} className="avatar-setup__pick">ファイルを選択</label>
          <div className="avatar-setup__preview" aria-label="プレビュー" role="region">
            <span className="avatar-setup__preview-label">Preview</span>
            <p className="avatar-setup__status" role="status">
              {file ? `選択中：${file.name}（変換と差し替えは準備中です）`
                : saved.avatar ? '分身は登録済みです。取り直す場合はファイルを選択してください。' : ''}
            </p>
          </div>
        </section>

        {result?.failed && <p className="setup__error" role="alert">{result.text}</p>}
        <p className="edit__note edit__note--saved" role="status">{!result?.failed && result?.text}</p>
        <ForwardButton type="submit" disabled={!api}>保存する</ForwardButton>
      </fieldset>
    </form>
  )
}
