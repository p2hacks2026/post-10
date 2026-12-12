import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { App } from './App'
import { RuntimeContext } from './api/runtime'
import type { Runtime } from './api/runtime'
import './styles/base.css'

async function start() {
  const { VITE_API_MODE: mode, VITE_SUPABASE_URL: url, VITE_SUPABASE_ANON_KEY: key,
    VITE_OTUGE_API_BASE_URL: base } = import.meta.env
  const root = createRoot(document.getElementById('root')!)

  if (__ALLOW_MOCK__ && (mode === 'mock' || (!mode && !url))) {
    const { MockApp } = await import('./dev/MockApp')
    root.render(<StrictMode><BrowserRouter><MockApp /></BrowserRouter></StrictMode>)
    return
  }

  try {
    let accountRevision = 0
    function renderApp(runtime: Runtime) {
      root.render(
        <StrictMode>
          <BrowserRouter>
            <RuntimeContext.Provider key={++accountRevision} value={runtime}>
              <App />
            </RuntimeContext.Provider>
          </BrowserRouter>
        </StrictMode>
      )
    }
    if (url && key) {
      const { createLiveClient } = await import('./api/live')
      root.render(<main><p className="screen-status" role="status">ログイン状態を確認しています…</p></main>)
      createLiveClient(url, key, base).observeRuntime(renderApp)
    } else {
      renderApp({ api: null, signIn: null, isAuthenticated: false })
    }
  } catch {
    root.render(<main><p role="alert">接続設定を確認してください。</p></main>)
  }
}

void start()

if (window.isSecureContext && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {
    console.warn('Service Workerを登録できませんでした。')
  })
}
