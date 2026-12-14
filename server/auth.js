import { normalizeBaseUrl } from './oauth-core.js'

export function createAuthProvider({ oauth = null, baseUrl, patToken = '' } = {}) {
  const normalizedBase = normalizeBaseUrl(baseUrl)
  const hasPat = typeof patToken === 'string' && Boolean(patToken.trim())

  async function acquire() {
    if (oauth) {
      try {
        const token = await oauth.getAccessToken({ baseUrl: normalizedBase })
        if (token) return { scheme: 'oauth', token }
      } catch (error) {
        if (!hasPat) throw error
      }
    }
    if (hasPat) return { scheme: 'pat', token: patToken }
    throw new Error('未配置云效令牌，也未登录云效账号')
  }

  async function recover(used) {
    if (used.scheme !== 'oauth') return null
    if (oauth) {
      try {
        const token = await oauth.getAccessToken({
          baseUrl: normalizedBase,
          forceRefresh: true,
          failedToken: used.token,
        })
        if (token) return { scheme: 'oauth', token }
      } catch (error) {
        if (!hasPat) throw error
      }
    }
    if (hasPat) return { scheme: 'pat', token: patToken }
    throw new Error('云效授权已失效，请重新登录云效账号')
  }

  return { acquire, recover }
}

export function createAuthorizedFetch({ fetchImpl = fetch, provider }) {
  async function send(url, init, auth) {
    const headers = { ...(init.headers || {}) }
    if (auth.scheme === 'oauth') headers.authorization = `Bearer ${auth.token}`
    else headers['x-yunxiao-token'] = auth.token
    return fetchImpl(url, { ...init, headers })
  }

  return async function authorizedFetch(url, init = {}) {
    const auth = await provider.acquire()
    const response = await send(url, init, auth)
    if (response.status !== 401 || auth.scheme !== 'oauth') return response
    const next = await provider.recover(auth)
    return next ? send(url, init, next) : response
  }
}
