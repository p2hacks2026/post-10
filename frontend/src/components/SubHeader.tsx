import arrowDark from '../assets/figma/arrow-dark.svg'
import arrowLight from '../assets/figma/arrow-light.svg'
import ruleOnDark from '../assets/figma/subheader-rule-on-dark.svg'
import ruleOnLight from '../assets/figma/subheader-rule-on-light.svg'
import { AppLink } from './AppLink'
import { useOnDark } from './theme'
import './SubHeader.css'

/** Figma: "Back Navigation" + page title + rule (402 x 86). */
export function SubHeader({ title, backTo }: { title: string; backTo: string }) {
  const onDark = useOnDark()
  return (
    <>
      <div className="sub-header">
        <AppLink to={backTo} className="sub-header__back">
          <img className="sub-header__arrow" src={onDark ? arrowLight : arrowDark}
            width={9.496} height={9.204} alt="" />
          戻る
        </AppLink>
        <h1>{title}</h1>
      </div>
      <img className="sub-header__rule" src={onDark ? ruleOnDark : ruleOnLight} width={402} height={0.5} alt="" />
    </>
  )
}
