import { createContext, useContext } from 'react'
import type { OtugeApi } from './types'

export interface Runtime {
  api: OtugeApi | null
  signIn: (() => Promise<void>) | null
}

export const RuntimeContext = createContext<Runtime>({ api: null, signIn: null })

export function useRuntime() {
  return useContext(RuntimeContext)
}
