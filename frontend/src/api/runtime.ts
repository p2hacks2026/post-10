import { createContext, useContext } from 'react'
import type { OtugeApi } from './types'

export interface Runtime {
  api: OtugeApi | null
  signIn: (() => Promise<void>) | null
  isMock?: boolean
  /** Ends the session. Live wiring comes from the Google auth / logout issue. */
  signOut?: () => Promise<void>
}

export const RuntimeContext = createContext<Runtime>({ api: null, signIn: null })

export function useRuntime() {
  return useContext(RuntimeContext)
}
