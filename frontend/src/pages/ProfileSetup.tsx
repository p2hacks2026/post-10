import type { ConsentNotice, Me } from '../api/types'
import { AvatarCredits } from '../avatar/AvatarCredits'

export function ProfileSetup({ me, consent }: { me: Me; consent: ConsentNotice }) {
  return (
    <>
      <h1>初回登録</h1>
      <dl>
        <dt>職業（必須）</dt><dd>{me.profile.occupation ?? '未入力'}</dd>
        <dt>あなたについて（必須）</dt><dd>{me.profile.about ?? '未入力'}</dd>
        <dt>性別（任意）</dt><dd>{me.profile.gender ?? '未入力'}</dd>
        <dt>生年月日（任意）</dt><dd>{me.profile.birthDate ?? '未入力'}</dd>
      </dl>
      <h2>外部LLMへの情報送信</h2>
      <p>{consent.provider} · {consent.purpose}</p>
      <p>{consent.fields.join('、')}（{consent.accepted ? '同意済み' : '未同意'}）</p>
      <AvatarCredits />
    </>
  )
}
