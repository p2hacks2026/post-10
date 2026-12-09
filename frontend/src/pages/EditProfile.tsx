import type { Me } from '../api/types'
import { AppLink } from '../components/AppLink'

export function EditProfile({ me }: { me: Me }) {
  return (
    <>
      <h1>登録情報編集</h1>
      <dl>
        <dt>職業</dt><dd>{me.profile.occupation}</dd>
        <dt>あなたについて</dt><dd>{me.profile.about}</dd>
        <dt>性別</dt><dd>{me.profile.gender ?? '未入力'}</dd>
        <dt>生年月日</dt><dd>{me.profile.birthDate ?? '未入力'}</dd>
      </dl>
      <AppLink to="/setup/avatar" state={{ fromSettings: true }}>分身の登録情報へ</AppLink>
    </>
  )
}
