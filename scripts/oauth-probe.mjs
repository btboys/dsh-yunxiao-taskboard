#!/usr/bin/env node
/**
 * 云效 OAuth 2.0 验证原型（不接入看板插件）
 *
 * DCR → 浏览器授权（PKCE）→ code 换 token → 调 Projex 和 Codeup 各一个接口。
 * 只使用 Node 内置模块；令牌只放内存，不落盘、不输出。
 */
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import {
  DEFAULT_BASE_URL,
  normalizeScope,
  normalizeBaseUrl,
  createPkce,
  buildAuthorizeUrl,
  discoverMetadata,
  registerClient,
  exchangeCode,
  readResponse,
  responseError,
  responseErrorCode,
  startCallbackServer as startCoreCallbackServer,
  openInBrowser,
} from '../server/oauth-core.js'

export {
  normalizeBaseUrl,
  createPkce,
  buildAuthorizeUrl,
  discoverMetadata,
  registerClient,
  exchangeCode,
  readResponse,
  responseError,
  responseErrorCode,
  openInBrowser,
}

const CLIENT_NAME = 'DSH Yunxiao OAuth Probe'
const PROBE_CALLBACK_COPY = {
  serviceDescription: '这是云效 OAuth 验证原型的本地回调服务。',
  missingCodeMessage: '未完成授权，请回到终端重试。',
  successMessage: '已经收到授权码，请回到终端查看探测结果。此页面可以关闭。',
}

export function startCallbackServer({ state, timeoutMs = 300_000 }) {
  return startCoreCallbackServer({ state, timeoutMs, copy: PROBE_CALLBACK_COPY })
}

const AUTH_METHODS = [
  { id: 'bearer', label: 'Authorization: Bearer', headers: (token) => ({ authorization: `Bearer ${token}` }) },
  { id: 'x-yunxiao-token', label: 'x-yunxiao-token', headers: (token) => ({ 'x-yunxiao-token': token }) },
]

function listFrom(json, keys) {
  if (Array.isArray(json)) return json
  if (json && typeof json === 'object') {
    for (const key of keys) {
      if (Array.isArray(json[key])) return json[key]
    }
  }
  return []
}

function labelOf(item) {
  if (!item || typeof item !== 'object') return ''
  return String(item.name || item.pathWithNamespace || item.subject || item.id || '')
}

async function requestJson(fetchImpl, url, init = {}) {
  const response = await readResponse(await fetchImpl(url, init))
  return response
}

async function tryAuthMethods({ fetchImpl, accessToken, url, init = {}, label }) {
  const failures = []
  let lastResponse = null
  for (const method of AUTH_METHODS) {
    const response = await requestJson(fetchImpl, url, {
      ...init,
      headers: { accept: 'application/json', ...(init.headers || {}), ...method.headers(accessToken) },
    })
    if (response.ok) return { method, response }
    lastResponse = response
    failures.push(`${method.label} → HTTP ${response.status} ${responseError(response)}`)
    if (response.status !== 401 && response.status !== 403) break
  }
  const error = new Error(`${label}没有可用的鉴权方式：${failures.join('；')}`)
  error.failures = failures
  if (lastResponse) {
    error.status = lastResponse.status
    error.errorCode = responseErrorCode(lastResponse)
  }
  throw error
}

function withAuth(method, accessToken, init = {}) {
  return {
    ...init,
    headers: { accept: 'application/json', ...(init.headers || {}), ...method.headers(accessToken) },
  }
}

export async function probeApis({ baseUrl, accessToken, orgId = '', fetchImpl = fetch, log = () => {} }) {
  const base = normalizeBaseUrl(baseUrl)
  let method = null
  let organizations = null
  let orgListError = ''

  try {
    const organizationUrl = `${base}/oapi/v1/platform/organizations`
    const result = await tryAuthMethods({ fetchImpl, accessToken, url: organizationUrl, label: '组织列表' })
    method = result.method
    organizations = listFrom(result.response.json, ['organizations'])
    log(`可用鉴权头：${method.label}`)
  } catch (error) {
    orgListError = error.message
    log(`组织列表暂不可用：${orgListError}`)
  }

  if (!orgId) {
    if (!organizations) throw new Error(`读取不到组织列表，无法选择组织；请用 --org-id 指定。原因：${orgListError}`)
    if (!organizations.length) throw new Error('当前授权账号没有可用组织')
    orgId = String(organizations[0].id)
    log(`使用组织：${labelOf(organizations[0])}（${orgId}）`)
  }
  if (!orgId) throw new Error('缺少组织 ID')

  const encodedOrg = encodeURIComponent(orgId)
  const projexPath = `/oapi/v1/projex/organizations/${encodedOrg}/projects:search`
  const projexInit = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ page: 1, perPage: 5 }),
  }
  let projexResponse
  if (method) {
    projexResponse = await requestJson(fetchImpl, `${base}${projexPath}`, withAuth(method, accessToken, projexInit))
  } else {
    // 组织列表读不到时，用实际要验证的 Projex 接口确认哪种鉴权头可用。
    try {
      const result = await tryAuthMethods({
        fetchImpl, accessToken, url: `${base}${projexPath}`, init: projexInit, label: 'Projex',
      })
      method = result.method
      projexResponse = result.response
      log(`可用鉴权头：${method.label}`)
    } catch (error) {
      const wrapped = new Error(`${error.message}。组织列表：${orgListError}`)
      wrapped.status = error.status
      wrapped.errorCode = error.errorCode
      wrapped.failures = error.failures
      throw wrapped
    }
  }

  const projects = listFrom(projexResponse.json, ['projects', 'data', 'items'])
  const projex = {
    ok: projexResponse.ok,
    status: projexResponse.status,
    errorCode: projexResponse.ok ? '' : responseErrorCode(projexResponse),
    count: projects.length,
    total: Number(projexResponse.headers?.get?.('x-total') || projects.length),
    samples: projects.slice(0, 3).map(labelOf).filter(Boolean),
    error: projexResponse.ok ? '' : responseError(projexResponse),
  }

  const codeupPath = `/oapi/v1/codeup/organizations/${encodedOrg}/repositories`
  const codeupResponse = await requestJson(
    fetchImpl,
    `${base}${codeupPath}`,
    withAuth(method, accessToken, { headers: { accept: 'application/json' } }),
  )
  const repositories = listFrom(codeupResponse.json, ['repositories', 'data', 'items'])
  const codeup = {
    ok: codeupResponse.ok,
    status: codeupResponse.status,
    errorCode: codeupResponse.ok ? '' : responseErrorCode(codeupResponse),
    count: repositories.length,
    total: Number(codeupResponse.headers?.get?.('x-total') || repositories.length),
    samples: repositories.slice(0, 3).map(labelOf).filter(Boolean),
    error: codeupResponse.ok ? '' : responseError(codeupResponse),
  }

  return {
    ok: projex.ok && codeup.ok,
    authScheme: method.label,
    organization: { id: orgId, name: organizations ? labelOf(organizations.find((item) => String(item.id) === orgId)) : '' },
    projex: { ...projex, path: projexPath },
    codeup: { ...codeup, path: codeupPath },
  }
}

export async function runOAuthProbe({
  baseUrl = DEFAULT_BASE_URL,
  orgId = '',
  scope = '',
  timeoutMs = 300_000,
  openBrowser = openInBrowser,
  fetchImpl = fetch,
  log = (...args) => console.log(...args),
} = {}) {
  const base = normalizeBaseUrl(baseUrl)
  const requestedScope = normalizeScope(scope)

  log('【1/5】发现 OAuth 元数据…')
  const metadata = await discoverMetadata(base, fetchImpl)
  log(`OK  issuer=${metadata.issuer || '(未返回)'}`)

  const state = randomBytes(32).toString('base64url')
  const pkce = createPkce()
  const callback = await startCallbackServer({ state, timeoutMs })
  let tokens = null
  try {
    log('【2/5】动态注册公共客户端（DCR）…')
    const { clientId } = await registerClient({
      metadata,
      redirectUri: callback.redirectUri,
      fetchImpl,
      clientName: CLIENT_NAME,
    })
    log(`OK  client_id=${clientId}`)

    const authorizeUrl = buildAuthorizeUrl(metadata, {
      clientId,
      redirectUri: callback.redirectUri,
      state,
      codeChallenge: pkce.challenge,
      scope: requestedScope,
    })
    log(`请求 scope：${requestedScope || '(未指定)'}`)
    log('【3/5】请在浏览器登录云效并确认授权…')
    if (!(await openBrowser(authorizeUrl))) {
      log('无法自动打开浏览器，请手动打开下面的地址：')
    }
    log(authorizeUrl)

    const code = await callback.codePromise
    callback.close()
    log('OK  收到授权码')

    log('【4/5】授权码换令牌…')
    tokens = await exchangeCode({
      metadata,
      clientId,
      redirectUri: callback.redirectUri,
      code,
      codeVerifier: pkce.verifier,
      fetchImpl,
    })
    const tokenScope = typeof tokens.scope === 'string' && tokens.scope.trim() ? tokens.scope.trim() : null
    log(`OK  token_type=${tokens.token_type || '(未返回)'} expires_in=${tokens.expires_in ?? '(未返回)'}`)
    log(`    token scope=${tokenScope ?? '(未返回)'}`)
    log(`    access_token 已获取（${tokens.access_token.length} 字符），refresh_token=${tokens.refresh_token ? '有' : '无'}`)
    log(`    令牌只保存在本进程内存，不落盘、不输出`)

    log('【5/5】用 OAuth 访问令牌调用 API…')
    const result = await probeApis({ baseUrl: base, accessToken: tokens.access_token, orgId, fetchImpl, log })
    const describe = (name, part) => {
      if (part.ok) {
        log(`OK  ${name}  HTTP ${part.status}  共 ${part.total} 个${part.samples.length ? `，示例：${part.samples.join('、')}` : ''}`)
      } else {
        log(`FAIL ${name}  HTTP ${part.status}  ${part.error}`)
      }
    }
    describe('Projex', result.projex)
    describe('Codeup', result.codeup)

    return {
      ok: result.ok,
      requestedScope: requestedScope || null,
      tokenScope,
      authScheme: result.authScheme,
      organization: result.organization,
      expiresIn: tokens.expires_in ?? null,
      hasRefreshToken: Boolean(tokens.refresh_token),
      projex: result.projex,
      codeup: result.codeup,
    }
  } finally {
    callback.close()
  }
}

export function parseArgs(argv) {
  const options = {
    baseUrl: process.env.YUNXIAO_OAUTH_BASE_URL || DEFAULT_BASE_URL,
    orgId: process.env.YUNXIAO_ORG_ID || '',
    scope: '',
    timeoutMs: 300_000,
    open: true,
    json: false,
    help: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--no-open') options.open = false
    else if (arg === '--json') options.json = true
    else if (arg === '--base-url' || arg === '--org-id' || arg === '--scope' || arg === '--timeout') {
      const value = argv[++index]
      if (!value || value.startsWith('--')) throw new Error(`${arg} 缺少值`)
      if (arg === '--base-url') options.baseUrl = value
      else if (arg === '--org-id') options.orgId = value
      else if (arg === '--scope') {
        const scope = normalizeScope(value)
        if (!scope) throw new Error('--scope 不能为空')
        options.scope = scope
      } else {
        const seconds = Number(value)
        if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('--timeout 必须是正数（秒）')
        options.timeoutMs = Math.round(seconds * 1000)
      }
    } else {
      throw new Error(`未知参数：${arg}`)
    }
  }
  return options
}

function usage() {
  return [
    '云效 OAuth 验证原型：DCR → 浏览器授权 → 换 token → Projex / Codeup 只读探测',
    '',
    '用法：',
    '  node scripts/oauth-probe.mjs [--org-id <组织ID>] [--scope <scope>] [--base-url <站点>] [--timeout <秒>] [--no-open] [--json]',
    '',
    '不传 --org-id 时会从账号可见组织中选择第一个。默认等待授权 300 秒，自动打开浏览器。',
    '--scope 会原样写入授权 URL 的 scope 参数，例如 --scope projex:read_write。',
    '--json 只在标准输出打印一个可对照的 JSON 结果，不输出进度日志或其他提示。',
    '令牌只在内存中，不落盘、不打印；脚本退出即失效（如需刷新需另行实现）。',
  ].join('\n')
}

function toProbeReport(result) {
  const summarizeApi = ({ samples, ...part }) => part
  return {
    ok: result.ok,
    requestedScope: result.requestedScope,
    tokenScope: result.tokenScope,
    authScheme: result.authScheme,
    organization: { id: result.organization.id },
    expiresIn: result.expiresIn,
    hasRefreshToken: result.hasRefreshToken,
    projex: summarizeApi(result.projex),
    codeup: summarizeApi(result.codeup),
  }
}

export async function runCli(argv, deps = {}) {
  const stdout = deps.stdout ?? process.stdout
  const stderr = deps.stderr ?? process.stderr
  const writeLine = (stream, text) => stream.write(`${text}\n`)
  const wantsJson = argv.includes('--json')
  let options
  try {
    options = parseArgs(argv)
    if (options.help) {
      writeLine(stdout, usage())
      return 0
    }
    const result = await runOAuthProbe({
      baseUrl: options.baseUrl,
      orgId: options.orgId,
      scope: options.scope,
      timeoutMs: options.timeoutMs,
      openBrowser: options.open ? (deps.openBrowser ?? openInBrowser) : async () => false,
      fetchImpl: deps.fetchImpl ?? fetch,
      log: options.json ? () => {} : (...args) => writeLine(stdout, args.join(' ')),
    })
    if (options.json) writeLine(stdout, JSON.stringify(toProbeReport(result)))
    if (!result.ok) {
      if (!options.json) writeLine(stderr, '\n验证未通过：Projex 或 Codeup 至少有一个接口失败。')
      return 1
    }
    if (!options.json) writeLine(stdout, '\n验证通过：DCR → 浏览器授权 → 换 token → Projex → Codeup 全链路成功。')
    return 0
  } catch (error) {
    if (options?.help) return 0
    if (options?.json || wantsJson) {
      writeLine(stdout, JSON.stringify({
        ok: false,
        requestedScope: options?.scope || null,
        error: String(error?.message || error),
        errorStatus: error?.status ?? null,
        errorCode: error?.errorCode ?? null,
      }))
    } else {
      writeLine(stderr, `\n验证失败：${error?.message || error}`)
    }
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runCli(process.argv.slice(2))
}
