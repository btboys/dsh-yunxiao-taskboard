import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { startMockOAuthServer } from '../test-fixtures/oauth-mock.mjs'

import {
  buildAuthorizeUrl,
  createPkce,
  parseArgs,
  runCli,
  runOAuthProbe,
  startCallbackServer,
} from '../scripts/oauth-probe.mjs'

function startMockYunxiao(options = {}) {
  return startMockOAuthServer({ ...options, profile: 'probe' })
}

test('PKCE 使用 S256，授权 URL 带 state 和 code_challenge', () => {
  const pkce = createPkce()
  assert.equal(pkce.method, 'S256')
  assert.ok(pkce.verifier.length >= 43)
  assert.equal(pkce.challenge, createHash('sha256').update(pkce.verifier).digest('base64url'))

  const authorizeUrl = new URL(buildAuthorizeUrl(
    { authorization_endpoint: 'https://account.example.test/oauth/authorize?prompt=login' },
    {
      clientId: 'client-1',
      redirectUri: 'http://127.0.0.1:12345/callback',
      state: 'state-1',
      codeChallenge: pkce.challenge,
    },
  ))
  assert.equal(authorizeUrl.searchParams.get('response_type'), 'code')
  assert.equal(authorizeUrl.searchParams.get('client_id'), 'client-1')
  assert.equal(authorizeUrl.searchParams.get('redirect_uri'), 'http://127.0.0.1:12345/callback')
  assert.equal(authorizeUrl.searchParams.get('state'), 'state-1')
  assert.equal(authorizeUrl.searchParams.get('code_challenge'), pkce.challenge)
  assert.equal(authorizeUrl.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(authorizeUrl.searchParams.get('prompt'), 'login')
})

test('回调只接受匹配 state 的请求', async () => {
  const callback = await startCallbackServer({ state: 'expected-state', timeoutMs: 5_000 })
  let settled = false
  callback.codePromise.then(() => { settled = true }, () => { settled = true })
  try {
    const bad = await fetch(`${callback.redirectUri}?state=wrong&code=evil`)
    assert.equal(bad.status, 400)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(settled, false)

    const good = await fetch(`${callback.redirectUri}?state=expected-state&code=good-code`)
    assert.equal(good.status, 200)
    assert.match(await good.text(), /授权回调成功/)
    assert.equal(await callback.codePromise, 'good-code')
  } finally {
    callback.close()
  }
})

test('scope 仅在显式传入时写入授权 URL', () => {
  const metadata = { authorization_endpoint: 'https://account.example.test/oauth/authorize' }
  const baseInput = {
    clientId: 'client-1',
    redirectUri: 'http://127.0.0.1:12345/callback',
    state: 'state-1',
    codeChallenge: 'challenge-1',
  }
  const withoutScope = new URL(buildAuthorizeUrl(metadata, baseInput))
  assert.equal(withoutScope.searchParams.has('scope'), false)

  const withScope = new URL(buildAuthorizeUrl(metadata, { ...baseInput, scope: ' projex:read_write ' }))
  assert.equal(withScope.searchParams.get('scope'), 'projex:read_write')
})

test('CLI 参数解析支持 --scope 和 --json，并拒绝空 scope', () => {
  const options = parseArgs(['--scope', ' projex:read_write ', '--json'])
  assert.equal(options.scope, 'projex:read_write')
  assert.equal(options.json, true)
  assert.equal(parseArgs([]).scope, '')
  assert.equal(parseArgs([]).json, false)
  assert.throws(() => parseArgs(['--scope']), /--scope 缺少值/)
  assert.throws(() => parseArgs(['--scope', '   ']), /--scope 不能为空/)
})

test('完整链路：本地模拟 DCR、授权、换 token、Projex、Codeup', async () => {
  const mock = await startMockYunxiao()
  const logs = []
  try {
    const result = await runOAuthProbe({
      baseUrl: mock.base,
      timeoutMs: 5_000,
      log: (...args) => logs.push(args.join(' ')),
      openBrowser: async (authorizeUrl) => {
        const authorizeResponse = await fetch(authorizeUrl, { redirect: 'manual' })
        assert.equal(authorizeResponse.status, 302)
        const callbackResponse = await fetch(authorizeResponse.headers.get('location'))
        assert.equal(callbackResponse.status, 200)
        return true
      },
    })

    assert.equal(result.ok, true)
    assert.equal(result.requestedScope, null)
    assert.equal(result.tokenScope, 'mock')
    assert.equal(result.authScheme, 'x-yunxiao-token')
    assert.deepEqual(result.organization, { id: 'org-1', name: '示例组织' })
    assert.equal(result.projex.ok, true)
    assert.equal(result.projex.status, 200)
    assert.equal(result.projex.total, 1)
    assert.deepEqual(result.projex.samples, ['示例项目'])
    assert.equal(result.codeup.ok, true)
    assert.equal(result.codeup.status, 200)
    assert.equal(result.codeup.count, 1)
    assert.deepEqual(result.codeup.samples, ['example-repo'])
    assert.equal(result.expiresIn, 86400)
    assert.equal(result.hasRefreshToken, true)
    assert.equal(mock.calls.register, 1)
    assert.equal(mock.calls.authorize, 1)
    assert.equal(mock.calls.token, 1)
    assert.equal(mock.calls.organizations, 2)
    assert.equal(mock.calls.projex, 1)
    assert.equal(mock.calls.codeup, 1)

    const output = logs.join('\n')
    assert.doesNotMatch(output, /oat-mock-access/)
    assert.doesNotMatch(output, /ort-mock-refresh/)
    assert.match(output, /DCR|动态注册/)
    assert.match(output, /授权码换令牌/)
  } finally {
    await mock.close()
  }
})

test('带 scope 的探测会记录请求与回显，并保留接口拒绝详情', async () => {
  const mock = await startMockYunxiao({
    requiredScope: 'projex:read_write',
    denyCodeupScope: 'projex:read_write',
  })
  const logs = []
  try {
    const result = await runOAuthProbe({
      baseUrl: mock.base,
      timeoutMs: 5_000,
      scope: ' projex:read_write ',
      log: (...args) => logs.push(args.join(' ')),
      openBrowser: async (authorizeUrl) => {
        const authorizeResponse = await fetch(authorizeUrl, { redirect: 'manual' })
        assert.equal(authorizeResponse.status, 302)
        const callbackResponse = await fetch(authorizeResponse.headers.get('location'))
        assert.equal(callbackResponse.status, 200)
        return true
      },
    })

    assert.equal(result.ok, false)
    assert.equal(result.requestedScope, 'projex:read_write')
    assert.equal(result.tokenScope, 'projex:read_write')
    assert.equal(result.projex.ok, true)
    assert.equal(result.projex.status, 200)
    assert.equal(result.projex.errorCode, '')
    assert.equal(result.codeup.ok, false)
    assert.equal(result.codeup.status, 403)
    assert.equal(result.codeup.errorCode, 'Forbidden')
    assert.match(result.codeup.error, /scope 未授予 Codeup 权限/)

    const output = logs.join('\n')
    assert.match(output, /projex:read_write/)
    assert.doesNotMatch(output, /oat-mock-access/)
    assert.doesNotMatch(output, /ort-mock-refresh/)
  } finally {
    await mock.close()
  }
})

test('--json 只输出一个可解析的对照结果且不泄漏令牌', async () => {
  const mock = await startMockYunxiao({
    requiredScope: 'projex:read_write',
    denyCodeupScope: 'projex:read_write',
  })
  let stdout = ''
  let stderr = ''
  try {
    const exitCode = await runCli([
      '--scope', 'projex:read_write',
      '--base-url', mock.base,
      '--org-id', 'org-1',
      '--timeout', '5',
      '--json',
    ], {
      stdout: { write: (chunk) => { stdout += chunk } },
      stderr: { write: (chunk) => { stderr += chunk } },
      openBrowser: async (authorizeUrl) => {
        const authorizeResponse = await fetch(authorizeUrl, { redirect: 'manual' })
        assert.equal(authorizeResponse.status, 302)
        const callbackResponse = await fetch(authorizeResponse.headers.get('location'))
        assert.equal(callbackResponse.status, 200)
        return true
      },
    })

    assert.equal(exitCode, 1)
    assert.equal(stderr, '')
    assert.equal(stdout.trim().split('\n').length, 1)
    const result = JSON.parse(stdout)
    assert.equal(result.ok, false)
    assert.equal(result.requestedScope, 'projex:read_write')
    assert.equal(result.tokenScope, 'projex:read_write')
    assert.equal(result.projex.status, 200)
    assert.equal(result.codeup.status, 403)
    assert.equal(result.codeup.errorCode, 'Forbidden')
    assert.equal('samples' in result.projex, false)
    assert.equal('samples' in result.codeup, false)
    assert.deepEqual(result.organization, { id: 'org-1' })
    assert.doesNotMatch(stdout, /示例项目|示例组织|example-repo/)
    assert.doesNotMatch(stdout, /oat-mock-access|ort-mock-refresh/)
  } finally {
    await mock.close()
  }
})

test('--json 在 scope 拒绝鉴权时保留 HTTP 状态与错误码', async () => {
  const mock = await startMockYunxiao({
    requiredScope: 'projex:read_write',
    denyAllScope: 'projex:read_write',
  })
  let stdout = ''
  let stderr = ''
  try {
    const exitCode = await runCli([
      '--scope', 'projex:read_write',
      '--base-url', mock.base,
      '--org-id', 'org-1',
      '--timeout', '5',
      '--json',
    ], {
      stdout: { write: (chunk) => { stdout += chunk } },
      stderr: { write: (chunk) => { stderr += chunk } },
      openBrowser: async (authorizeUrl) => {
        const authorizeResponse = await fetch(authorizeUrl, { redirect: 'manual' })
        assert.equal(authorizeResponse.status, 302)
        const callbackResponse = await fetch(authorizeResponse.headers.get('location'))
        assert.equal(callbackResponse.status, 200)
        return true
      },
    })

    assert.equal(exitCode, 1)
    assert.equal(stderr, '')
    const result = JSON.parse(stdout)
    assert.equal(result.ok, false)
    assert.equal(result.requestedScope, 'projex:read_write')
    assert.equal(result.errorStatus, 403)
    assert.equal(result.errorCode, 'Forbidden')
    assert.match(result.error, /Projex/)
    assert.match(result.error, /scope 未授予该接口权限/)
    assert.doesNotMatch(stdout, /oat-mock-access|ort-mock-refresh/)
  } finally {
    await mock.close()
  }
})
