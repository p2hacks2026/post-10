import { createContext, useContext } from 'react'
import type { OtugeApi } from './types'

export interface Runtime {
  api: OtugeApi | null
  signIn: (() => Promise<void>) | null
  isAuthenticated: boolean
  isMock?: boolean
}

export const RuntimeContext = createContext<Runtime>({ api: null, signIn: null, isAuthenticated: false })

export function useRuntime() {
  return useContext(RuntimeContext)
}
