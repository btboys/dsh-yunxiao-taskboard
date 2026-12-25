import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { startMockOAuthServer } from '../test-fixtures/oauth-mock.mjs'

import {
  buildAuthorizeUrl,
  createOAuthManager,
  createPkce,
} from '../server/oauth.js'
import { createClient, listOrganizations } from '../server/yunxiao.js'

const KEY = 'dsh-yunxiao-taskboard/oauth'

function startMockYunxiao(options = {}) {
  return startMockOAuthServer(options)
}

async function waitFor(check, { timeout = 3000, interval = 10 } = {}) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
  throw new Error('等待测试条件超时')
}

function createCredentialStore(initialPayload) {
  let record = initialPayload
    ? { kind: 'grant', payload: structuredClone(initialPayload) }
    : undefined
  return {
    async readRecord() {
      return record ? structuredClone(record) : undefined
    },
    async modifyRecord(_key, mutate) {
      const next = await mutate(record ? structuredClone(record) : undefined)
      if (next !== undefined) record = structuredClone(next)
      return record ? structuredClone(record) : undefined
    },
    async deleteRecord() {
      record = undefined
    },
    get record() {
      return record
    },
  }
}

function createGatedCredentialStore(initialPayload) {
  const store = createCredentialStore(initialPayload)
  let releaseGate
  let released = false
  const gate = new Promise((resolve) => { releaseGate = resolve })
  return {
    readRecord(key) {
      const read = store.readRecord(key)
      return released ? read : gate.then(() => read)
    },
    modifyRecord: store.modifyRecord,
    deleteRecord: store.deleteRecord,
    get record() {
      return store.record
    },
    release() {
      released = true
      releaseGate()
    },
  }
}

function makeGrant(baseUrl, overrides = {}) {
  return {
    version: 1,
    baseUrl,
    clientId: 'client-1',
    accessToken: 'oat-old',
    refreshToken: 'ort-old',
    tokenType: 'Bearer',
    scope: 'old-scope',
    obtainedAt: 1_000_000,
    expiresAt: 4_600_000,
    ...overrides,
  }
}

function createManager({ credentials, fetchImpl = fetch, openBrowser, now = () => 1_000_000, timeoutMs = 3000 } = {}) {
  return createOAuthManager({
    credentials,
    key: KEY,
    fetchImpl,
    openBrowser: openBrowser || (async () => true),
    now,
    timeoutMs,
  })
}

test('授权 URL 使用 S256 PKCE、state 和动态注册的回调地址', () => {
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
  assert.equal(authorizeUrl.searchParams.has('scope'), false)
})

test('完整登录：DCR、浏览器回调换 token、凭据存储、脱敏状态与退出', async () => {
  const mock = await startMockYunxiao()
  const credentials = createCredentialStore()
  const clock = { now: 1_000_000 }
  const opened = []
  const manager = createManager({
    credentials,
    fetchImpl: fetch,
    now: () => clock.now,
    openBrowser: async (authorizeUrl) => {
      opened.push(authorizeUrl)
      const authorizeResponse = await fetch(authorizeUrl, { redirect: 'manual' })
      assert.equal(authorizeResponse.status, 302)
      assert.equal(authorizeResponse.headers.get('location'), mock.state.registration.redirect_uris[0] + `?code=mock-code&state=${new URL(authorizeUrl).searchParams.get('state')}`)
      const callbackResponse = await fetch(authorizeResponse.headers.get('location'))
      assert.equal(callbackResponse.status, 200)
      assert.match(await callbackResponse.text(), /授权/)
      return true
    },
  })
  try {
    const started = await manager.startLogin({ baseUrl: mock.base })
    assert.equal(started.opened, true)
    assert.equal(opened.length, 1)
    assert.equal(opened[0], started.authorizeUrl)
    assert.equal(new URL(started.authorizeUrl).origin, mock.base)

    const status = await waitFor(async () => {
      const current = await manager.status({ baseUrl: mock.base, patToken: '' })
      return current.connected ? current : null
    })
    assert.equal(status.connected, true)
    assert.equal(status.usable, true)
    assert.equal(status.activeMethod, 'oauth')
    assert.equal(status.baseUrl, mock.base)
    assert.equal(status.scope, 'mock-scope')
    assert.equal(status.hasRefreshToken, true)
    assert.equal(status.expiresAt, clock.now + 3_600_000)
    assert.equal(status.pending, null)
    assert.doesNotMatch(JSON.stringify(status), /oat-login|ort-login|mock-client-id/)

    assert.equal(credentials.record.kind, 'grant')
    assert.equal(credentials.record.payload.accessToken, 'oat-login')
    assert.equal(credentials.record.payload.refreshToken, 'ort-login')
    assert.equal(credentials.record.payload.baseUrl, mock.base)
    assert.equal(await manager.getAccessToken({ baseUrl: mock.base }), 'oat-login')
    assert.equal(mock.calls.register, 1)
    assert.equal(mock.calls.token, 1)
    assert.equal(mock.calls.refresh, 0)

    await manager.logout()
    assert.equal(credentials.record, undefined)
    const afterLogout = await manager.status({ baseUrl: mock.base, patToken: 'pat' })
    assert.equal(afterLogout.connected, false)
    assert.equal(afterLogout.activeMethod, 'pat')
  } finally {
    manager.dispose()
    await mock.close()
  }
})

test('回调拒绝错误 state，正确 state 仍可继续授权', async () => {
  const mock = await startMockYunxiao()
  const credentials = createCredentialStore()
  const manager = createManager({ credentials })
  try {
    const started = await manager.startLogin({ baseUrl: mock.base })
    const authorizeUrl = new URL(started.authorizeUrl)
    const authorizeResponse = await fetch(started.authorizeUrl, { redirect: 'manual' })
    assert.equal(authorizeResponse.status, 302)
    const redirectLocation = new URL(authorizeResponse.headers.get('location'))
    const wrongLocation = new URL(redirectLocation)
    wrongLocation.searchParams.set('state', 'wrong-state')

    const bad = await fetch(wrongLocation)
    assert.equal(bad.status, 400)
    assert.match(await bad.text(), /状态校验失败/)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal((await manager.status({ baseUrl: mock.base })).connected, false)
    assert.ok((await manager.status({ baseUrl: mock.base })).pending)
    assert.equal(authorizeUrl.searchParams.has('scope'), false)

    const good = await fetch(redirectLocation)
    assert.equal(good.status, 200)
    await waitFor(async () => (await manager.status({ baseUrl: mock.base })).connected)
    assert.equal(mock.calls.token, 1)
  } finally {
    manager.dispose()
    await mock.close()
  }
})

test('过期访问令牌会预先刷新，轮换 refresh_token 并保存新 scope 与过期时间', async () => {
  const mock = await startMockYunxiao({
    validAccessTokens: [],
    refreshResponses: [{
      access_token: 'oat-new',
      token_type: 'Bearer',
      expires_in: 7200,
      refresh_token: 'ort-new',
      scope: 'new-scope',
    }],
  })
  const credentials = createCredentialStore(makeGrant(mock.base, {
    expiresAt: 1_000_000 + 10_000,
  }))
  const manager = createManager({ credentials })
  try {
    assert.equal(await manager.getAccessToken({ baseUrl: mock.base }), 'oat-new')
    assert.equal(mock.calls.refresh, 1)
    assert.deepEqual(mock.calls.refreshForms[0], {
      grant_type: 'refresh_token',
      refresh_token: 'ort-old',
      client_id: 'client-1',
    })
    assert.equal(credentials.record.payload.accessToken, 'oat-new')
    assert.equal(credentials.record.payload.refreshToken, 'ort-new')
    assert.equal(credentials.record.payload.scope, 'new-scope')
    assert.equal(credentials.record.payload.expiresAt, 1_000_000 + 7_200_000)

    assert.equal(await manager.getAccessToken({ baseUrl: mock.base }), 'oat-new')
    assert.equal(mock.calls.refresh, 1)
  } finally {
    manager.dispose()
    await mock.close()
  }
})

test('刷新响应未返回新 refresh_token 时保留旧值', async () => {
  const mock = await startMockYunxiao({
    refreshResponses: [{ access_token: 'oat-new', token_type: 'Bearer', expires_in: 3600 }],
  })
  const credentials = createCredentialStore(makeGrant(mock.base, { expiresAt: 1_000_000 - 1 }))
  const manager = createManager({ credentials })
  try {
    assert.equal(await manager.getAccessToken({ baseUrl: mock.base }), 'oat-new')
    assert.equal(credentials.record.payload.refreshToken, 'ort-old')
    assert.equal(credentials.record.payload.scope, 'old-scope')
  } finally {
    manager.dispose()
    await mock.close()
  }
})

test('刷新令牌过期但访问令牌仍在有效期时继续使用访问令牌', async () => {
  const mock = await startMockYunxiao()
  const credentials = createCredentialStore(makeGrant(mock.base, {
    expiresAt: 1_000_000 + 100_000,
    refreshExpiresAt: 1_000_000 - 1,
  }))
  const manager = createManager({ credentials })
  try {
    assert.equal(await manager.getAccessToken({ baseUrl: mock.base }), 'oat-old')
    assert.equal(mock.calls.refresh, 0)
    const status = await manager.status({ baseUrl: mock.base })
    assert.equal(status.usable, true)
    assert.equal(status.needsReauth, false)
    assert.equal(status.hasRefreshToken, true)
    assert.equal(status.activeMethod, 'oauth')
  } finally {
    manager.dispose()
    await mock.close()
  }
})

test('并发刷新只发一次请求，401 后所有请求都切到新令牌', async () => {
  const mock = await startMockYunxiao({
    refreshDelayMs: 40,
    refreshResponses: [{
      access_token: 'oat-new',
      token_type: 'Bearer',
      expires_in: 3600,
      refresh_token: 'ort-new',
      scope: 'mock-scope',
    }],
  })
  const credentials = createCredentialStore(makeGrant(mock.base))
  const clock = { now: 1_000_000 }
  const manager = createManager({ credentials, now: () => clock.now })
  try {
    const client = createClient({
      organizationId: 'org-1',
      baseUrl: mock.base,
    }, {
      env: {},
      fetch,
      oauth: manager,
    })
    const results = await Promise.all(Array.from({ length: 4 }, () => client.projects()))
    assert.equal(results.length, 4)
    for (const projects of results) assert.deepEqual(projects, [{ id: 'proj-1', name: '示例项目', code: 'P1' }])
    assert.equal(mock.calls.refresh, 1)
    assert.ok(mock.calls.api >= 4)
    assert.equal(credentials.record.payload.accessToken, 'oat-new')
    assert.equal(credentials.record.payload.refreshToken, 'ort-new')
  } finally {
    manager.dispose()
    await mock.close()
  }
})

test('in-flight token reads are isolated by site', async () => {
  const baseA = 'https://a.example'
  const gated = createGatedCredentialStore(makeGrant(baseA))
  const manager = createManager({
    credentials: gated,
    fetchImpl: async () => { throw new Error('unexpected network request') },
  })
  try {
    const fromA = manager.getAccessToken({ baseUrl: baseA })
    const fromB = manager.getAccessToken({ baseUrl: 'https://b.example' })
    gated.release()
    assert.equal(await fromA, 'oat-old')
    assert.equal(await fromB, null)
  } finally {
    manager.dispose()
  }
})

test('401 force refresh does not join a normal in-flight token read', async () => {
  const baseUrl = 'https://a.example'
  const gated = createGatedCredentialStore(makeGrant(baseUrl))
  let refreshCalls = 0
  const fetchImpl = async (url, init = {}) => {
    const target = String(url)
    if (target === `${baseUrl}/.well-known/oauth-authorization-server`) {
      return new Response(JSON.stringify({
        issuer: baseUrl,
        authorization_endpoint: `${baseUrl}/authorize`,
        token_endpoint: `${baseUrl}/token`,
        registration_endpoint: `${baseUrl}/register`,
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (target === `${baseUrl}/token` && init.method === 'POST') {
      refreshCalls += 1
      return new Response(JSON.stringify({
        access_token: 'oat-new', token_type: 'Bearer', expires_in: 3600, refresh_token: 'ort-new',
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error(`unexpected request ${target}`)
  }
  const manager = createManager({ credentials: gated, fetchImpl })
  try {
    const normal = manager.getAccessToken({ baseUrl })
    const forced = manager.getAccessToken({ baseUrl, forceRefresh: true, failedToken: 'oat-old' })
    gated.release()
    assert.equal(await normal, 'oat-old')
    assert.equal(await forced, 'oat-new')
    assert.equal(refreshCalls, 1)
    assert.equal(gated.record.payload.accessToken, 'oat-new')
  } finally {
    manager.dispose()
  }
})

test('刷新失败为 invalid_grant 时删除失效授权并回退 PAT，不重复刷新', async () => {
  const mock = await startMockYunxiao({
    patToken: 'pat-token',
    refreshFailure: {
      status: 400,
      body: { error: 'invalid_grant', error_description: 'refresh token expired' },
    },
  })
  const credentials = createCredentialStore(makeGrant(mock.base, { expiresAt: 1_000_000 - 1 }))
  const manager = createManager({ credentials })
  try {
    const client = createClient({
      token: 'pat-token',
      organizationId: 'org-1',
      baseUrl: mock.base,
    }, {
      env: {},
      fetch,
      oauth: manager,
    })
    const projects = await client.projects()
    assert.deepEqual(projects, [{ id: 'proj-1', name: '示例项目', code: 'P1' }])
    assert.equal(credentials.record, undefined)
    assert.equal(mock.calls.refresh, 1)
    assert.equal(mock.calls.api, 1)
    assert.equal(mock.calls.apiHeaders[0]['x-yunxiao-token'], 'pat-token')
    assert.equal(mock.calls.apiHeaders[0].authorization, undefined)
    const status = await manager.status({ baseUrl: mock.base, patToken: 'pat-token' })
    assert.equal(status.connected, false)
    assert.equal(status.activeMethod, 'pat')
    assert.match(status.lastError, /invalid_grant|刷新云效授权失败/)
  } finally {
    manager.dispose()
    await mock.close()
  }
})

test('刷新临时失败且无 PAT 时报错但不删除授权记录', async () => {
  const mock = await startMockYunxiao({
    refreshFailure: { status: 503, body: { error: 'temporarily_unavailable', error_description: '稍后重试' } },
  })
  const credentials = createCredentialStore(makeGrant(mock.base, { expiresAt: 1_000_000 - 1 }))
  const manager = createManager({ credentials })
  try {
    const client = createClient({ organizationId: 'org-1', baseUrl: mock.base }, {
      env: {},
      fetch,
      oauth: manager,
    })
    await assert.rejects(client.projects(), /刷新云效授权失败|HTTP 503|稍后重试/)
    assert.ok(credentials.record)
    assert.equal(credentials.record.payload.refreshToken, 'ort-old')
    assert.equal(mock.calls.refresh, 1)
    assert.equal(mock.calls.api, 0)
  } finally {
    manager.dispose()
    await mock.close()
  }
})

test('组织列表也使用 OAuth Bearer，并能主动刷新过期令牌', async () => {
  const mock = await startMockYunxiao({
    refreshResponses: [{ access_token: 'oat-new', token_type: 'Bearer', expires_in: 3600 }],
  })
  const credentials = createCredentialStore(makeGrant(mock.base, { expiresAt: 1_000_000 - 1 }))
  const manager = createManager({ credentials })
  try {
    const organizations = await listOrganizations({ baseUrl: mock.base }, {
      env: {},
      fetch,
      oauth: manager,
    })
    assert.deepEqual(organizations, [{ id: 'org-1', name: '示例组织' }])
    assert.equal(mock.calls.refresh, 1)
    assert.equal(mock.calls.apiHeaders.at(-1).authorization, 'Bearer oat-new')
    assert.equal(mock.calls.apiHeaders.at(-1)['x-yunxiao-token'], undefined)
  } finally {
    manager.dispose()
    await mock.close()
  }
})

test('已保存的其他站点授权不会被发送到当前站点', async () => {
  const mock = await startMockYunxiao()
  const credentials = createCredentialStore(makeGrant('https://other.example'))
  const manager = createManager({ credentials })
  try {
    assert.equal(await manager.getAccessToken({ baseUrl: mock.base }), null)
    const status = await manager.status({ baseUrl: mock.base, patToken: '' })
    assert.equal(status.connected, true)
    assert.equal(status.usable, false)
    assert.equal(status.activeMethod, 'none')
    assert.equal(mock.calls.metadata, 0)
    assert.equal(mock.calls.api, 0)
  } finally {
    manager.dispose()
    await mock.close()
  }
})

test('等待授权超时后清理 pending 并记录错误', async () => {
  const mock = await startMockYunxiao()
  const credentials = createCredentialStore()
  const manager = createManager({ credentials, timeoutMs: 30 })
  try {
    await manager.startLogin({ baseUrl: mock.base })
    const status = await waitFor(async () => {
      const current = await manager.status({ baseUrl: mock.base })
      return current.pending === null ? current : null
    })
    assert.equal(status.connected, false)
    assert.match(status.lastError, /超时/)
  } finally {
    manager.dispose()
    await mock.close()
  }
})

test('凭据服务延迟就绪时按调用时解析，不影响后续登录与读取', async () => {
  const credentials = createCredentialStore(makeGrant('https://openapi-rdc.aliyuncs.com'))
  let service = null
  const manager = createManager({ credentials: () => service })
  try {
    const before = await manager.status({ baseUrl: 'https://openapi-rdc.aliyuncs.com' })
    assert.equal(before.credentialsAvailable, false)
    assert.equal(before.connected, false)
    await assert.rejects(
      manager.startLogin({ baseUrl: 'https://openapi-rdc.aliyuncs.com' }),
      /没有可用的凭据存储/,
    )
    service = credentials
    const after = await manager.status({ baseUrl: 'https://openapi-rdc.aliyuncs.com' })
    assert.equal(after.credentialsAvailable, true)
    assert.equal(after.connected, true)
    assert.equal(await manager.getAccessToken({ baseUrl: 'https://openapi-rdc.aliyuncs.com' }), 'oat-old')
  } finally {
    manager.dispose()
  }
})
