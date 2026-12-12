/// <reference types="vite/client" />

declare const __ALLOW_MOCK__: boolean

interface ViteTypeOptions {
  strictImportMetaEnv: unknown
}

interface ImportMetaEnv {
  readonly VITE_API_MODE?: string
  readonly VITE_MOCK_GVRM_URL?: string
  readonly VITE_SUPABASE_URL?: string
  readonly VITE_SUPABASE_ANON_KEY?: string
  readonly VITE_OTUGE_API_BASE_URL?: string
}
