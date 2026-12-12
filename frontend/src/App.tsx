import { Route, Routes } from 'react-router'
import { AccountRoute } from './auth/AccountRoute'
import { AppLayout } from './components/AppLayout'
import { AppLink } from './components/AppLink'
import { AccessPage } from './pages/AccessPage'
import { Hero } from './pages/Hero'
import { PushProvider } from './push/PushProvider'

export function App() {
  return (
    <Routes>
      <Route element={<PushProvider><AppLayout /></PushProvider>}>
        <Route index element={<Hero />} />
        <Route path="login" element={<AccessPage key="login" mode="login" />} />
        <Route path="signup" element={<AccessPage key="signup" mode="signup" />} />
        <Route path="auth/callback" element={<AccountRoute screen="callback" />} />
        <Route path="setup" element={<AccountRoute screen="setup" />} />
        <Route path="setup/avatar" element={<AccountRoute screen="avatar" />} />
        <Route path="fortune" element={<AccountRoute screen="fortune" />} />
        <Route path="settings" element={<AccountRoute screen="settings" />} />
        <Route path="*" element={<><h1>ページが見つかりません</h1><AppLink to="/">トップへ</AppLink></>} />
      </Route>
    </Routes>
  )
}
