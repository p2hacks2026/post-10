import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import { useRuntime } from '../api/runtime'
import { ApiError } from '../api/types'
import type { Delivery, Me, Profile } from '../api/types'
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
 * - Avatar: file picking only. PLY -> GVRM conversion and replacement are connected in T010.
 */
export function EditProfile({ me }: { me: Me }) {
  const { api } = useRuntime()
  const inputId = useId()
  const [values, setValues] = useState(() => profileValues(me.profile))
  const [errors, setErrors] = useState<ProfileErrors>({})
  const [save, setSave] = useState<'idle' | 'pending' | 'saved' | 'error'>('idle')
  // Saved delivery setting, and the on/off choice on screen that is applied on save.
  const [delivery, setDelivery] = useState<Delivery>(me.delivery)
  const [deliveryEnabled, setDeliveryEnabled] = useState(me.delivery.enabled)
  const deliveryChanged = deliveryEnabled !== delivery.enabled
  const [file, setFile] = useState<File | null>(null)

  function update(field: keyof Profile, value: string) {
    setValues(current => ({ ...current, [field]: value }))
    setErrors(({ [field]: _removed, ...rest }) => rest)
    setSave(current => current === 'saved' ? 'idle' : current)
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!api) return
    const nextErrors = validateProfile(values)
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length) return

    setSave('pending')
    try {
      await api.saveProfile(toProfileInput(values))
      if (deliveryChanged) setDelivery(await api.setDelivery({ enabled: deliveryEnabled }))
      setSave('saved')
    } catch (error) {
      // Inputs stay as they are so the user can send again.
      const fieldErrors = error instanceof ApiError ? error.payload.fieldErrors : undefined
      if (fieldErrors) setErrors(profileErrorsFromApi(fieldErrors))
      setSave(fieldErrors ? 'idle' : 'error')
    }
  }

  function toggleDelivery() {
    setDeliveryEnabled(value => !value)
    setSave(current => current === 'saved' ? 'idle' : current)
  }

  return (
    <form className="edit" noValidate onSubmit={event => void submit(event)}>
      <SubHeader title="登録情報変更" backTo="/fortune" />
      <div className="edit__body">
        <section className="edit__delivery" aria-labelledby="delivery-title">
          <h2 id="delivery-title">お告げの配信</h2>
          <button type="button" className={deliveryEnabled ? 'edit__delivery-button' : 'edit__delivery-button is-stopped'}
            aria-pressed={!deliveryEnabled} disabled={!api || save === 'pending'} onClick={toggleDelivery}>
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
                : me.avatar ? '分身は登録済みです。取り直す場合はファイルを選択してください。' : ''}
            </p>
          </div>
        </section>

        {save === 'error' && <p className="setup__error" role="alert">保存できませんでした。入力内容はそのままです。もう一度お試しください。</p>}
        <p className="edit__note edit__note--saved" role="status">{save === 'saved' && '保存しました。'}</p>
        <ForwardButton type="submit" disabled={!api || save === 'pending'}>保存する</ForwardButton>
      </div>
    </form>
  )
}
