import { createContext, useContext } from 'react'
import type { OtugeApi } from './types'

export interface Runtime {
  api: OtugeApi | null
  signIn: (() => Promise<void>) | null
  isAuthenticated: boolean
  isMock?: boolean
  /** Ends the session. Live wiring comes from the Google auth / logout issue. */
  signOut?: () => Promise<void>
}

export const RuntimeContext = createContext<Runtime>({ api: null, signIn: null, isAuthenticated: false })

export function useRuntime() {
  return useContext(RuntimeContext)
}
