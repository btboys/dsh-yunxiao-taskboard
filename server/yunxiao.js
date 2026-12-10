import { resolveConnection } from './config.js'
import { cardOf, descriptionHtml, detailOf, matchStatus, repoIdOf, searchBody, statusForPhase, trimParam } from './board.js'

// 组织列表挂在 platform 根下，不在某个组织的 projex 路径里；借用 region 连接只为拿令牌和域名，无需组织 ID
export async function listOrganizations(config = {}, { fetch, env } = {}) {
  const connection = resolveConnection({ ...config, edition: 'region' }, env)
  const response = await fetch(`${connection.baseUrl}/oapi/v1/platform/organizations`, {
    headers: { 'x-yunxiao-token': connection.token },
  })
  const text = await response.text()
  const json = text ? JSON.parse(text) : {}
  if (!response.ok) throw new Error(json.errorMessage || `云效请求失败 ${response.status}`)
  const list = Array.isArray(json) ? json : (json.organizations ?? [])
  const seen = new Set()
  const result = []
  for (const item of list) {
    if (!item?.id || seen.has(item.id)) continue
    seen.add(item.id)
    result.push({ id: item.id, name: item.name || item.id })
  }
  return result
}

// 附件按扩展名归类：图片、视频走站内预览，其余按文件下载
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic|heif)$/i
const VIDEO_EXT = /\.(mp4|webm|mov|m4v|ogv|avi|mkv)$/i

export function mediaKind(name) {
  const text = String(name ?? '').trim()
  if (IMAGE_EXT.test(text)) return 'image'
  if (VIDEO_EXT.test(text)) return 'video'
  return 'file'
}

export function createClient(config, { fetch, env } = {}) {
  const connection = resolveConnection(config, env)
  async function request(url, { method = 'GET', body } = {}) {
    const response = await fetch(url, {
      method,
      headers: { 'x-yunxiao-token': connection.token, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    const json = text ? JSON.parse(text) : {}
    if (!response.ok) throw new Error(json.errorMessage || `云效请求失败 ${response.status}`)
    return { json, total: Number(response.headers.get('x-total') || 0) }
  }
  async function search(body) {
    return request(connection.workitemsSearch, { method: 'POST', body })
  }
  async function projectMembers(spaceId) {
    const { json } = await request(connection.projectMembers(spaceId))
    return (Array.isArray(json) ? json : json.members ?? []).filter((member) => member?.userId).map((member) => ({
      id: member.userId, name: member.userName || member.userId,
    }))
  }
  async function workitemTypes(spaceId, category) {
    if (!spaceId) throw new Error('请选择项目')
    if (!['Req', 'Bug'].includes(category)) throw new Error('工作项类型仅支持 Req 或 Bug')
    const url = new URL(connection.projectWorkitemTypes(spaceId))
    url.searchParams.set('category', category)
    const { json } = await request(url.toString())
    return (Array.isArray(json) ? json : json.workitemTypes ?? [])
      .filter((item) => item?.enable !== false && item?.id && (!item.categoryId || item.categoryId === category))
      .map((item) => ({ id: item.id, name: item.name || item.id }))
  }
  async function createWorkitem({ spaceId, category, subject, description, assignedTo, workitemTypeId } = {}) {
    const title = typeof subject === 'string' ? subject.trim() : ''
    if (!spaceId) throw new Error('请选择项目')
    if (!['Req', 'Bug'].includes(category)) throw new Error('工作项类型仅支持 Req 或 Bug')
    if (!title) throw new Error('请输入工作项标题')
    if (typeof assignedTo !== 'string' || !assignedTo.trim()) throw new Error('请选择负责人')
    if (description != null && typeof description !== 'string') throw new Error('描述必须是文本')
    if (description?.length > 100000) throw new Error('描述不能超过 100000 个字符')
    if (typeof workitemTypeId !== 'string' || !workitemTypeId.trim()) throw new Error('请选择工作项类型')
    const { json } = await request(connection.createWorkitem, { method: 'POST', body: {
      spaceId, category, workitemType: workitemTypeId.trim(), subject: title, assignedTo: assignedTo.trim(),
      ...(description ? { description } : {}),
    } })
    if (!json.id) throw new Error('云效未返回新建工作项 ID，无法确认创建结果，请在云效中检查，勿直接重试')
    return { id: json.id, ...(json.serialNumber ? { serialNumber: json.serialNumber } : {}), subject: title, category }
  }
  // 描述/评论里的图默认是网页登录态地址；OpenAPI 能换出可匿名访问的 OSS 直链
  async function rewriteEmbeddedFiles(html, fileUrl) {
    const source = String(html ?? '')
    const fileIds = [...new Set([...source.matchAll(/fileIdentifier=([\w-]+)/g)].map((match) => match[1]))]
    if (!fileIds.length) return source
    const urls = new Map()
    await Promise.all(fileIds.map(async (fileId) => { urls.set(fileId, await fileUrl(fileId)) }))
    return source.replace(
      /https:\/\/devops\.aliyun\.com\/[^"'\s]*?fileIdentifier=([\w-]+)/g,
      (raw, fileId) => urls.get(fileId) ?? raw,
    )
  }
  // 编辑只改传入的字段；未传的字段保持云效原值
  async function updateWorkitem({ id, subject, description, assignedTo } = {}) {
    const wid = await resolveId(id)
    const body = {}
    const updated = []
    if (subject !== undefined) {
      const title = typeof subject === 'string' ? subject.trim() : ''
      if (!title) throw new Error('标题不能为空')
      body.subject = title
      updated.push('subject')
    }
    if (description !== undefined) {
      if (typeof description !== 'string') throw new Error('描述必须是文本')
      if (description.length > 100000) throw new Error('描述不能超过 100000 个字符')
      // 详情展示的是纯文本，编辑保存时按 Markdown 重新排版
      body.description = description
      body.formatType = 'MARKDOWN'
      updated.push('description')
    }
    if (assignedTo !== undefined) {
      if (typeof assignedTo !== 'string' || !assignedTo.trim()) throw new Error('请选择负责人')
      body.assignedTo = assignedTo.trim()
      updated.push('assignedTo')
    }
    if (!updated.length) throw new Error('没有需要更新的内容')
    await request(connection.workitem(wid), { method: 'PUT', body })
    return { workitemId: wid, updated }
  }
  async function comments(id) {
    const wid = await resolveId(id)
    const { json } = await request(connection.comments(wid))
    const fileUrls = new Map()
    const fileUrl = async (fileId) => {
      if (fileUrls.has(fileId)) return fileUrls.get(fileId)
      let url = null
      try {
        url = (await request(`${connection.workitem(wid)}/files/${encodeURIComponent(fileId)}`)).json.url ?? null
      } catch {}
      fileUrls.set(fileId, url)
      return url
    }
    const timeOf = (value) => Number(new Date(value)) || 0
    const list = await Promise.all((Array.isArray(json) ? json : []).map(async (comment) => ({
      id: comment.id,
      content: await rewriteEmbeddedFiles(comment.content, fileUrl),
      format: comment.contentFormat ?? 'MARKDOWN',
      user: comment.user?.name ?? '',
      createdAt: comment.gmtCreate ?? null,
    })))
    return list.sort((left, right) => timeOf(right.createdAt) - timeOf(left.createdAt))
  }
  // 已关联的提交 sha：既用于跳过重复关联，也用于关联接口报错后核对真实结果
  // （云效偶发写入关联记录后同步 appshell 失败，POST 返回 500 但记录已存在）
  async function linkedCommitShas(wid) {
    try {
      const { json } = await request(`${connection.extRelations(wid)}?category=codeupCommit`)
      const records = Array.isArray(json) ? json : (json?.records ?? [])
      return new Set(records
        .filter((record) => record?.category === 'codeupCommit' && record?.businessId)
        .map((record) => String(record.businessId).toLowerCase()))
    } catch {
      return new Set()
    }
  }
  // 代码库列表只用于把提交 URL 反查成关联接口要的代码库 id
  async function codeupRepositories() {
    const { json } = await request(connection.codeupRepositories)
    return Array.isArray(json) ? json : []
  }
  async function resolveId(id) {
    if (!String(id).includes('-')) return id
    const { json: projects } = await request(connection.projectsSearch, { method: 'POST', body: { page: 1, perPage: 50 } })
    const conditions = JSON.stringify({ conditionGroups: [[{ fieldIdentifier: 'serialNumber', operator: 'CONTAINS', value: id, className: 'string', format: 'input' }]] })
    for (const project of projects) {
      for (const category of ['Req', 'Bug']) {
        const { json } = await search({ spaceId: project.id, category, page: 1, perPage: 10, conditions })
        const hit = json.find((item) => item.serialNumber === id)
        if (hit) return hit.id
      }
    }
    throw new Error(`找不到工作项 ${id}`)
  }
  // 每类工作项的状态列取自它自己的 workflow，顺序即云效看板顺序
  const statusCache = new Map()
  async function statusesFor(spaceId, category) {
    const key = `${spaceId}:${category}`
    const cached = statusCache.get(key)
    if (cached && Date.now() - cached.at < 60000) return cached.value
    const { json } = await search({ spaceId, category, page: 1, perPage: 1, orderBy: 'serialNumber', sort: 'desc' })
    if (!json.length) return []
    const { json: flow } = await request(connection.workflow(json[0].id))
    const value = (flow.statuses ?? []).map((status) => ({ id: status.id, name: status.name }))
    statusCache.set(key, { at: Date.now(), value })
    return value
  }
  async function loadColumn(query, status, page = 1) {
    const { json, total } = await search(searchBody({ ...query, status: status.id, page }))
    return { id: status.id, label: status.name, category: query.category, total, cards: json.map(cardOf) }
  }
  return {
    projectMembers,
    workitemTypes,
    createWorkitem,
    updateWorkitem,
    comments,
    projects: async () => {
      const { json } = await request(connection.projectsSearch, { method: 'POST', body: { page: 1, perPage: 50 } })
      return json.map((p) => ({ id: p.id, name: p.name, code: p.customCode }))
    },
    board: async ({ spaceId, category = 'Req', q, priority, assignee }) => {
      const categories = category === 'All' ? ['Req', 'Bug'] : [category]
      const text = trimParam(q)
      if (/^[A-Za-z]+-\d+$/.test(text)) {
        let item = null
        try {
          item = (await request(connection.workitem(await resolveId(text)))).json
        } catch {}
        // 编号直达走的是详情接口，负责人只能在这比对
        const owner = trimParam(assignee)
        if (owner && item?.assignedTo?.id !== owner) item = null
        const columns = []
        for (const cat of categories) {
          for (const status of await statusesFor(spaceId, cat)) {
            const hit = item && item.categoryId === cat && item.status?.id === status.id
            columns.push({ id: status.id, label: status.name, category: cat, total: hit ? 1 : 0, cards: hit ? [cardOf(item)] : [] })
          }
        }
        return { columns }
      }
      const columns = []
      for (const cat of categories) {
        const statuses = await statusesFor(spaceId, cat)
        const loaded = await Promise.all(statuses.map((status) => loadColumn({ spaceId, category: cat, q, priority, assignee }, status)))
        columns.push(...loaded)
      }
      return { columns }
    },
    column: async ({ spaceId, category, status, page = 1, q, priority, assignee }) => {
      const hit = (await statusesFor(spaceId, category)).find((candidate) => candidate.id === status || candidate.name === status)
      if (!hit) throw new Error(`未知状态 ${status}`)
      return loadColumn({ spaceId, category, q, priority, assignee }, hit, page)
    },
    detail: async (id) => {
      const wid = await resolveId(id)
      const item = (await request(connection.workitem(wid))).json
      const detail = detailOf(item)
      detail.descriptionHtml = descriptionHtml(item.description)

      // 描述里的图默认是网页登录态地址；OpenAPI 能换出可匿名访问的 OSS 直链
      const fileUrls = new Map()
      const fileUrl = async (fileId) => {
        if (fileUrls.has(fileId)) return fileUrls.get(fileId)
        let url = null
        try {
          url = (await request(`${connection.workitem(wid)}/files/${encodeURIComponent(fileId)}`)).json.url ?? null
        } catch {}
        fileUrls.set(fileId, url)
        return url
      }

      detail.descriptionHtml = await rewriteEmbeddedFiles(detail.descriptionHtml, fileUrl)

      detail.attachments = []
      try {
        const { json } = await request(`${connection.workitem(wid)}/attachments`)
        for (const file of Array.isArray(json) ? json : []) {
          const fileId = file.fileIdentifier ?? file.id
          if (!fileId) continue
          const name = file.name ?? file.fileName ?? fileId
          detail.attachments.push({
            id: fileId,
            name,
            kind: mediaKind(name),
            size: file.size ?? file.fileSize ?? null,
            creator: file.creator?.name ?? '',
            createdAt: file.gmtCreate ?? null,
            url: await fileUrl(fileId),
          })
        }
      } catch {}
      return detail
    },
    // 附件下载：只接受工作项 id + 附件 id，URL 由云效接口换取，不接受外部传入地址
    file: async ({ id, fileId } = {}) => {
      if (!fileId) throw new Error('缺少附件 id')
      const wid = await resolveId(id)
      let url = null
      try {
        url = (await request(`${connection.workitem(wid)}/files/${encodeURIComponent(fileId)}`)).json.url ?? null
      } catch {}
      if (!url) throw new Error('附件地址不可用，可能已被删除或没有下载权限')
      const response = await fetch(url)
      if (!response.ok) throw new Error(`附件下载失败 (HTTP ${response.status})`)
      return {
        body: response.body,
        contentType: response.headers.get('content-type') || 'application/octet-stream',
        size: Number(response.headers.get('content-length') || 0) || null,
      }
    },
    // 改动留档：评论正文是主体，推送的提交补在正文并关联到需求的代码提交记录
    comment: async ({ id, content, commits, projectId }) => {
      const text = String(content ?? '').trim()
      if (!text) throw new Error('评论内容不能为空')
      const wid = await resolveId(id)
      const pushed = (Array.isArray(commits) ? commits : []).filter((commit) => commit && String(commit.sha ?? '').trim())
      // 正文里已经点到的提交不再重复追加，避免同一提交出现两次
      const extra = pushed.filter((commit) => !text.includes(String(commit.sha).trim()))
      const body = extra.length
        ? `${text}\n\n**关联提交**\n${extra.map((commit) => {
          const sha = String(commit.sha).trim()
          return `- ${commit.url ? `[${sha}](${commit.url})` : `\`${sha}\``}${commit.title ? ` ${commit.title}` : ''}`
        }).join('\n')}`
        : text
      const { json } = await request(connection.comments(wid), { method: 'POST', body: { content: body, formatType: 'MARKDOWN' } })
      const linked = []
      if (pushed.length) {
        let repositories = []
        const needsRepository = pushed.some((commit) => !commit.projectId && !projectId)
        if (needsRepository) {
          try {
            repositories = await codeupRepositories()
          } catch {}
        }
        const known = await linkedCommitShas(wid)
        for (const commit of pushed) {
          const sha = String(commit.sha).trim()
          const key = sha.toLowerCase()
          // 重复调用不改写已有关系，避免同一提交关联两次
          if (known.has(key)) {
            linked.push({ sha, linked: true, alreadyLinked: true })
            continue
          }
          const repoId = String(commit.projectId || projectId || repoIdOf(repositories, commit.url) || '').trim()
          if (!repoId) {
            linked.push({ sha, linked: false, error: '缺少代码库 id，无法关联到需求；请在 commits 里补 projectId 或 Codeup 提交页 url' })
            continue
          }
          try {
            await request(connection.extRelations(wid), { method: 'POST', body: {
              category: 'codeupCommit',
              projectId: repoId,
              commitSha: sha,
              title: commit.title ?? '',
              url: commit.url ?? '',
            } })
            known.add(key)
            linked.push({ sha, linked: true })
          } catch (error) {
            // 报错不代表没写进去：回查关联列表确认真实状态，避免谎报失败
            const confirmed = await linkedCommitShas(wid)
            if (confirmed.has(key)) {
              known.add(key)
              linked.push({ sha, linked: true, note: `云效返回错误但关联记录已写入（${error?.message || '未知错误'}）` })
            } else {
              linked.push({ sha, linked: false, error: error?.message || '关联提交失败' })
            }
          }
        }
      }
      return { workitemId: wid, commentId: json.id ?? null, commits: linked }
    },
    transitions: async (id) => {
      const wid = await resolveId(id)
      const { json } = await request(connection.workflow(wid))
      return json.statuses.map((s) => ({ id: s.id, name: s.name }))
    },
    transition: async ({ id, status, phase }) => {
      const wid = await resolveId(id)
      const current = (await request(connection.workitem(wid))).json
      const wanted = phase ? statusForPhase(current.categoryId, phase) : status
      if (!wanted) throw new Error('需要 status 或 phase')
      const { json } = await request(connection.workflow(wid))
      const hit = matchStatus(json.statuses, wanted)
      await request(connection.workitem(wid), { method: 'PUT', body: { status: hit.id } })
      const after = await request(connection.workitem(wid))
      return cardOf(after.json)
    },
  }
}
