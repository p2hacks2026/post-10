import { Link, useLocation } from 'react-router'
import type { LinkProps } from 'react-router'

export function AppLink({ to, ...props }: Omit<LinkProps, 'to'> & { to: string }) {
  const { search } = useLocation()
  if (__ALLOW_MOCK__ && !to.includes('?')) {
    const scenario = new URLSearchParams(search).get('scenario')
    if (scenario) to += `?scenario=${encodeURIComponent(scenario)}`
  }
  return <Link to={to} {...props} />
}
