import { useId, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import type { Me } from '../api/types'
import decorativeMark from '../assets/figma/avatar-decorative-mark.svg'
import { ForwardButton } from '../components/ForwardAction'
import { SubHeader } from '../components/SubHeader'
import './registration.css'

/**
 * Figma: avator (89:550), continuing the signup page.
 * PLY -> GVRM conversion, preview and upload will be connected in T010.
 */
export function AvatarRegistration({ avatar, isMock }: { avatar: Me['avatar']; isMock: boolean }) {
  const inputId = useId()
  const [file, setFile] = useState<File | null>(null)
  const navigate = useNavigate()
  const { search, state } = useLocation()
  const fromSettings = state?.fromSettings === true
  // After signup the account already exists, so "back" leads to the fortune screen, not the signup form.
  const backTo = fromSettings ? '/settings' : '/fortune'

  return (
    <div className="avatar-setup">
      <SubHeader title="アバター登録" backTo={backTo} />
      <div className="avatar-setup__body">
        <h2>分身を登録</h2>
        <p className="avatar-setup__text">
          外部アプリの<a href="https://scaniverse.com/" target="_blank" rel="noopener noreferrer">Scaniverse</a>で撮影した自分の3DデータをPLY形式で書き出し、ここで読み込んでGVRMに変換・登録します。
        </p>

        <input id={inputId} className="avatar-setup__input" type="file" accept=".ply"
          onChange={event => setFile(event.target.files?.[0] ?? null)} />
        <label htmlFor={inputId} className="avatar-setup__pick">ファイルを選択</label>

        <div className="avatar-setup__preview" aria-label="プレビュー" role="region">
          <span className="avatar-setup__preview-label">Preview</span>
          <img className="avatar-setup__mark" src={decorativeMark} width={8.082} height={6.103} alt="" />
          <p className="avatar-setup__status" role="status">
            {file ? `選択中：${file.name}` : avatar ? '分身は登録済みです。取り直す場合はファイルを選択してください。' : ''}
          </p>
        </div>

        <p className="avatar-setup__text">現在はファイルの選択まで確認できます。変換と保存は準備中です。</p>
        {fromSettings || (!isMock && !avatar) ? (
          <ForwardButton type="button" disabled>登録する</ForwardButton>
        ) : (
          <ForwardButton type="button" onClick={() => void navigate({ pathname: '/fortune', search })}>
            {avatar ? '登録済みの分身で進む' : '分身登録をスキップ（モック）'}
          </ForwardButton>
        )}

        <section className="avatar-setup__credit" aria-labelledby="avatar-credit">
          <h3 id="avatar-credit">Credit</h3>
          <p>Gaussian-VRM：PLYからGVRMへの変換および分身モデルの表示に利用<br />Scaniverse：分身撮影・PLY書き出しに利用</p>
          <p className="avatar-setup__credit-note">詳細な技術・ライセンス情報はREADMEに掲載しています。</p>
        </section>
      </div>
    </div>
  )
}
