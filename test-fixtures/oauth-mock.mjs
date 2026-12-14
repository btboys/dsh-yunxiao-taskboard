import { createHash } from 'node:crypto'
import { createServer } from 'node:http'

export function sendJson(res, status, payload, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers })
  res.end(JSON.stringify(payload))
}

export async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

export async function startMockOAuthServer(options = {}) {
  const probe = options.profile === 'probe'
  const clientId = options.clientId || 'mock-client-id'
  const calls = {
    metadata: 0,
    register: 0,
    authorize: 0,
    token: 0,
    refresh: 0,
    api: 0,
    organizations: 0,
    projex: 0,
    codeup: 0,
    refreshForms: [],
    apiHeaders: [],
  }
  const state = {
    base: '',
    registration: null,
    challenge: '',
    expectedState: '',
    grantedScope: probe ? 'mock' : '',
    validAccess: new Set(options.validAccessTokens || []),
    patToken: options.patToken || '',
    xToken: options.xToken || (probe ? 'oat-mock-access' : ''),
    acceptBearerApis: options.acceptBearerApis ?? !probe,
    loginResponse: options.loginResponse || (probe
      ? {
          access_token: 'oat-mock-access', token_type: 'Bearer', expires_in: 86400,
          refresh_token: 'ort-mock-refresh',
        }
      : {
          access_token: 'oat-login', token_type: 'Bearer', expires_in: 3600,
          refresh_token: 'ort-login', scope: 'mock-scope',
        }),
    refreshResponses: [...(options.refreshResponses || [])],
    refreshFailure: options.refreshFailure || null,
    refreshDelayMs: options.refreshDelayMs || 0,
    refreshCount: 0,
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (req.method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server') {
        calls.metadata += 1
        return sendJson(res, 200, {
          issuer: state.base,
          authorization_endpoint: `${state.base}/authorize`,
          token_endpoint: `${state.base}/token`,
          registration_endpoint: `${state.base}/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        })
      }
      if (req.method === 'POST' && url.pathname === '/register') {
        calls.register += 1
        state.registration = JSON.parse(await readBody(req))
        if (!state.registration.redirect_uris?.[0]
          || !state.registration.grant_types?.includes('authorization_code')
          || !state.registration.grant_types?.includes('refresh_token')
          || state.registration.token_endpoint_auth_method !== 'none') {
          return sendJson(res, 400, { error: 'invalid_client_metadata' })
        }
        return sendJson(res, 201, {
          client_id: clientId,
          redirect_uris: state.registration.redirect_uris,
          grant_types: state.registration.grant_types,
          response_types: state.registration.response_types,
          token_endpoint_auth_method: 'none',
        })
      }
      if (req.method === 'GET' && url.pathname === '/authorize') {
        calls.authorize += 1
        const redirectUri = url.searchParams.get('redirect_uri')
        if (url.searchParams.get('response_type') !== 'code'
          || url.searchParams.get('client_id') !== clientId
          || redirectUri !== state.registration?.redirect_uris?.[0]
          || url.searchParams.get('code_challenge_method') !== 'S256'
          || !url.searchParams.get('code_challenge')
          || !url.searchParams.get('state')) {
          return sendJson(res, 400, { error: 'invalid_request' })
        }
        state.challenge = url.searchParams.get('code_challenge')
        state.expectedState = url.searchParams.get('state')
        const requestedScope = url.searchParams.get('scope') || ''
        if (options.requiredScope && requestedScope !== options.requiredScope) {
          return sendJson(res, 400, { error: 'invalid_scope', error_description: 'scope 与测试预期不一致' })
        }
        state.grantedScope = requestedScope || (probe ? 'mock' : '')
        const location = new URL(redirectUri)
        location.searchParams.set('code', 'mock-code')
        location.searchParams.set('state', state.expectedState)
        res.writeHead(302, { location: location.toString() })
        res.end()
        return
      }
      if (req.method === 'POST' && url.pathname === '/token') {
        calls.token += 1
        const form = new URLSearchParams(await readBody(req))
        if (form.get('grant_type') === 'authorization_code') {
          const computed = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')
          if (form.get('code') !== 'mock-code'
            || form.get('client_id') !== clientId
            || form.get('redirect_uri') !== state.registration?.redirect_uris?.[0]
            || computed !== state.challenge) {
            return sendJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE 或授权码校验失败' })
          }
          if (req.headers.authorization) {
            return sendJson(res, 400, { error: 'invalid_client', error_description: '公共客户端不应发送 Authorization' })
          }
          if (state.loginResponse.access_token) state.validAccess.add(state.loginResponse.access_token)
          const response = { ...state.loginResponse }
          if (probe) response.scope = state.grantedScope
          return sendJson(res, 200, response)
        }
        if (form.get('grant_type') === 'refresh_token') {
          calls.refresh += 1
          calls.refreshForms.push(Object.fromEntries(form.entries()))
          if (state.refreshDelayMs) await new Promise((resolve) => setTimeout(resolve, state.refreshDelayMs))
          if (state.refreshFailure) {
            return sendJson(res, state.refreshFailure.status ?? 400, state.refreshFailure.body ?? { error: 'invalid_grant' })
          }
          state.refreshCount += 1
          const response = state.refreshResponses.length
            ? state.refreshResponses.shift()
            : {
                access_token: `oat-refreshed-${state.refreshCount}`,
                token_type: 'Bearer',
                expires_in: 3600,
                refresh_token: `ort-refreshed-${state.refreshCount}`,
                scope: 'mock-scope',
              }
          if (response.access_token) state.validAccess.add(response.access_token)
          return sendJson(res, 200, response)
        }
        return sendJson(res, 400, { error: 'unsupported_grant_type' })
      }

      const isApi = url.pathname.startsWith('/oapi/')
      if (!isApi) {
        if (req.method === 'POST') await readBody(req)
        return sendJson(res, 404, { error: 'not_found', error_description: `${req.method} ${url.pathname}` })
      }
      calls.api += 1
      calls.apiHeaders.push({ ...req.headers })
      const rawBody = req.method === 'POST' ? await readBody(req) : ''
      const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')
      const bearerAuthorized = state.acceptBearerApis
        && Boolean(req.headers.authorization)
        && state.validAccess.has(bearer)
      const xToken = req.headers['x-yunxiao-token']
      const xAuthorized = Boolean(xToken)
        && (xToken === state.xToken || (state.patToken && xToken === state.patToken))
      const authorized = bearerAuthorized || xAuthorized
      const forbidden = (scope) => Boolean(scope && state.grantedScope === scope)

      if (req.method === 'GET' && url.pathname === '/oapi/v1/platform/organizations') {
        calls.organizations += 1
        if (!authorized) return sendJson(res, 401, { errorCode: 'InvalidToken', errorMessage: 'Invalid token.' })
        if (forbidden(options.denyAllScope)) return sendJson(res, 403, { errorCode: 'Forbidden', errorMessage: 'scope 未授予该接口权限' })
        return sendJson(res, 200, [{ id: 'org-1', name: '示例组织' }])
      }
      if (req.method === 'POST'
        && url.pathname === '/oapi/v1/projex/organizations/org-1/projects:search') {
        calls.projex += 1
        let body = {}
        try {
          body = JSON.parse(rawBody || '{}')
        } catch {}
        if (!authorized || (probe && body.perPage !== 5)) {
          return sendJson(res, 401, { errorMessage: 'Invalid token.' })
        }
        if (forbidden(options.denyAllScope)) return sendJson(res, 403, { errorCode: 'Forbidden', errorMessage: 'scope 未授予该接口权限' })
        return sendJson(res, 200, [{ id: 'proj-1', name: '示例项目', customCode: 'P1' }], { 'x-total': '1' })
      }
      if (req.method === 'GET' && url.pathname === '/oapi/v1/codeup/organizations/org-1/repositories') {
        calls.codeup += 1
        if (!authorized) return sendJson(res, 401, { errorMessage: 'Invalid token.' })
        if (forbidden(options.denyAllScope)) return sendJson(res, 403, { errorCode: 'Forbidden', errorMessage: 'scope 未授予该接口权限' })
        if (forbidden(options.denyCodeupScope)) return sendJson(res, 403, { errorCode: 'Forbidden', errorMessage: 'scope 未授予 Codeup 权限' })
        return sendJson(res, 200, [{ id: 7, name: 'example-repo', pathWithNamespace: 'team/example-repo' }], { 'x-total': '1' })
      }
      return sendJson(res, 404, { error: 'not_found', error_description: `${req.method} ${url.pathname}` })
    } catch (error) {
      return sendJson(res, 500, { error: 'mock_failure', error_description: error.message })
    }
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  state.base = `http://127.0.0.1:${server.address().port}`
  return {
    base: state.base,
    state,
    calls,
    close: () => {
      server.closeAllConnections?.()
      return new Promise((resolve) => server.close(resolve))
    },
  }
}
