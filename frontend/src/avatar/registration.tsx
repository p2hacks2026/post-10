import type { Me } from '../api/types'

export function AvatarRegistration({ avatar }: { avatar: Me['avatar'] }) {
  return (
    <>
      <h1>分身登録</h1>
      <p>Scaniverseで撮影し、PLY形式で書き出してください。</p>
      <p>分身の登録状態 {avatar ? '登録済み' : '未登録'}</p>
      <p><small>使用技術 Gaussian-VRM・Scaniverse</small></p>
    </>
  )
}
