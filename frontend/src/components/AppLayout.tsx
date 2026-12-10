import { useEffect, useId, useRef, useState } from 'react'
import { Outlet, useLocation } from 'react-router'
import { useRuntime } from '../api/runtime'
import footerRuleOnDark from '../assets/figma/footer-rule-on-dark.svg'
import footerRuleOnLight from '../assets/figma/footer-rule-on-light.svg'
import logoDark from '../assets/figma/logo-dark.svg'
import logoLight from '../assets/figma/logo-light.svg'
import ruleOnDark from '../assets/figma/subheader-rule-on-dark.svg'
import ruleOnLight from '../assets/figma/subheader-rule-on-light.svg'
import { AppLink } from './AppLink'
import { PageThemeContext } from './theme'
import type { PageTheme } from './theme'
import './AppLayout.css'

const guestLinks = [
  { to: '/', label: 'ホーム' },
  { to: '/signup', label: '新規登録' },
  { to: '/login', label: 'ログイン' }
]
// Figma humberger_main (76:310) / humberger_2_main (82:378). Stop/resume lives on the edit screen (FR-007).
const accountLinks = [
  { to: '/settings', label: '登録情報変更' }
]

function themeFor(pathname: string): PageTheme {
  if (pathname === '/') return 'hero'
  if (['/signup', '/setup', '/setup/avatar'].includes(pathname)) return 'dark'
  return 'light'
}

export function AppLayout() {
  const { pathname } = useLocation()
  const { isAuthenticated } = useRuntime()
  const theme = themeFor(pathname)
  const entryPage = ['/', '/login', '/signup', '/setup', '/setup/avatar', '/settings'].includes(pathname)
  // Figma main (16:247): the fortune screen has a dark header and a credit-only footer (Footer variant 3).
  const fortunePage = pathname === '/fortune'
  // Header content is light on the hero photo, on dark pages and on the fortune screen.
  const lightHeader = theme !== 'light' || fortunePage
  // The footer inverts the page: dark footer on light pages, light footer on dark pages.
  const lightFooter = theme === 'dark'
  const menuLinks = isAuthenticated ? accountLinks : guestLinks
  const footerLinks = isAuthenticated ? [guestLinks[0], ...accountLinks] : guestLinks

  return (
    <PageThemeContext.Provider value={theme}>
      <div className="app-shell" data-theme={theme}>
        <SiteHeader key={pathname} overlay={theme === 'hero'} light={lightHeader} links={menuLinks} pathname={pathname}
          showSignOut={isAuthenticated} />
        <main className={entryPage ? 'app-main app-main--bleed' : 'app-main'}><Outlet /></main>
        <footer className={`app-footer${lightFooter ? ' app-footer--light' : ''}`}>
          {!fortunePage && (
            <div className="app-footer__top">
              <img src={lightFooter ? logoDark : logoLight} width={112} height={24} alt="OTUGE" />
              <nav aria-label="フッター">
                {footerLinks.map(({ to, label }) => to === pathname
                  ? <span key={to} aria-current="page">{label}</span>
                  : <AppLink key={to} to={to}>{label}</AppLink>)}
              </nav>
            </div>
          )}
          <div className="app-footer__bottom">
            <img className="app-footer__rule" src={lightFooter ? footerRuleOnLight : footerRuleOnDark}
              width={354} height={0.5} alt="" />
            <small>©2026 pops7 All Rights Reserved.</small>
          </div>
        </footer>
      </div>
    </PageThemeContext.Provider>
  )
}

/**
 * Figma: Header_light + humberger_start (131:288, dark) / humberger_2_start (131:315, light).
 * The open panel continues the header color, so light header content gets the dark panel.
 * Remounted per route (key) so the menu closes after navigation.
 */
function SiteHeader({ overlay, light, links, pathname, showSignOut }: {
  overlay: boolean; light: boolean; links: typeof guestLinks; pathname: string; showSignOut: boolean
}) {
  const { signOut } = useRuntime()
  const [open, setOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const rule = light ? ruleOnDark : ruleOnLight

  async function handleSignOut() {
    if (!signOut) return
    setSigningOut(true)
    try { await signOut() } finally { setSigningOut(false) }
  }

  const headerRef = useRef<HTMLElement>(null)
  const panelId = useId()

  useEffect(() => {
    if (!open) return
    function onKey(event: KeyboardEvent) { if (event.key === 'Escape') setOpen(false) }
    function onPointer(event: PointerEvent) {
      if (!headerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPointer)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointer)
    }
  }, [open])

  const className = ['app-header', overlay && 'app-header--overlay', light ? 'app-header--light' : 'app-header--dark',
    open && 'is-open'].filter(Boolean).join(' ')

  return (
    <header ref={headerRef} className={className}>
      <div className="app-header__bar">
        <AppLink to="/" className="app-header__logo">
          <img src={light ? logoLight : logoDark} width={112} height={24} alt="OTUGE ホーム" />
        </AppLink>
        <button type="button" className="menu-button" aria-label={open ? 'メニューを閉じる' : 'メニューを開く'}
          aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(value => !value)}>
          <span className="menu-button__line" />
          <span className="menu-button__line" />
        </button>
      </div>
      <nav id={panelId} className="app-menu" aria-label="メインメニュー" hidden={!open}>
        {links.map(({ to, label }) => (
          <div key={to} className="app-menu__item">
            <img className="app-menu__rule" src={rule} width={402} height={0.5} alt="" />
            {to === pathname
              ? <span aria-current="page">{label}</span>
              : <AppLink to={to}>{label}</AppLink>}
          </div>
        ))}
        {showSignOut && (
          <div className="app-menu__item">
            <img className="app-menu__rule" src={rule} width={402} height={0.5} alt="" />
            {/* Disabled until the live logout is wired (signOut is supplied by the auth issue). */}
            <button type="button" disabled={!signOut || signingOut} onClick={() => void handleSignOut()}>
              ログアウト
            </button>
          </div>
        )}
      </nav>
    </header>
  )
}
