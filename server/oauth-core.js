import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'

export const DEFAULT_BASE_URL = 'https://openapi-rdc.aliyuncs.com'
export const DEFAULT_CLIENT_NAME = 'DSH Yunxiao Taskboard'

const CALLBACK_PATH = '/callback'
const DEFAULT_CALLBACK_COPY = {
  serviceDescription: '这是云效账号授权的本地回调服务。',
  missingCodeMessage: '未完成授权，请回到 DSH 重试。',
  successMessage: '已经收到授权码，正在完成登录。请回到 DSH 查看连接状态，此页面可以关闭。',
}

export function normalizeBaseUrl(input = DEFAULT_BASE_URL) {
  let url
  try {
    url = new URL(String(input || '').trim())
  } catch {
    throw new Error(`无效的云效站点地址：${input}`)
  }
  if (url.username || url.password) throw new Error('云效站点地址不能包含用户名或密码')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) {
    throw new Error('云效站点地址必须是 HTTPS（本机回环地址用于测试时可以例外）')
  }
  return url.origin
}

function isLoopback(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]'
}

export function normalizeScope(value) {
  const scope = String(value ?? '').trim()
  if (/[\r\n]/.test(scope)) throw new Error('scope 不能包含换行')
  return scope
}

export function createPkce() {
  const verifier = randomBytes(64).toString('base64url')
  return {
    verifier,
    challenge: createHash('sha256').update(verifier).digest('base64url'),
    method: 'S256',
  }
}

function requireEndpoint(metadata, key) {
  let url
  try {
    url = new URL(metadata?.[key])
  } catch {
    throw new Error(`OAuth 元数据缺少有效的 ${key}`)
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) {
    throw new Error(`${key} 必须是 HTTPS 地址`)
  }
  return url.toString()
}

export function buildAuthorizeUrl(metadata, { clientId, redirectUri, state, codeChallenge, scope = '' }) {
  const url = new URL(requireEndpoint(metadata, 'authorization_endpoint'))
  const params = {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  }
  const requestedScope = normalizeScope(scope)
  if (requestedScope) params.scope = requestedScope
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  return url.toString()
}

export async function readResponse(response) {
  const text = await response.text().catch(() => '')
  let json = null
  if (text) {
    try {
      json = JSON.parse(text)
    } catch {}
  }
  return { ok: response.ok, status: response.status, json, text, headers: response.headers }
}

export function responseError(response) {
  const json = response?.json
  if (json && typeof json === 'object') {
    const value = json.error_description || json.errorMessage || json.message || json.error
    if (typeof value === 'string' && value) return value
  }
  const text = typeof response?.text === 'string' ? response.text.replace(/\s+/g, ' ').trim() : ''
  return text ? text.slice(0, 300) : `HTTP ${response?.status ?? '未知状态'}`
}

export function responseErrorCode(response) {
  const json = response?.json
  if (!json || typeof json !== 'object' || Array.isArray(json)) return ''
  const value = json.errorCode ?? json.error ?? json.code
  return typeof value === 'string' ? value : ''
}

function oauthRequestError(label, response) {
  const error = new Error(`${label}（HTTP ${response.status}）：${responseError(response)}`)
  error.status = response.status
  error.oauthError = responseErrorCode(response)
  return error
}

function asJsonObject(response, label) {
  if (!response.json || typeof response.json !== 'object' || Array.isArray(response.json)) {
    throw new Error(`${label} 返回的不是 JSON 对象（HTTP ${response.status}）`)
  }
  return response.json
}

export async function discoverMetadata(baseUrl, fetchImpl = fetch) {
  const metadataUrl = new URL('/.well-known/oauth-authorization-server', normalizeBaseUrl(baseUrl))
  const response = await readResponse(await fetchImpl(metadataUrl, { headers: { accept: 'application/json' } }))
  if (!response.ok) throw oauthRequestError('OAuth 元数据发现失败', response)
  const metadata = asJsonObject(response, 'OAuth 元数据')
  const result = {
    ...metadata,
    authorization_endpoint: requireEndpoint(metadata, 'authorization_endpoint'),
    token_endpoint: requireEndpoint(metadata, 'token_endpoint'),
    registration_endpoint: requireEndpoint(metadata, 'registration_endpoint'),
  }
  if (result.issuer) {
    let issuer
    try {
      issuer = new URL(result.issuer)
    } catch {
      throw new Error('OAuth 元数据的 issuer 无效')
    }
    if (issuer.origin !== normalizeBaseUrl(baseUrl)) {
      throw new Error(`OAuth issuer 与站点不一致：${issuer.origin} != ${normalizeBaseUrl(baseUrl)}`)
    }
  }
  return result
}

export async function registerClient({
  metadata,
  redirectUri,
  fetchImpl = fetch,
  clientName = DEFAULT_CLIENT_NAME,
}) {
  const payload = {
    client_name: clientName,
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }
  const response = await readResponse(await fetchImpl(metadata.registration_endpoint, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }))
  if (!response.ok) throw oauthRequestError('动态客户端注册失败', response)
  const json = asJsonObject(response, '动态客户端注册')
  if (typeof json.client_id !== 'string' || !json.client_id) {
    throw new Error('动态客户端注册未返回 client_id')
  }
  return {
    clientId: json.client_id,
    tokenEndpointAuthMethod: json.token_endpoint_auth_method || 'none',
  }
}

export async function exchangeCode({
  metadata,
  clientId,
  redirectUri,
  code,
  codeVerifier,
  fetchImpl = fetch,
}) {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: codeVerifier,
  })
  const response = await readResponse(await fetchImpl(metadata.token_endpoint, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: form,
  }))
  if (!response.ok) throw oauthRequestError('授权码换令牌失败', response)
  const json = asJsonObject(response, '令牌端点')
  if (typeof json.access_token !== 'string' || !json.access_token) {
    throw new Error('令牌端点未返回 access_token')
  }
  return json
}

export async function refreshAccessToken({ metadata, clientId, refreshToken, fetchImpl = fetch }) {
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
  })
  const response = await readResponse(await fetchImpl(metadata.token_endpoint, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: form,
  }))
  if (!response.ok) throw oauthRequestError('刷新云效授权失败', response)
  const json = asJsonObject(response, '令牌端点')
  if (typeof json.access_token !== 'string' || !json.access_token) {
    throw new Error('令牌端点未返回 access_token')
  }
  return json
}

function stateMatches(actual, expected) {
  const left = Buffer.from(actual)
  const right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char])
}

function htmlPage(res, status, title, message) {
  const body = [
    '<!doctype html>',
    '<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    '<style>body{font:16px/1.7 system-ui,sans-serif;max-width:640px;margin:12vh auto;padding:0 24px;color:#1f2328}',
    'h1{font-size:22px}p{color:#59636e}</style></head><body>',
    `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body></html>`,
  ].join('')
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'close',
  })
  res.end(body)
}

export function startCallbackServer({ state, timeoutMs = 300_000, copy = {} }) {
  const text = { ...DEFAULT_CALLBACK_COPY, ...copy }
  let finished = false
  let timer = null
  let closed = false
  let server = null
  let settle
  const codePromise = new Promise((resolve, reject) => { settle = { resolve, reject } })
  // 页面可能在任何时刻失败；先挂处理器，避免启动阶段出现 unhandledRejection。
  codePromise.catch(() => {})

  function close({ force = false } = {}) {
    if (closed) return
    closed = true
    if (timer) clearTimeout(timer)
    if (server) {
      server.close()
      if (force) server.closeAllConnections?.()
    }
  }

  function finish(action) {
    if (finished) return
    finished = true
    action()
  }

  function rejectAndClose(message) {
    finish(() => settle.reject(new Error(message)))
    close({ force: true })
  }

  function cancel(reason = '授权已取消') {
    rejectAndClose(reason)
  }

  server = createServer((req, res) => {
    let url
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1')
    } catch {
      htmlPage(res, 400, '请求无效', '回调地址无法解析。')
      return
    }
    if (url.pathname !== CALLBACK_PATH) {
      htmlPage(res, 404, '页面不存在', text.serviceDescription)
      return
    }
    if (req.method !== 'GET') {
      htmlPage(res, 405, '请求方式不支持', '回调只接受 GET 请求。')
      return
    }
    if (!stateMatches(url.searchParams.get('state') ?? '', state)) {
      htmlPage(res, 400, '状态校验失败', '这不是本次授权发起的回调，已忽略。')
      return
    }
    if (finished) {
      htmlPage(res, 400, '回调已处理', '本次授权回调已经处理过，可以直接关闭此页面。')
      return
    }
    const error = url.searchParams.get('error')
    if (error) {
      const description = url.searchParams.get('error_description') || ''
      htmlPage(res, 400, '授权未完成', `云效返回：${error}${description ? ` - ${description}` : ''}`)
      finish(() => settle.reject(new Error(`浏览器授权失败：${error}${description ? ` - ${description}` : ''}`)))
      return
    }
    const code = url.searchParams.get('code')
    if (!code) {
      htmlPage(res, 400, '授权回调缺少 code', text.missingCodeMessage)
      finish(() => settle.reject(new Error('授权回调缺少 code')))
      return
    }
    htmlPage(res, 200, '授权回调成功', text.successMessage)
    finish(() => settle.resolve(code))
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      const address = server.address()
      const redirectUri = `http://127.0.0.1:${address.port}${CALLBACK_PATH}`
      timer = setTimeout(() => {
        rejectAndClose(`等待浏览器授权超时（${Math.round(timeoutMs / 1000)} 秒）`)
      }, timeoutMs)
      resolve({ redirectUri, codePromise, close, cancel })
    })
  }).catch((error) => {
    server?.close()
    throw new Error(`启动本地 OAuth 回调服务失败：${error.message}`)
  })
}

export function openInBrowser(url) {
  return new Promise((resolve) => {
    let command = 'xdg-open'
    let args = [url]
    if (process.platform === 'darwin') {
      command = 'open'
    } else if (process.platform === 'win32') {
      command = 'cmd'
      args = ['/c', 'start', '', url]
    }
    let child
    try {
      child = spawn(command, args, { stdio: 'ignore', detached: true })
    } catch {
      resolve(false)
      return
    }
    child.once('error', () => resolve(false))
    child.once('spawn', () => {
      child.unref()
      resolve(true)
    })
  })
}
