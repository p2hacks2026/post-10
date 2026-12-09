import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { App } from './App'
import { RuntimeContext } from './api/runtime'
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
    const runtime = url && key
      ? (await import('./api/live')).createLiveClient(url, key, base)
      : { api: null, signIn: null }
    root.render(
      <StrictMode>
        <BrowserRouter>
          <RuntimeContext.Provider value={runtime}>
            <App />
          </RuntimeContext.Provider>
        </BrowserRouter>
      </StrictMode>
    )
  } catch {
    root.render(<main><p role="alert">接続設定を確認してください。</p></main>)
  }
}

void start()
