import heroImage from '../assets/figma/hero-image.png'
import logoHero from '../assets/figma/logo-hero.svg'
import { useRuntime } from '../api/runtime'
import { AppLink } from '../components/AppLink'
import './Hero.css'

function EntryActions({ label }: { label: string }) {
  const { isAuthenticated } = useRuntime()
  return (
    <nav className="hero__actions" aria-label={label}>
      {isAuthenticated ? (
        <AppLink to="/fortune" className="hero__pill hero__pill--filled">オツゲを見る</AppLink>
      ) : (
        <>
          <AppLink to="/signup" className="hero__pill hero__pill--filled">新規登録</AppLink>
          <AppLink to="/login" className="hero__pill hero__pill--outline">ログイン</AppLink>
        </>
      )}
    </nav>
  )
}

export function Hero() {
  return (
    <div className="hero">
      <img className="hero__image" src={heroImage} width={1024} height={683} alt="" />

      <section className="hero__intro">
        <h1 className="hero__logo"><img src={logoHero} width={152} height={33} alt="OTUGE" /></h1>
        <p className="hero__text">
          未来の瞬間を不意に告げられる─────<br />
          「OTUGE」は明日のあなたの行動を予測し、その光景を切り取ってあなたに見せます。
        </p>
        <EntryActions label="利用開始" />
      </section>

      <section className="hero__section hero__section--about" aria-labelledby="hero-about">
        <h2 id="hero-about">About</h2>
        <div className="hero__visual hero__visual--narrow" aria-hidden="true" />
        <h3>AIが予測した明日の自分を<br />3Dアバターでビジュアライズ</h3>
        <p className="hero__text">
          OTUGEはユーザーのプロフィールからユーザーの明日の行動を予測し、その瞬間をユーザーの3Dアバターを動かしてビジュアライズします。
        </p>
      </section>

      <section className="hero__section hero__section--how" aria-labelledby="hero-how">
        <h2 id="hero-how">How to use</h2>
        <div className="hero__visual" aria-hidden="true" />
        <h3>Scaniverseを使用し、<br />自身の3Dアバターを作成</h3>
        <p className="hero__text">
          <a href="https://scaniverse.com/" target="_blank" rel="noopener noreferrer">Scaniverse</a>
          で書き出したPLYファイルをOTUGEで選び、端末内で分身に変換します。登録時に送信するのは変換済みのGVRMだけです。
        </p>
        <div className="hero__visual hero__visual--after-text" aria-hidden="true" />
        <h3>必要な情報を入力<br />するだけで、不定期に<br />「お告げ」が配信される</h3>
        <p className="hero__text">
          プロフィールと3Dアバターが用意できれば、OTUGEを使い始めることができます。不定期に「お告げ」が作成され、通知とともに配信されます。
        </p>
      </section>

      <EntryActions label="利用開始（ページ下部）" />
    </div>
  )
}
