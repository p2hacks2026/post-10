import { useLayoutEffect, useRef, type MouseEvent } from 'react'
import { useNavigate } from 'react-router'
import heroImage from '../assets/figma/hero-image.png'
import logoHero from '../assets/figma/logo-hero.svg'
import { useRuntime } from '../api/runtime'
import { AppLink } from '../components/AppLink'
import { AboutCollage, HeroTopOverlay, HowToPhone, HowToScan } from './HeroArt'
import './Hero.css'

const EXPAND_MS = 650
const FADE_MS = 250
const EASING = 'cubic-bezier(0.65, 0, 0.35, 1)'
/** 遷移先のタイトル（SubHeader の h1）の中心は、ヘッダーのバーの下端から 46px（上余白）+ 9px（行の高さの半分） */
const TITLE_BELOW_HEADER = 55
let transitioning = false

const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
const centerOf = (rect: DOMRect) => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })

/**
 * 楕円ボタンの色を、ボタンの形から円へ広げて画面全体を覆ってから遷移する。
 * 同時にボタンの文字を、遷移先のタイトルと同じ位置へ動かす。遷移先の背景・文字色も同じなので、覆った後は色の層を薄く消す
 */
function useExpandTransition() {
  const navigate = useNavigate()
  const cancelPending = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    // 戻る操作は React が Hero を取り外す前にも届く。
    const cancel = () => cancelPending.current?.()
    window.addEventListener('popstate', cancel)
    return () => {
      window.removeEventListener('popstate', cancel)
      cancel()
    }
  }, [])

  return async (event: MouseEvent<HTMLAnchorElement>, color: string) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    event.preventDefault()
    if (transitioning) return
    transitioning = true
    const pill = event.currentTarget
    const href = pill.getAttribute('href')!
    const rect = pill.getBoundingClientRect()
    const { x: cx, y: cy } = centerOf(rect)
    // 画面の四隅まで届く半径
    const radius = Math.hypot(Math.max(cx, innerWidth - cx), Math.max(cy, innerHeight - cy))
    const overlay = document.createElement('div')
    overlay.className = 'hero-transition'
    overlay.style.background = color
    const at = `at ${cx}px ${cy}px`

    // ボタンの文字の複製。ボタンと同じ書体・色で、文字の位置から始める
    const range = document.createRange()
    range.selectNodeContents(pill)
    const from = centerOf(range.getBoundingClientRect())
    const label = document.createElement('span')
    label.className = 'hero-transition__label'
    label.textContent = pill.textContent
    const style = getComputedStyle(pill)
    Object.assign(label.style, {
      color: style.color, fontSize: style.fontSize, fontWeight: style.fontWeight,
      letterSpacing: style.letterSpacing, lineHeight: '18px'
    })
    document.body.append(overlay, label)
    const place = (point: { x: number, y: number }) =>
      `translate(${point.x - label.offsetWidth / 2}px, ${point.y - label.offsetHeight / 2}px)`
    // 遷移後は先頭までスクロールするので、ヘッダーの文書上の位置から行き先を求める
    const bar = document.querySelector('.app-header__bar')?.getBoundingClientRect()
    const to = bar
      ? { x: bar.left + bar.width / 2, y: bar.bottom + scrollY + TITLE_BELOW_HEADER }
      : from
    const move = label.animate([{ transform: place(from) }, { transform: place(to) }],
      { duration: EXPAND_MS, easing: EASING, fill: 'forwards' })
    const expand = overlay.animate([
      { clipPath: `ellipse(${rect.width / 2}px ${rect.height / 2}px ${at})` },
      { clipPath: `ellipse(${radius}px ${radius}px ${at})` }
    ], { duration: EXPAND_MS, easing: EASING, fill: 'forwards' })

    let cancelled = false
    cancelPending.current = () => {
      cancelled = true
      expand.cancel()
      move.cancel()
    }
    try {
      await Promise.all([expand.finished, move.finished])
      if (cancelled) return
      // 自分の遷移で Hero が外れたときは、フェードを最後まで続ける。
      cancelPending.current = null
      navigate(href)
      scrollTo(0, 0)
      await nextFrame()
      // 実際のタイトルの位置に合わせる（見積もりとずれていた場合だけ少し動く）
      const title = document.querySelector('.sub-header h1')
      if (title) {
        await label.animate([{ transform: place(to) }, { transform: place(centerOf(title.getBoundingClientRect())) }],
          { duration: 120, easing: 'ease-out', fill: 'forwards' }).finished
      }
      await overlay.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, easing: 'ease-out', fill: 'forwards' }).finished
    } catch (error) {
      if (!cancelled || !(error instanceof DOMException && error.name === 'AbortError')) throw error
    } finally {
      cancelPending.current = null
      overlay.remove()
      label.remove()
      transitioning = false
    }
  }
}

function EntryActions({ label }: { label: string }) {
  const { isAuthenticated } = useRuntime()
  const expand = useExpandTransition()
  return (
    <nav className="hero__actions" aria-label={label}>
      {isAuthenticated ? (
        <AppLink to="/fortune" className="hero__pill hero__pill--filled">オツゲを見る</AppLink>
      ) : (
        <>
          <AppLink to="/signup" className="hero__pill hero__pill--filled" onClick={event => expand(event, '#222')}>新規登録</AppLink>
          <AppLink to="/login" className="hero__pill hero__pill--outline" onClick={event => expand(event, '#ccc')}>ログイン</AppLink>
        </>
      )}
    </nav>
  )
}

export function Hero() {
  return (
    <div className="hero">
      <div className="hero__top">
        <img className="hero__image" src={heroImage} width={1024} height={683} alt="" />
        <div className="hero__top-frame" aria-hidden="true"><HeroTopOverlay /></div>
      </div>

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
        <AboutCollage />
        <h3>AIが予測した明日の自分を<br />3Dアバターでビジュアライズ</h3>
        <p className="hero__text">
          OTUGEはユーザーのプロフィールからユーザーの明日の行動を予測し、その瞬間をユーザーの3Dアバターを動かしてビジュアライズします。
        </p>
      </section>

      <section className="hero__section hero__section--how" aria-labelledby="hero-how">
        <h2 id="hero-how">How to use</h2>
        <HowToScan />
        <h3>Scaniverseを使用し、<br />自身の3Dアバターを作成</h3>
        <p className="hero__text">
          <a href="https://scaniverse.com/" target="_blank" rel="noopener noreferrer">Scaniverse</a>
          で書き出したPLYファイルをOTUGEで選び、端末内で分身に変換します。登録時に送信するのは変換済みのGVRMだけです。
        </p>
        <HowToPhone />
        <h3>必要な情報を入力<br />するだけで、不定期に<br />「お告げ」が配信される</h3>
        <p className="hero__text">
          プロフィールと3Dアバターが用意できれば、OTUGEを使い始めることができます。不定期に「お告げ」が作成され、通知とともに配信されます。
        </p>
      </section>

      <EntryActions label="利用開始（ページ下部）" />
    </div>
  )
}
