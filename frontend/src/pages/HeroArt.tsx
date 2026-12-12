import type { CSSProperties, ReactNode } from 'react'
import heroOverlay from '../assets/hero/hero-overlay.jpg'
import heroOverlayMask from '../assets/hero/hero-overlay-mask.svg'
import aboutOcean from '../assets/hero/about-ocean.jpg'
import aboutOceanMask from '../assets/hero/about-ocean-mask.svg'
import aboutOceanFrame from '../assets/hero/about-ocean-frame.svg'
import aboutOceanAvatar from '../assets/hero/about-ocean-avatar.png'
import aboutRust from '../assets/hero/about-rust.jpg'
import aboutRustMask from '../assets/hero/about-rust-mask.svg'
import aboutRustFrame from '../assets/hero/about-rust-frame.svg'
import aboutRustAvatar from '../assets/hero/about-rust-avatar.png'
import aboutSlate from '../assets/hero/about-slate.jpg'
import aboutSlateMask from '../assets/hero/about-slate-mask.svg'
import aboutSlateFrame from '../assets/hero/about-slate-frame.svg'
import aboutSlateAvatar from '../assets/hero/about-slate-avatar.png'
import aboutCharcoal from '../assets/hero/about-charcoal.jpg'
import aboutCharcoalMask from '../assets/hero/about-charcoal-mask.svg'
import aboutCharcoalFrame from '../assets/hero/about-charcoal-frame.svg'
import aboutCharcoalAvatar from '../assets/hero/about-charcoal-avatar.png'
import howScan from '../assets/hero/how-scan.jpg'
import howArrow from '../assets/hero/how-arrow.svg'
import howAvatar from '../assets/hero/how-avatar.png'
import howAvatarMask from '../assets/hero/how-avatar-mask.svg'
import howPhone from '../assets/hero/how-phone.jpg'

/*
 * Figma: hero (29:322) の画像部分。座標はFigmaの値を、それぞれの画像枠（灰色の仮置きだった枠）の左上を原点に直したもの。
 * 回転した画像は、Figmaと同じく「回転後の外接矩形」の中央に、回転前の大きさの画像を置いて回す。
 */

type Box = { x: number, y: number, w: number, h: number }
/** 回転前の大きさと角度（度） */
type Turn = { w: number, h: number, deg: number, skew?: number }

const boxStyle = ({ x, y, w, h }: Box): CSSProperties => ({ left: x, top: y, width: w, height: h })

/** 外接矩形 box の中央に画像を置く。turn があれば回転前の大きさで置いて回す */
function Picture({ box, turn, src }: { box: Box, turn?: Turn, src: string }) {
  return (
    <div className="hero-art__box" style={boxStyle(box)}>
      <img
        className="hero-art__img"
        src={src}
        alt=""
        style={turn && {
          width: turn.w,
          height: turn.h,
          transform: `rotate(${turn.deg}deg)${turn.skew ? ` skewX(${turn.skew}deg)` : ''}`
        }}
      />
    </div>
  )
}

/** マスクの形で切り抜く枠。Figmaのマスクグループに当たる */
function Masked({ box, mask, children }: { box: Box, mask: string, children: ReactNode }) {
  return (
    <div className="hero-art__mask" style={{ ...boxStyle(box), maskImage: `url("${mask}")` }}>
      {children}
    </div>
  )
}

/** 最上部の写真に重ねる、オツゲ画面のスクリーンショット（Mask group 255:200） */
export function HeroTopOverlay() {
  return (
    <Masked box={{ x: 0, y: 0, w: 402, h: 531 }} mask={heroOverlayMask}>
      <div className="hero-art__crop" style={boxStyle({ x: -72, y: -40, w: 558, h: 571 })}>
        <img className="hero-art__cropped" src={heroOverlay} alt="" style={{ left: 0, top: '-63.55%', width: '100%', height: '211.71%' }} />
      </div>
    </Masked>
  )
}

type Card = {
  /** カードの外形（枠のSVGと同じ大きさ） */
  frame: Box
  frameSrc: string
  mask: string
  /** 背景の外接矩形。カードの左上が原点 */
  background: Box
  backgroundTurn?: Turn
  backgroundSrc: string
  /** 分身の外接矩形。画像枠の左上が原点（カードからはみ出す） */
  avatar: Box
  avatarTurn?: Turn
  avatarSrc: string
}

/* 重なり順はFigmaと同じ（後ろから ocean → rust → slate → charcoal） */
const aboutCards: Card[] = [
  {
    frame: { x: 113.92, y: 56.2, w: 79.863, h: 96.453 },
    frameSrc: aboutOceanFrame,
    mask: aboutOceanMask,
    background: { x: -436.24, y: -56.855, w: 573.879, h: 322.813 },
    backgroundSrc: aboutOcean,
    avatar: { x: 109.82, y: 49.02, w: 102.608, h: 102.61 },
    avatarTurn: { w: 102.61, h: 102.608, deg: 90 },
    avatarSrc: aboutOceanAvatar
  },
  {
    frame: { x: 63.64, y: -3.89, w: 59.09, h: 71.387 },
    frameSrc: aboutRustFrame,
    mask: aboutRustMask,
    background: { x: -46.319, y: -29.109, w: 151.83, h: 270.007 },
    backgroundTurn: { w: 270.007, h: 151.83, deg: 90 },
    backgroundSrc: aboutRust,
    avatar: { x: 50.3, y: -13, w: 75.919, h: 75.943 },
    avatarTurn: { w: 75.943, h: 75.919, deg: 90 },
    avatarSrc: aboutRustAvatar
  },
  {
    frame: { x: 190.97, y: 26.81, w: 42.33, h: 51.116 },
    frameSrc: aboutSlateFrame,
    mask: aboutSlateMask,
    background: { x: -125.644, y: -158.098, w: 346.395, h: 378.495 },
    backgroundTurn: { w: 332.132, h: 186.831, deg: 54, skew: -0.01 },
    backgroundSrc: aboutSlate,
    avatar: { x: 180.61, y: 20.29, w: 54.386, h: 54.379 },
    avatarSrc: aboutSlateAvatar
  },
  {
    frame: { x: 22.14, y: 48.54, w: 60.043, h: 72.515 },
    frameSrc: aboutCharcoalFrame,
    mask: aboutCharcoalMask,
    background: { x: -322.744, y: 0, w: 433.253, h: 243.705 },
    backgroundSrc: aboutCharcoal,
    avatar: { x: -1, y: 33.02, w: 103.035, h: 103.035 },
    avatarTurn: { w: 74.485, h: 74.485, deg: 57 },
    avatarSrc: aboutCharcoalAvatar
  }
]

/** About の画像（220:199）。チェキ風のカード4枚と、そこから飛び出す分身 */
export function AboutCollage() {
  return (
    <div className="hero-art hero-art--about" aria-hidden="true">
      {aboutCards.map(card => (
        <div key={card.frameSrc}>
          <Masked box={card.frame} mask={card.mask}>
            <Picture box={card.background} turn={card.backgroundTurn} src={card.backgroundSrc} />
          </Masked>
          <img className="hero-art__frame" src={card.frameSrc} width={card.frame.w} height={card.frame.h} alt="" style={boxStyle(card.frame)} />
          <Picture box={card.avatar} turn={card.avatarTurn} src={card.avatarSrc} />
        </div>
      ))}
    </div>
  )
}

/** How to use の1枚目（Scaniverseで撮影 → 分身）。image 8・矢印・分身（214:193 / 214:197 / 214:199） */
export function HowToScan() {
  return (
    <div className="hero-art hero-art--how" aria-hidden="true">
      <img className="hero-art__scan" src={howScan} alt="" />
      <img className="hero-art__arrow" src={howArrow} width={15.34} height={14.868} alt="" />
      <Masked box={{ x: 210, y: 0, w: 144, h: 144 }} mask={howAvatarMask}>
        <Picture box={{ x: -33, y: -24, w: 206, h: 206 }} src={howAvatar} />
      </Masked>
    </div>
  )
}

/** How to use の2枚目。スマホを持つ手（217:382） */
export function HowToPhone() {
  return (
    <div className="hero-art hero-art--after-text hero-art--phone" aria-hidden="true">
      <img className="hero-art__cropped" src={howPhone} alt="" style={{ left: '-0.09%', top: '-26.39%', width: '100.19%', height: '184.72%' }} />
    </div>
  )
}
