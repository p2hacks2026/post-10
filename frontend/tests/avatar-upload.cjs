// From frontend/ with Chrome installed (PowerShell):
// npm install --prefix "$env:TEMP/otuge-tests" playwright-core@1.65.2
// $env:NODE_PATH="$env:TEMP/otuge-tests/node_modules"
// node --test tests/avatar-upload.cjs
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')

let browser, server
before(async () => {
  const { createServer } = await import('vite')
  server = await createServer({
    server: { host: '127.0.0.1', port: 0 },
    plugins: [{
      name: 'avatar-test',
      enforce: 'pre',
      load(id) {
        if (!id.endsWith('/src/main.tsx')) return
        return `
          import { createRoot } from 'react-dom/client'
          import { StrictMode } from 'react'
          import { MemoryRouter, Link, Route, Routes } from 'react-router'
          import { AvatarRegistration } from './avatar/registration'
          import { createLiveClient } from './api/live'
          const replacement = location.search === '?replace'
          if (!sessionStorage.initialized) localStorage.setItem('sb-fixture-auth-token', JSON.stringify({
            access_token: 'fixture', refresh_token: 'fixture',
            expires_at: Math.floor(Date.now()/1000) + 86400, user: { id: 'fixture' }
          }))
          sessionStorage.initialized = 'yes'
          const root = createRoot(document.getElementById('root'))
          let revision = 0
          createLiveClient('https://fixture.invalid', 'anon').observeRuntime(({api, isAuthenticated, signOut}) => {
            root.render(<StrictMode><MemoryRouter key={++revision}>
              {isAuthenticated ? <>
                <Link to="/away">移動</Link>
                <button onClick={signOut}>ログアウト</button>
                <Routes>
                  <Route path="/" element={<AvatarRegistration api={api} isMock={false}
                    avatar={replacement ? {id:'old'} : null} embedded={replacement} />} />
                  <Route path="/away" element={<p>移動先</p>} />
                </Routes>
              </> : <p>ログアウト済み</p>}
            </MemoryRouter></StrictMode>)
          })
        `
      }
    }]
  })
  await server.listen()
  browser = await chromium.launch({ channel: 'chrome' })
})
after(async () => {
  await browser?.close()
  await server?.close()
})

async function setup(t, failures = [], replace = false) {
  const expectError = failures.length > 0
  const checking = failures[0]?.[0] === 'finish' && failures[0][1] === 409 &&
    failures[0][2]?.code === 'avatar_validation_in_progress'
  const page = await browser.newPage()
  t.after(() => page.close())
  page.setDefaultTimeout(4000)
  page.on('pageerror', error => t.diagnostic(error.message))
  const calls = [], keys = []
  let conversions = 0
  await page.clock.install()
  await page.route('**/*', route => {
    const req = route.request()
    const { hostname, pathname } = new URL(req.url())
    if (hostname === '127.0.0.1') {
      if (pathname !== '/avatar-engine/index.html') return route.continue()
      conversions++
      return route.fulfill({ contentType: 'text/html', body: `<script>
        parent.postMessage({type:'converted',gvrm:new Blob(['fixture'])},location.origin)
      </script>` })
    }
    if (hostname !== 'fixture.invalid') return route.abort()
    if (pathname === '/auth/v1/logout') return route.fulfill({ status: 204 })
    const start = pathname.endsWith('/uploads')
    if (start) keys.push(req.postDataJSON().requestKey)
    const id = String(keys.length)
    const step = start ? 'start' : pathname.endsWith('/finish') ? 'finish' : 'storage'
    calls.push(start ? step : step + pathname.split('/').at(step === 'finish' ? -2 : -1))
    if (failures[0]?.[0] === step) {
      const [, status, json] = failures.shift()
      if (typeof status === 'function') return status(route)
      return status ? route.fulfill({ status, json }) : route.abort()
    }
    return route.fulfill({ json: start ? { uploadId: id, bucket: 'avatars', objectKey: id }
      : step === 'storage' ? { Key: id } : { avatarId: id } })
  })
  await page.goto(server.resolvedUrls.local[0] + (replace ? '?replace' : ''))
  await page.locator('input[type=file]').setInputFiles({ name: 'a.ply', mimeType: 'text/plain', buffer: Buffer.from('a') })
  const click = name => page.getByRole('button', { name, exact: true }).click()
  await click('GPUで変換する')
  const submit = page.locator('button.forward-action')
  // The conversion button uses the same class until the preview has finished loading.
  await page.getByRole('button', { name: replace ? '分身の差し替えを確定' : 'この分身を登録する' })
    .evaluate(button => { button.click(); button.click() })
  const alert = page.getByRole('alert')
  if (checking) await page.getByText('登録を確認しています…', { exact: true }).waitFor()
  else if (expectError) await alert.waitFor()
  return {
    calls, keys, click, submit, page, alert,
    async success(count = 1) {
      await page.getByText(replace ? '分身を差し替えました。' : '分身を登録しました。', { exact: true }).waitFor()
      assert.equal(conversions, count)
    }
  }
}

for (const replace of [false, true]) {
  test(replace ? '差し替え' : '新規登録', async t => {
    const ui = await setup(t, [], replace)
    await ui.success()
    assert.deepEqual(ui.calls, ['start', 'storage1', 'finish1'])
  })
}

for (const [code, minutes, label] of [
  ['avatar_upload_limit', 30, '30分'], ['avatar_attempt_limit', 60, '1時間']
]) {
  test(code, async t => {
    const ui = await setup(t, [['start', 429, { code }]], true)
    assert.ok((await ui.alert.innerText()).includes(label))
    assert.ok(await ui.submit.isDisabled())
    await ui.page.clock.fastForward(minutes * 60000 - 5000)
    assert.ok(await ui.submit.isDisabled())
    assert.equal(ui.calls.length, 1)
    await ui.page.clock.fastForward(5000)
    await ui.click('登録を再試行')
    await ui.success()
    assert.deepEqual(ui.keys, [ui.keys[0], ui.keys[0]])
  })
}

for (const failure of [['finish', 404, { code: 'not_found' }],
  ['storage', 400, { statusCode: '403', message: 'row-level security' }]]) {
  test(failure[0] + ' 予約から一度だけやり直す', async t => {
    const ui = await setup(t, [failure])
    await ui.click('予約からやり直す')
    await ui.success()
    assert.equal(new Set(ui.keys).size, 2)
    assert.deepEqual(ui.calls.slice(-3), ['start', 'storage2', 'finish2'])
  })
}

test('404 が続いても予約を増やさない', async t => {
  const error = ['finish', 404, { code: 'not_found' }]
  const ui = await setup(t, [error, error])
  await ui.click('予約からやり直す')
  await ui.page.getByText(/予約を再度確認/).waitFor()
  assert.equal(await ui.submit.count(), 0)
  assert.equal(ui.keys.length, 2)
})

for (const [step, status, body, expected] of [
  ['storage', 403, { message: 'Access denied' }, ['storage1', 'finish1']],
  ['storage', 0, null, ['storage1', 'finish1']],
  ['finish', 409, { code: 'avatar_object_missing' }, ['storage1', 'finish1']],
  ['finish', 503, { code: 'unavailable' }, ['finish1']],
  ['finish', 0, null, ['finish1']],
  ['start', 0, null, ['start', 'storage2', 'finish2']],
  ['start', 429, { code: 'unknown_limit' }, ['start', 'storage2', 'finish2']]
]) {
  test(step + ' ' + status + ' 同じ試行を再開', async t => {
    const ui = await setup(t, [[step, status, body]])
    assert.doesNotMatch(await ui.alert.innerText(), /unknown_limit|Access denied/)
    const before = ui.calls.length
    await ui.click('登録を再試行')
    await ui.success()
    assert.deepEqual(ui.calls.slice(before), expected)
    assert.equal(new Set(ui.keys).size, 1)
  })
}

test('422 再変換', async t => {
  const ui = await setup(t, [['finish', 422, { code: 'invalid_input', fieldErrors: { file: 'invalid_gvrm' } }]])
  await ui.click('GPUで再試行')
  await ui.click('この分身を登録する')
  await ui.success(2)
  assert.equal(new Set(ui.keys).size, 2)
})

test('Storage の認証切れ', async t => {
  const ui = await setup(t, [['storage', 403, { code: 'InvalidJWT' }]])
  assert.match(await ui.alert.innerText(), /ログイン状態が変わりました/)
  assert.ok(await ui.submit.isDisabled())
})

test('確定時の401はファイル再選択へ戻す', async t => {
  const ui = await setup(t, [['finish', 401, { code: 'unauthenticated' }]])
  assert.match(await ui.alert.innerText(), /ログイン状態が変わりました/)
  assert.ok(await ui.submit.isDisabled())
})

const validating = ['finish', 409, { code: 'avatar_validation_in_progress' }]
const uploaded = ['start', 'storage1', 'finish1']

for (const conflicts of [1, 3]) {
  test('検証中 ' + conflicts + ' 回 → 同じ予約で成功', async t => {
    const ui = await setup(t, Array(conflicts).fill(validating), conflicts > 1)
    assert.ok(await ui.submit.isDisabled())
    await ui.submit.evaluate(button => { button.click(); button.click() })
    await ui.page.clock.fastForward(2000)
    assert.deepEqual(ui.calls, uploaded)
    for (let i = 0; i < conflicts; i++) {
      const finished = ui.page.waitForEvent('requestfinished', req => req.url().endsWith('/finish'))
      await ui.page.clock.fastForward(i ? 3000 : 1000)
      await finished
      await ui.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())))
    }
    await ui.success()
    await ui.page.clock.fastForward(65000)
    assert.deepEqual(ui.calls, [...uploaded, ...Array(conflicts).fill('finish1')])
    assert.equal(ui.keys.length, 1)
  })
}

test('60秒で停止し、手動確認で同じ予約を確定', async t => {
  const ui = await setup(t, [validating, validating])
  const response = ui.page.waitForResponse(res => res.url().endsWith('/finish'))
  await ui.page.clock.fastForward(3000)
  await response
  await ui.page.clock.fastForward(57000)
  await ui.page.getByText(/登録の確認に時間/).waitFor()
  await ui.page.clock.fastForward(90000)
  assert.deepEqual(ui.calls, [...uploaded, 'finish1'])
  await ui.click('登録を再確認')
  await ui.success()
  assert.deepEqual(ui.calls, [...uploaded, 'finish1', 'finish1'])
})

for (const [status, body, label, resume] of [
  [404, { code: 'not_found' }, /予約が無効/],
  [422, { code: 'invalid_input', fieldErrors: { byteSize: 'size_mismatch' } }, /サイズが一致/],
  [401, { code: 'unauthenticated' }, /ログイン状態/],
  [409, { code: 'avatar_object_missing' }, /GVRMを確認/, ['storage1', 'finish1']],
  [409, { code: 'other' }, /登録を確認できません/, ['finish1']],
  [503, { code: 'service_unavailable' }, /通信状態/, ['finish1']],
  [0, null, /通信状態/, ['finish1']]
]) {
  test('検証中 → ' + (body?.code ?? '通信失敗'), async t => {
    const ui = await setup(t, [validating, ['finish', status, body]])
    await ui.page.clock.fastForward(3000)
    assert.match(await ui.alert.innerText(), label)
    await ui.page.clock.fastForward(65000)
    assert.deepEqual(ui.calls, [...uploaded, 'finish1'])
    if (resume) {
      await ui.click('登録を再試行')
      await ui.success()
      assert.deepEqual(ui.calls.slice(4), resume)
    }
  })
}

for (const action of ['移動', 'ログアウト']) {
  test('検証待ち中に' + action, async t => {
    const ui = await setup(t, [validating])
    await ui.page.getByText(action, { exact: true }).click()
    await ui.page.getByText(action === '移動' ? '移動先' : 'ログアウト済み').waitFor()
    await ui.page.clock.fastForward(65000)
    assert.deepEqual(ui.calls, uploaded)
  })
}

test('再確認の応答待ちに重複送信せず、60秒で中断する', async t => {
  const ui = await setup(t, [validating, ['finish', () => {}]])
  const request = ui.page.waitForRequest(req => req.url().endsWith('/finish'))
  await ui.page.clock.fastForward(3000)
  await request
  await ui.page.clock.fastForward(30000)
  assert.ok(await ui.submit.isDisabled())
  await ui.page.clock.fastForward(27000)
  await ui.page.getByText(/登録の確認に時間/).waitFor()
  await ui.click('登録を再確認')
  await ui.success()
  assert.deepEqual(ui.calls, [...uploaded, 'finish1', 'finish1'])
})

test('アカウント切替後は旧アカウントの確定結果を反映しない', async t => {
  let held
  const ui = await setup(t, [validating, ['finish', route => { held = route }]])
  const request = ui.page.waitForRequest(req => req.url().endsWith('/finish'))
  await ui.page.clock.fastForward(3000)
  await request
  await ui.page.evaluate(() => {
    const channel = new BroadcastChannel('sb-fixture-auth-token')
    channel.postMessage({ event: 'SIGNED_IN', session: { user: { id: 'another' } } })
    channel.close()
  })
  await ui.page.getByRole('button', { name: 'GPUで変換する' }).waitFor()
  await held.fulfill({ json: { avatarId: 'old' } })
  await ui.page.clock.fastForward(65000)
  assert.ok(await ui.page.getByRole('button', { name: 'GPUで変換する' }).isDisabled())
  assert.deepEqual(ui.calls, [...uploaded, 'finish1'])
})
