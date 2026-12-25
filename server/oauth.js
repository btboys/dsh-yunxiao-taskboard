import { randomBytes } from 'node:crypto'
import {
  DEFAULT_BASE_URL,
  DEFAULT_CLIENT_NAME,
  normalizeBaseUrl,
  createPkce,
  buildAuthorizeUrl,
  discoverMetadata,
  registerClient,
  exchangeCode,
  refreshAccessToken,
  startCallbackServer as startCoreCallbackServer,
  openInBrowser,
} from './oauth-core.js'

export {
  DEFAULT_BASE_URL,
  DEFAULT_CLIENT_NAME,
  normalizeBaseUrl,
  createPkce,
  buildAuthorizeUrl,
  discoverMetadata,
  registerClient,
  exchangeCode,
  refreshAccessToken,
  openInBrowser,
}

const METADATA_TTL_MS = 10 * 60 * 1000
const REFRESH_SKEW_MS = 60 * 1000

function finiteNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : null
}

function grantFromTokens(tokens, { baseUrl, clientId, previous = null, nowMs }) {
  const expiresIn = finiteNumber(tokens.expires_in)
  const refreshExpiresIn = finiteNumber(tokens.refresh_token_expires_in ?? tokens.refresh_expires_in)
  return {
    version: 1,
    baseUrl,
    clientId,
    accessToken: tokens.access_token,
    refreshToken: typeof tokens.refresh_token === 'string' && tokens.refresh_token
      ? tokens.refresh_token
      : previous?.refreshToken || '',
    tokenType: typeof tokens.token_type === 'string' && tokens.token_type ? tokens.token_type : 'Bearer',
    scope: typeof tokens.scope === 'string' ? tokens.scope : previous?.scope || '',
    obtainedAt: nowMs,
    expiresAt: expiresIn === null ? null : nowMs + expiresIn * 1000,
    refreshExpiresAt: refreshExpiresIn === null
      ? previous?.refreshExpiresAt ?? null
      : nowMs + refreshExpiresIn * 1000,
  }
}

function validGrant(grant) {
  return Boolean(
    grant
    && typeof grant === 'object'
    && typeof grant.baseUrl === 'string'
    && typeof grant.clientId === 'string'
    && grant.clientId
    && typeof grant.accessToken === 'string'
    && grant.accessToken,
  )
}

export function createOAuthManager({
  credentials,
  key,
  fetchImpl = fetch,
  openBrowser = openInBrowser,
  now = () => Date.now(),
  timeoutMs = 300_000,
  clientName = DEFAULT_CLIENT_NAME,
  refreshSkewMs = REFRESH_SKEW_MS,
} = {}) {
  if (!key) throw new Error('缺少 OAuth 凭据记录 key')

  // 凭据服务可能在插件 apply 之后才就绪（冷启动加载顺序），所以 credentials 也接受
  // 返回服务对象的函数，每次调用时再取；服务缺失时按无凭据处理，PAT 模式照常可用。
  const store = () => (typeof credentials === 'function' ? credentials() : credentials) || null

  const metadataCache = new Map()
  let pending = null
  let lastError = ''
  const refreshBySite = new Map()
  let disposed = false

  async function metadataFor(baseUrl, force = false) {
    const cached = metadataCache.get(baseUrl)
    if (!force && cached && now() - cached.at < METADATA_TTL_MS) return cached.value
    const value = await discoverMetadata(baseUrl, fetchImpl)
    metadataCache.set(baseUrl, { at: now(), value })
    return value
  }

  async function readGrant() {
    const service = store()
    if (!service?.readRecord) return null
    const record = await service.readRecord(key)
    if (!record) return null
    if (record.kind !== 'grant' || !validGrant(record.payload)) {
      lastError = '云效授权记录格式无效，请重新登录'
      return null
    }
    return record.payload
  }

  function accessExpiring(grant, nowMs) {
    return typeof grant.expiresAt === 'number'
      && Number.isFinite(grant.expiresAt)
      && nowMs >= grant.expiresAt - refreshSkewMs
  }

  function refreshExpired(grant, nowMs) {
    return typeof grant.refreshExpiresAt === 'number'
      && Number.isFinite(grant.refreshExpiresAt)
      && nowMs >= grant.refreshExpiresAt
  }

  function sameGrant(left, right) {
    return Boolean(
      left
      && right
      && left.baseUrl === right.baseUrl
      && left.accessToken === right.accessToken
      && (left.refreshToken || '') === (right.refreshToken || '')
    )
  }

  async function refreshGrant(baseUrl, grant) {
    const previousError = lastError
    try {
      const metadata = await metadataFor(baseUrl)
      const tokens = await refreshAccessToken({
        metadata,
        clientId: grant.clientId,
        refreshToken: grant.refreshToken,
        fetchImpl,
      })
      const nowMs = now()
      const next = grantFromTokens(tokens, {
        baseUrl,
        clientId: grant.clientId,
        previous: grant,
        nowMs,
      })
      let written = false
      await store().modifyRecord(key, async (current) => {
        if (current?.kind !== 'grant' || !sameGrant(current.payload, grant)) return undefined
        written = true
        return { kind: 'grant', payload: next }
      })
      if (!written) {
        const latest = await readGrant()
        if (latest && latest.baseUrl === baseUrl) return latest.accessToken
        const error = new Error('云效授权已被移除或修改，请重新登录云效账号')
        error.oauthInvalid = true
        throw error
      }
      lastError = ''
      return next.accessToken
    } catch (error) {
      lastError = error?.message || '刷新云效授权失败'
      if (error?.oauthError === 'invalid_grant' && store()?.deleteRecord) {
        try {
          const current = await readGrant()
          if (current && sameGrant(current, grant)) await store().deleteRecord(key)
        } catch {}
      }
      if (error?.oauthError === 'invalid_grant') error.oauthInvalid = true
      // 读回缓存错误时不要覆盖本次刷新失败的原因。
      if (!error?.message) lastError = previousError || '刷新云效授权失败'
      throw error
    }
  }

  async function getAccessToken({ baseUrl, forceRefresh = false, failedToken = '' } = {}) {
    const service = store()
    if (!service?.readRecord || !service?.modifyRecord) return null
    const normalized = normalizeBaseUrl(baseUrl)
    const grant = await readGrant()
    if (!grant || grant.baseUrl !== normalized) return null
    const nowMs = now()
    const accessDue = accessExpiring(grant, nowMs)
    if (!forceRefresh && !accessDue) return grant.accessToken
    if (forceRefresh && failedToken && grant.accessToken !== failedToken && !accessDue) return grant.accessToken
    if (!grant.refreshToken || refreshExpired(grant, nowMs)) {
      const error = new Error('云效授权已过期，请重新登录云效账号')
      error.oauthInvalid = true
      lastError = error.message
      throw error
    }
    const current = refreshBySite.get(normalized)
    if (current) return current
    const task = refreshGrant(normalized, grant)
    const wrapped = task.finally(() => {
      if (refreshBySite.get(normalized) === wrapped) refreshBySite.delete(normalized)
    })
    refreshBySite.set(normalized, wrapped)
    return wrapped
  }

  async function startLogin({ baseUrl } = {}) {
    if (disposed) throw new Error('插件已卸载，无法发起授权')
    if (!store()?.modifyRecord) {
      throw new Error('当前 DSH 环境没有可用的凭据存储，无法完成云效账号登录')
    }
    const normalized = normalizeBaseUrl(baseUrl)
    const old = pending
    pending = null
    if (old) old.callback.cancel('已开始新的云效授权')
    lastError = ''

    let callback = null
    try {
      const state = randomBytes(32).toString('base64url')
      const pkce = createPkce()
      callback = await startCoreCallbackServer({ state, timeoutMs })
      const metadata = await metadataFor(normalized, true)
      const { clientId } = await registerClient({
        metadata,
        redirectUri: callback.redirectUri,
        fetchImpl,
        clientName,
      })
      const authorizeUrl = buildAuthorizeUrl(metadata, {
        clientId,
        redirectUri: callback.redirectUri,
        state,
        codeChallenge: pkce.challenge,
      })
      const session = {
        baseUrl: normalized,
        redirectUri: callback.redirectUri,
        clientId,
        codeVerifier: pkce.verifier,
        metadata,
        authorizeUrl,
        startedAt: now(),
        callback,
      }
      pending = session

      let opened = false
      try {
        opened = Boolean(await openBrowser(authorizeUrl))
      } catch {
        opened = false
      }

      void (async () => {
        try {
          const code = await callback.codePromise
          if (disposed || pending !== session) return
          const tokens = await exchangeCode({
            metadata,
            clientId,
            redirectUri: session.redirectUri,
            code,
            codeVerifier: session.codeVerifier,
            fetchImpl,
          })
          if (disposed || pending !== session) return
          const grant = grantFromTokens(tokens, { baseUrl: normalized, clientId, nowMs: now() })
          await store().modifyRecord(key, async () => ({ kind: 'grant', payload: grant }))
          if (pending === session) {
            pending = null
            lastError = ''
          }
        } catch (error) {
          if (pending === session) {
            pending = null
            if (!disposed) lastError = error?.message || '云效账号授权失败'
          }
        } finally {
          callback.close()
        }
      })()

      return { authorizeUrl, opened }
    } catch (error) {
      if (callback) callback.cancel('授权启动失败')
      lastError = error?.message || '启动云效授权失败'
      throw error
    }
  }

  async function logout() {
    const old = pending
    pending = null
    lastError = ''
    if (old) old.callback.cancel('已取消云效授权')
    const service = store()
    if (service?.deleteRecord) await service.deleteRecord(key)
  }

  async function status({ baseUrl, patToken = '' } = {}) {
    const normalized = normalizeBaseUrl(baseUrl)
    let grant = null
    let readError = ''
    try {
      grant = await readGrant()
    } catch (error) {
      readError = error?.message || '读取云效授权失败'
    }
    const connected = Boolean(grant)
    const matchesBaseUrl = connected && grant.baseUrl === normalized
    const nowMs = now()
    const expired = connected && matchesBaseUrl && accessExpiring(grant, nowMs)
    const refreshExpiredNow = connected && matchesBaseUrl && refreshExpired(grant, nowMs)
    const hasRefresh = Boolean(grant?.refreshToken) && !refreshExpiredNow
    const needsReauth = Boolean(matchesBaseUrl && expired && !hasRefresh)
    const usable = Boolean(matchesBaseUrl && !needsReauth)
    const activeMethod = usable ? 'oauth' : patToken ? 'pat' : 'none'
    return {
      connected,
      usable,
      matchesBaseUrl,
      activeMethod,
      credentialsAvailable: Boolean(store()?.readRecord),
      baseUrl: grant?.baseUrl || null,
      expectedBaseUrl: normalized,
      scope: grant?.scope || '',
      obtainedAt: grant?.obtainedAt ?? null,
      expiresAt: grant?.expiresAt ?? null,
      refreshExpiresAt: grant?.refreshExpiresAt ?? null,
      hasRefreshToken: Boolean(grant?.refreshToken),
      needsReauth,
      pending: pending && pending.baseUrl === normalized
        ? {
            authorizeUrl: pending.authorizeUrl,
            startedAt: pending.startedAt,
            expiresAt: pending.startedAt + timeoutMs,
          }
        : null,
      lastError: lastError || readError,
    }
  }

  function dispose() {
    disposed = true
    const old = pending
    pending = null
    if (old) old.callback.cancel('插件已卸载')
  }

  return { startLogin, getAccessToken, logout, status, dispose }
}
