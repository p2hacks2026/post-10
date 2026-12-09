import { Outlet, useMatch } from 'react-router'
import { AppLink } from './AppLink'

export function AppLayout() {
  const fortunePage = useMatch('/fortune')

  return (
    <>
      <header className="app-header">
        <AppLink to="/">OTUGE</AppLink>
        <details>
          <summary>メニュー</summary>
          <nav aria-label="メインメニュー">
            <AppLink to="/fortune">オツゲ</AppLink>
            <AppLink to="/settings">登録情報編集</AppLink>
          </nav>
        </details>
      </header>
      <main><Outlet /></main>
      {!fortunePage && <footer><small>©2026 pops7 All Rights Reserved.</small></footer>}
    </>
  )
}
