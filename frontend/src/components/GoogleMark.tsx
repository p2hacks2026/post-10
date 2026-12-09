import type { CSSProperties } from 'react'
import circle from '../assets/figma/google-36c7f.svg'
import ring from '../assets/figma/google-b34aa.svg'
import gMask from '../assets/figma/google-b5926.svg'
import glow1 from '../assets/figma/google-524d4.svg'
import glow2 from '../assets/figma/google-0e36e.svg'
import glow3 from '../assets/figma/google-819fd.svg'
import glow4 from '../assets/figma/google-c4179.svg'
import glow5 from '../assets/figma/google-185f0.svg'
import glow6 from '../assets/figma/google-67fa5.svg'
import gradient from '../assets/figma/google-part.png'
import './GoogleMark.css'

// Layer geometry copied from the Figma Google button icon (26 x 26).
// Each layer is clipped by the "G" shape mask placed at maskPosition.
const layers: { src: string; inset: string; maskPosition: string; inner?: string }[] = [
  { src: gradient, inset: '17.27% 17.51% 18.3% 18.15%', maskPosition: '1.781px 2.011px' },
  { src: glow1, inset: '38.57% 34.66% 37.36% 34.91%', maskPosition: '-2.576px -3.527px', inner: '-17.4% -16.78%' },
  { src: glow2, inset: '37.8% -1.98% 46.73% 64.79%', maskPosition: '-10.344px -3.329px', inner: '-49.73% -20.68%' },
  { src: glow3, inset: '34.6% 18.29% 53.51% 44.66%', maskPosition: '-5.113px -2.497px', inner: '-64.69% -20.77%' },
  { src: glow4, inset: '26.37% 7.62% 61.74% 55.34%', maskPosition: '-7.887px -0.357px', inner: '-64.69% -20.77%' },
  { src: glow5, inset: '41.92% 17.53% 42.53% 39.94%', maskPosition: '-3.884px -4.399px', inner: '-49.47% -18.09%' },
  { src: glow6, inset: '24.39% 24.23% 54.29% 50.15%', maskPosition: '-6.54px 0.159px', inner: '-21.45% -20.47%' }
]

export function GoogleMark() {
  return (
    <span className="google-mark" aria-hidden="true">
      <span className="google-mark__layer" style={{ inset: '1.25%' }}><img src={circle} alt="" /></span>
      <span className="google-mark__layer" style={{ inset: '1.25%' }}>
        <span className="google-mark__layer" style={{ inset: '-1.97%' }}><img src={ring} alt="" /></span>
      </span>
      {layers.map(({ src, inset, maskPosition, inner }) => (
        <span key={src} className="google-mark__layer google-mark__masked"
          style={{ inset, maskPosition, WebkitMaskPosition: maskPosition, '--g-mask': `url("${gMask}")` } as CSSProperties}>
          <span className="google-mark__layer" style={{ inset: inner ?? 0 }}><img src={src} alt="" /></span>
        </span>
      ))}
    </span>
  )
}
