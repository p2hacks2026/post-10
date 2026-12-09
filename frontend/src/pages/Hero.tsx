import { AppLink } from '../components/AppLink'

export function Hero() {
  return (
    <>
      <h1>OTUGE</h1>
      <p>あなたの分身と、明日のオツゲを受け取ろう。</p>
      <nav aria-label="利用開始">
        <AppLink to="/signup">新規登録</AppLink>
        <AppLink to="/login">ログイン</AppLink>
      </nav>
    </>
  )
}
