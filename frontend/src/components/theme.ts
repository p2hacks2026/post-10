import { createContext, useContext } from 'react'

// hero: header over the hero photo. light: #ccc page. dark: #222 page (signup flow).
export type PageTheme = 'hero' | 'light' | 'dark'

export const PageThemeContext = createContext<PageTheme>('light')

/** True when page content sits on a dark background and needs light assets. */
export function useOnDark() {
  return useContext(PageThemeContext) === 'dark'
}
