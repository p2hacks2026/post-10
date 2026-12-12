import { useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { App } from '../App'
import { scenarios } from '../api/fixtures'
import type { ScenarioId } from '../api/fixtures'
import { createMockApi } from '../api/mock'
import { RuntimeContext } from '../api/runtime'

function isScenario(value: string | null): value is ScenarioId {
  return value !== null && Object.hasOwn(scenarios, value)
}

export function MockApp() {
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const requested = search.get('scenario')
  const scenario = isScenario(requested) ? requested : 'guest'
  const [localGvrm, setLocalGvrm] = useState<{ file?: File; revision: number }>({ revision: 0 })
  const api = useMemo(() => createMockApi(scenario, localGvrm.file), [scenario, localGvrm])
  const runtime = {
    api,
    isAuthenticated: scenarios[scenario].me !== null,
    isMock: true,
    async signIn() { await navigate('/auth/callback?scenario=setup') },
    async signOut() { await navigate('/?scenario=guest') }
  }

  return (
    <RuntimeContext.Provider value={runtime}>
      <nav aria-label="開発用モック" className="mock-nav">
        <strong>開発用モック</strong>
        {Object.entries(scenarios).map(([id, { label, path }]) => (
          <Link key={id} to={`${path}?scenario=${id}`}
            aria-current={id === scenario ? 'true' : undefined}>{label}</Link>
        ))}
      </nav>
      <div hidden={scenario !== 'staticPose'}>
        <div className="mock-nav">
          <label>
            検証用GVRM{' '}
            <input type="file" accept=".gvrm" onChange={event => {
              const file = event.currentTarget.files?.[0]
              setLocalGvrm(current => ({ file, revision: current.revision + 1 }))
            }} />
          </label>
        </div>
      </div>
      <App key={`${scenario}:${localGvrm.revision}`} />
    </RuntimeContext.Provider>
  )
}
