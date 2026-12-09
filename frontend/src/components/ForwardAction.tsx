import type { ButtonHTMLAttributes } from 'react'
import arrowDark from '../assets/figma/arrow-dark.svg'
import arrowLight from '../assets/figma/arrow-light.svg'
import { AppLink } from './AppLink'
import { useOnDark } from './theme'
import './ForwardAction.css'

function Arrow() {
  return <img src={useOnDark() ? arrowLight : arrowDark} width={9.496} height={9.204} alt="" />
}

/** Figma: right-aligned "label →" navigation (e.g. 新規登録 →, サインアップ →). */
export function ForwardLink({ to, children }: { to: string; children: string }) {
  return <AppLink to={to} className="forward-action">{children}<Arrow /></AppLink>
}

export function ForwardButton({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { children: string }) {
  return <button className="forward-action" {...props}>{children}<Arrow /></button>
}
