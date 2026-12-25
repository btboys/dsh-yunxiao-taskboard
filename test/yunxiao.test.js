import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolveConnection } from '../server/config.js'

test('plugin declares an open-ended DSH compatibility range', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  // 只要求「下限 + 无上限」，不锁死版本号，升版不用改测试
  assert.match(manifest.engines.dsh, /^>=\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
})

test('RPC reports non-JSON responses with HTTP status instead of a JSON parse error', async () => {
  const client = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(client, /const text = await response\.text\(\)[\s\S]*?payload = JSON\.parse\(text\)[\s\S]*?服务器返回了非 JSON 响应 \(HTTP \$\{response\.status\}\)/)
  assert.match(client, /text\.trim\(\)\.slice\(0, 160\)/)
})

test('detail view renders plain Markdown descriptions as formatted HTML', async () => {
  const client = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(client, /function markdownToHtml\(/)
  assert.match(client, /markdownToHtml\(detail\.description\)/)
  assert.match(client, /const escape = \(text\) => text\.replace\(\/\[&<>"'\]\/g/)
  assert.match(client, /sanitizeHtml\(markdownToHtml\(detail\.description\)\)/)
  assert.match(client, /detail\.descriptionHtml && isHtml\(detail\.descriptionHtml\)/)
})

test('create type requests use a generation token and always release loading for the current request', async () => {
  const client = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(client, /const requestId = \+\+typesRequestId\.current/)
  assert.match(client, /if \(requestId === typesRequestId\.current\) setWorkitemTypes\(types\)/)
  assert.match(client, /if \(requestId === typesRequestId\.current\) setTypesError\(err\.message\)/)
  assert.match(client, /finally \{[\s\S]*if \(requestId === typesRequestId\.current\) setTypesLoading\(false\)/)
  assert.match(client, /if \(requestId !== typesRequestId\.current\) return/)
})

const env = {
  YUNXIAO_API_KEY: 'env-token',
  YUNXIAO_ORG_ID: 'env-org',
  YUNXIAO_API_BASE_URL: 'https://env.example',
}

test('plugin token and org win over env', () => {
  const c = resolveConnection({ token: 'cfg', organizationId: 'org' }, env)
  assert.equal(c.token, 'cfg')
  assert.equal(c.organizationId, 'org')
  assert.equal(c.edition, 'center')
  assert.equal(c.workitemsSearch, 'https://env.example/oapi/v1/projex/organizations/org/workitems:search')
})

test('empty plugin values fall back to env', () => {
  const c = resolveConnection({ token: '  ', organizationId: '' }, env)
  assert.equal(c.token, 'env-token')
  assert.equal(c.organizationId, 'env-org')
  assert.equal(c.baseUrl, 'https://env.example')
})

test('region omits organization segment', () => {
  const c = resolveConnection({ token: 'cfg', edition: 'region', baseUrl: 'https://org.devops.aliyuncs.com/' }, {})
  assert.equal(c.edition, 'region')
  assert.equal(c.workitemsSearch, 'https://org.devops.aliyuncs.com/oapi/v1/projex/workitems:search')
  assert.equal(c.workflow('abc'), 'https://org.devops.aliyuncs.com/oapi/v1/projex/workitems/abc/workflow')
  assert.equal(c.workitem('abc'), 'https://org.devops.aliyuncs.com/oapi/v1/projex/workitems/abc')
})

test('missing org on center is an error, region is not', () => {
  assert.throws(() => resolveConnection({ token: 'cfg', edition: 'center' }, {}), /组织 ID/)
  const region = resolveConnection({ token: 'cfg', edition: 'region' }, {})
  assert.equal(region.organizationId, '')
})

test('missing token is an error', () => {
  assert.throws(() => resolveConnection({}, {}), /令牌/)
})

test('workitem types are project- and category-scoped, active, and normalized', async () => {
  const { fetch, calls } = fakeFetch([{ match: '/workitemTypes', json: [
    { id: 'req-id', name: '业务需求', categoryId: 'Req', enable: true },
    { id: 'bug-id', name: '缺陷', categoryId: 'Bug', enable: true },
    { id: 'disabled', name: '停用', categoryId: 'Req', enable: false },
  ] }])
  const client = createClient({ token: 'cfg', organizationId: 'org', baseUrl: 'https://yun.example' }, { fetch })
  assert.deepEqual(await client.workitemTypes('project/a', 'Req'), [{ id: 'req-id', name: '业务需求' }])
  assert.equal(calls[0].url, 'https://yun.example/oapi/v1/projex/organizations/org/projects/project%2Fa/workitemTypes?category=Req')
  await assert.rejects(client.workitemTypes('project', 'Task'), /Req 或 Bug/)
})

test('creation requires explicit workitem type and maps it to the Yunxiao API field', async () => {
  const { fetch, calls } = fakeFetch([{ match: '/workitems', json: { id: 'created-id', serialNumber: 'REQ-100' } }])
  const client = createClient({ token: 'cfg', organizationId: 'org', baseUrl: 'https://yun.example' }, { fetch })
  await assert.rejects(client.createWorkitem({ spaceId: 'space', category: 'Req', subject: 'x', assignedTo: 'user-1' }), /工作项类型/)
  assert.equal(calls.length, 0)
  assert.deepEqual(await client.createWorkitem({ spaceId: 'space', category: 'Req', subject: ' New ', assignedTo: 'user-1', workitemTypeId: 'req-type' }), {
    id: 'created-id', serialNumber: 'REQ-100', subject: 'New', category: 'Req',
  })
  assert.deepEqual(calls[0].body, { spaceId: 'space', category: 'Req', workitemType: 'req-type', subject: 'New', assignedTo: 'user-1' })
})

test('creation validates category, assignee and title before writing', async () => {
  const { fetch, calls } = fakeFetch([{ match: '/workitems', json: { id: 'created' } }])
  const client = createClient({ token: 'cfg' }, { fetch })
  const input = { spaceId: 'space', category: 'Req', subject: 'x', assignedTo: 'user-1', workitemTypeId: 'type' }
  await assert.rejects(client.createWorkitem({ ...input, category: 'Task' }), /Req 或 Bug/)
  await assert.rejects(client.createWorkitem({ ...input, assignedTo: '' }), /负责人/)
  await assert.rejects(client.createWorkitem({ ...input, subject: '  ' }), /标题/)
  assert.equal(calls.length, 0)
})

test('creation carries a rich text description with an explicit format type', async () => {
  const { fetch, calls } = fakeFetch([{ match: '/workitems', json: { id: 'created' } }])
  const client = createClient({ token: 'cfg', organizationId: 'org' }, { fetch })
  await client.createWorkitem({
    spaceId: 'space', category: 'Req', subject: 'x', assignedTo: 'user-1', workitemTypeId: 'type',
    description: '<p>富文本<strong>描述</strong></p>', formatType: 'RICHTEXT',
  })
  assert.deepEqual(calls[0].body, {
    spaceId: 'space', category: 'Req', workitemType: 'type', subject: 'x', assignedTo: 'user-1',
    description: '<p>富文本<strong>描述</strong></p>', formatType: 'RICHTEXT',
  })
  await assert.rejects(
    client.createWorkitem({
      spaceId: 'space', category: 'Req', subject: 'x', assignedTo: 'user-1', workitemTypeId: 'type',
      description: 'x', formatType: 'HTML',
    }),
    /RICHTEXT 或 MARKDOWN/,
  )
  assert.equal(calls.length, 1)
})

test('attachment upload posts multipart data to the work item attachments endpoint', async () => {
  const { fetch, calls } = fakeFetch([{
    match: '/workitems/wid/attachments', method: 'POST',
    json: {
      id: 'f1', name: '截图.png', size: 5, url: 'https://oss.example/f1',
      embedUrl: 'https://oss.example/embed/f1', embedHtml: '<img src="https://oss.example/embed/f1">',
    },
  }])
  const client = createClient({ token: 'cfg', organizationId: 'org', baseUrl: 'https://yun.example' }, { fetch })
  const result = await client.uploadAttachment({ id: 'wid', name: '截图.png', contentType: 'image/png', data: Buffer.from('hello') })
  assert.equal(calls[0].url, 'https://yun.example/oapi/v1/projex/organizations/org/workitems/wid/attachments')
  assert.equal(calls[0].init.headers['x-yunxiao-token'], 'cfg')
  assert.ok(calls[0].body instanceof FormData)
  const file = calls[0].body.get('file')
  assert.equal(file.name, '截图.png')
  assert.equal(file.type, 'image/png')
  assert.equal(await file.text(), 'hello')
  assert.deepEqual(result, {
    id: 'f1', name: '截图.png', size: 5, url: 'https://oss.example/f1',
    embedUrl: 'https://oss.example/embed/f1', embedHtml: '<img src="https://oss.example/embed/f1">',
  })
})

test('attachment upload rejects empty names, empty files and oversized files before writing', async () => {
  const client = createClient({ token: 'cfg' }, { fetch: async () => { throw new Error('should not fetch') } })
  await assert.rejects(client.uploadAttachment({ id: 'wid', name: ' ', data: Buffer.from('x') }), /附件名/)
  await assert.rejects(client.uploadAttachment({ id: 'wid', name: 'a.txt', data: Buffer.alloc(0) }), /内容为空/)
  await assert.rejects(
    client.uploadAttachment({ id: 'wid', name: 'a.txt', data: Buffer.alloc(ATTACHMENT_LIMITS.bytes + 1) }),
    /超过 10 MB/,
  )
})

test('creation uploads attachments after the work item exists', async () => {
  const { fetch, calls } = fakeFetch([
    { match: '/workitems/created/attachments', method: 'POST', json: { id: 'f1', name: 'ok.txt', size: 2 } },
    { match: '/organizations/o/workitems', method: 'POST', json: { id: 'created', serialNumber: 'REQ-9' } },
  ])
  const client = createClient({ token: 'cfg', organizationId: 'o' }, { fetch })
  const result = await client.createWorkitem({
    spaceId: 'space', category: 'Req', subject: '带附件', assignedTo: 'user-1', workitemTypeId: 'type',
    attachments: [{ name: 'ok.txt', data: Buffer.from('hi') }],
  })
  assert.equal(result.serialNumber, 'REQ-9')
  assert.deepEqual(result.attachments, [{ name: 'ok.txt', ok: true, id: 'f1', size: 2 }])
  assert.deepEqual(calls.map((call) => call.init.method), ['POST', 'POST'])
})

test('a failed attachment is reported without re-creating the work item', async () => {
  let creates = 0
  let uploads = 0
  const fetch = async (url) => {
    const target = String(url)
    if (target.endsWith('/organizations/o/workitems')) {
      creates += 1
      return new Response(JSON.stringify({ id: 'created' }), { status: 200, headers: { 'x-total': '1' } })
    }
    if (target.includes('/workitems/created/attachments')) {
      uploads += 1
      if (uploads === 1) return new Response(JSON.stringify({ id: 'f1', name: 'a.txt', size: 1 }), { status: 200 })
      return new Response(JSON.stringify({ errorMessage: '服务不可用' }), { status: 500 })
    }
    throw new Error(`unmocked ${target}`)
  }
  const client = createClient({ token: 'cfg', organizationId: 'o' }, { fetch, env: {} })
  const result = await client.createWorkitem({
    spaceId: 'space', category: 'Req', subject: '部分失败', assignedTo: 'user-1', workitemTypeId: 'type',
    attachments: [
      { name: 'a.txt', data: Buffer.from('a') },
      { name: 'b.txt', data: Buffer.from('b') },
    ],
  })
  assert.equal(creates, 1)
  assert.equal(result.attachments[0].ok, true)
  assert.equal(result.attachments[1].ok, false)
  assert.match(result.attachments[1].error, /服务不可用/)
})

test('attachment count is validated before creating a work item', async () => {
  const { fetch, calls } = fakeFetch([])
  const client = createClient({ token: 'cfg', organizationId: 'o' }, { fetch })
  await assert.rejects(
    client.createWorkitem({
      spaceId: 'space', category: 'Req', subject: '太多附件', assignedTo: 'user-1', workitemTypeId: 'type',
      attachments: Array.from({ length: ATTACHMENT_LIMITS.count + 1 }, (_, index) => ({ name: `${index}.txt`, data: Buffer.from('x') })),
    }),
    /最多上传 5 个附件/,
  )
  assert.equal(calls.length, 0)
})

test('host exposes a guarded raw attachment upload route', async () => {
  const source = await readFile(new URL('../index.js', import.meta.url), 'utf8')
  assert.match(source, /req\.headers\['x-dsh-taskboard-action'\] !== 'attachment'/)
  assert.match(source, /readRawBody\(req, ATTACHMENT_LIMITS\.bytes\)/)
  assert.match(source, /uploadAttachment: \(input\) => client\(input\?\.orgId\)\.uploadAttachment\(input\)/)
  assert.match(source, /attachments: \{[\s\S]*?type: 'array'[\s\S]*?items: \{ type: 'string' \}/)
})

test('project members are normalized to selectable ids and names', async () => {
  const { fetch } = fakeFetch([{ match: '/members', json: [{ userId: 'u1', userName: 'Alice' }, { userId: 'u2', userName: 'Bob' }] }])
  const client = createClient({ token: 'cfg', organizationId: 'org' }, { fetch })
  assert.deepEqual(await client.projectMembers('space'), [{ id: 'u1', name: 'Alice' }, { id: 'u2', name: 'Bob' }])
})

test('creation and project member endpoints support both editions', () => {
  const center = resolveConnection({ token: 'cfg', organizationId: 'org' }, {})
  assert.equal(center.createWorkitem, 'https://openapi-rdc.aliyuncs.com/oapi/v1/projex/organizations/org/workitems')
  assert.equal(center.workitemAttachments('wid/1'), 'https://openapi-rdc.aliyuncs.com/oapi/v1/projex/organizations/org/workitems/wid%2F1/attachments')
  assert.equal(center.projectWorkitemTypes('space/1'), 'https://openapi-rdc.aliyuncs.com/oapi/v1/projex/organizations/org/projects/space%2F1/workitemTypes')
  assert.equal(center.projectMembers('space/1'), 'https://openapi-rdc.aliyuncs.com/oapi/v1/projex/organizations/org/projects/space%2F1/members')
  const region = resolveConnection({ token: 'cfg', edition: 'region', baseUrl: 'https://region.example' }, {})
  assert.equal(region.createWorkitem, 'https://region.example/oapi/v1/projex/workitems')
  assert.equal(region.workitemAttachments('wid'), 'https://region.example/oapi/v1/projex/workitems/wid/attachments')
  assert.equal(region.projectWorkitemTypes('space'), 'https://region.example/oapi/v1/projex/projects/space/workitemTypes')
  assert.equal(region.projectMembers('space'), 'https://region.example/oapi/v1/projex/projects/space/members')
})

import { cardOf, searchBody, matchStatus, detailOf, statusForPhase } from '../server/board.js'

test('search body filters by status and subject', () => {
  const body = searchBody({ spaceId: 's', category: 'Req', status: '100005', q: '凭证', page: 1 })
  assert.equal(body.category, 'Req')
  assert.equal(body.spaceId, 's')
  assert.equal(body.orderBy, 'serialNumber')
  const groups = JSON.parse(body.conditions).conditionGroups
  assert.equal(groups.length, 1)
  assert.equal(groups[0].length, 2)
  assert.equal(groups[0][0].fieldIdentifier, 'status')
  assert.deepEqual(groups[0][0].value, ['100005'])
  assert.equal(groups[0][1].fieldIdentifier, 'subject')
})

test('search body omits the condition groups when nothing filters', () => {
  const body = searchBody({ spaceId: 's', category: 'Bug' })
  assert.deepEqual(JSON.parse(body.conditions).conditionGroups, [])
})

test('status name match refuses zero or many', () => {
  const statuses = [{ id: '1', name: '待处理' }, { id: '2', name: '开发中' }]
  assert.equal(matchStatus(statuses, '1').id, '1')
  assert.equal(matchStatus(statuses, '开发中').id, '2')
  assert.throws(() => matchStatus(statuses, '不存在'), /候选/)
  assert.throws(() => matchStatus([...statuses, { id: '3', name: '开发中' }], '开发中'), /候选/)
})

import { ATTACHMENT_LIMITS, createClient, flowCapabilityFromError, listOrganizations, mediaKind } from '../server/yunxiao.js'

function fakeFetch(routes) {
  const calls = []
  const fetch = async (url, init = {}) => {
    // 附件上传用 FormData，其余 RPC 用 JSON 字符串
    calls.push({ url, init, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body })
    const hit = routes.find((r) => url.includes(r.match) && (!r.method || (init.method ?? 'GET') === r.method))
    if (!hit) throw new Error(`unmocked ${url}`)
    return new Response(JSON.stringify(hit.json ?? {}), {
      status: hit.status ?? 200,
      headers: hit.headers ?? { 'x-total': '1' },
    })
  }
  return { fetch, calls }
}

test('board builds one column per workflow status', async () => {
  const { fetch, calls } = fakeFetch([
    { match: '/workflow', json: { statuses: [{ id: '100005', name: '待处理' }, { id: '142838', name: '开发中' }, { id: '100014', name: '已完成' }] } },
    { match: 'workitems:search', json: [{ id: 'a', serialNumber: 'EVXU-1', subject: 't', status: { name: '待处理', id: '100005' }, categoryId: 'Req' }] },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const board = await client.board({ spaceId: 's', category: 'Req' })
  assert.deepEqual(board.columns.map((c) => c.label), ['待处理', '开发中', '已完成'])
  const statuses = calls
    .filter((call) => call.body?.conditions)
    .map((call) => JSON.parse(call.body.conditions).conditionGroups[0][0].value[0])
  assert.deepEqual(statuses, ['100005', '142838', '100014'])
  assert.equal(board.columns[0].cards[0].serialNumber, 'EVXU-1')
})

test('board pushes the assignee filter into every column search', async () => {
  const { fetch, calls } = fakeFetch([
    { match: '/workflow', json: { statuses: [{ id: '100005', name: '待处理' }, { id: '142838', name: '开发中' }] } },
    { match: 'workitems:search', json: [{ id: 'a', serialNumber: 'EVXU-1', subject: 't', status: { name: '待处理', id: '100005' }, categoryId: 'Req' }] },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  // 传原样（含空格）也只在 searchBody 归一化一次
  await client.board({ spaceId: 's', category: 'Req', assignee: ' u1 ' })
  const owners = calls
    .filter((call) => call.body?.conditions)
    .map((call) => JSON.parse(call.body.conditions).conditionGroups[0].find((entry) => entry.fieldIdentifier === 'assignedTo')?.value[0])
  assert.deepEqual(owners, ['u1', 'u1'])
})

test('serial number search respects the assignee filter', async () => {
  const { fetch } = fakeFetch([
    { match: 'projects:search', json: [{ id: 'p1', name: 'A' }] },
    { match: 'workitems:search', json: [{ id: 'wid', serialNumber: 'EVXU-1095', subject: 'x', categoryId: 'Req', status: { name: '待处理', id: '100005' }, assignedTo: { id: 'u2', name: '梁鑫焱' } }] },
    { match: '/workflow', json: { statuses: [{ id: '100005', name: '待处理' }] } },
    { match: '/workitems/wid', json: { id: 'wid', serialNumber: 'EVXU-1095', subject: 'x', categoryId: 'Req', status: { name: '待处理', id: '100005' }, assignedTo: { id: 'u2', name: '梁鑫焱' } } },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const other = await client.board({ spaceId: 's', category: 'Req', q: 'EVXU-1095', assignee: 'u1' })
  assert.deepEqual(other.columns.map((col) => col.total), [0])
  const owned = await client.board({ spaceId: 's', category: 'Req', q: 'EVXU-1095', assignee: 'u2' })
  assert.deepEqual(owned.columns.map((col) => col.total), [1])
  assert.equal(owned.columns[0].cards[0].assigneeId, 'u2')
})

test('serial lookup returns the project whose serialNumber matches exactly', async () => {
  const { fetch, calls } = fakeFetch([
    { match: 'projects:search', json: [{ id: 'p1', name: 'A' }, { id: 'p2', name: 'B' }] },
    { match: 'workitems:search', json: [{ id: 'wrong', serialNumber: 'EVXU-10950', subject: 'EVXU-1095 noise' }] },
    { match: '/workflow', json: { statuses: [{ id: '100005', name: '待处理' }] } },
  ])
  const realFetch = fetch
  const client = createClient({ token: 't', organizationId: 'o' }, {
    env: {},
    fetch: async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : undefined
      if (String(url).includes('workitems:search') && body?.spaceId === 'p2') {
        calls.push({ url, init, body })
        return new Response(JSON.stringify([{ id: 'hit', serialNumber: 'EVXU-1095', subject: 'exact' }]), {
          status: 200,
          headers: { 'x-total': '1' },
        })
      }
      return realFetch(url, init)
    },
  })
  await client.transitions('EVXU-1095')
  const searches = calls.filter((c) => String(c.url).includes('workitems:search'))
  assert.deepEqual(searches.map((c) => [c.body.spaceId, c.body.category]), [
    ['p1', 'Req'], ['p1', 'Bug'], ['p2', 'Req'],
  ])
  const conditions = JSON.parse(searches[0].body.conditions).conditionGroups[0][0]
  assert.equal(conditions.fieldIdentifier, 'serialNumber')
  const workflow = calls.find((c) => String(c.url).includes('/workflow'))
  assert.match(workflow.url, /\/workitems\/hit\/workflow$/)
})

test('transition resolves a status name then puts only status', async () => {
  const { fetch, calls } = fakeFetch([
    { match: '/workflow', json: { statuses: [{ id: '142838', name: '开发中' }, { id: '100005', name: '待处理' }] } },
    { match: '/workitems/', json: {} },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  await client.transition({ id: 'wid', status: '开发中' })
  const put = calls.find((c) => c.init.method === 'PUT')
  assert.deepEqual(put.body, { status: '142838' })
  assert.equal(put.init.headers['x-yunxiao-token'], 't')
})

test('serial search fetches the item and places it in its column', async () => {
  const { fetch, calls } = fakeFetch([
    { match: 'projects:search', json: [{ id: 'p1', name: 'A' }] },
    { match: '/workflow', json: { statuses: [{ id: '100005', name: '待处理' }, { id: '142838', name: '开发中' }] } },
    { match: 'workitems:search', json: [{ id: 'wid', serialNumber: 'EVXU-1095', categoryId: 'Req' }] },
    { match: '/workitems/wid', json: { id: 'wid', serialNumber: 'EVXU-1095', subject: '凭证', categoryId: 'Req', status: { name: '待处理', id: '100005' } } },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const board = await client.board({ spaceId: 'p1', category: 'Req', q: 'EVXU-1095' })
  assert.deepEqual(board.columns.map((c) => [c.label, c.total]), [['待处理', 1], ['开发中', 0]])
  assert.equal(board.columns[0].cards[0].subject, '凭证')
  assert.ok(calls.every((c) => !String(c.url).includes('subject')))
})

test('detail strips rich text and keeps the readable fields', async () => {
  const { fetch } = fakeFetch([
    { match: '/workitems/wid', json: {
      id: 'wid',
      serialNumber: 'EVXU-1095',
      subject: '凭证录入偏好',
      description: { htmlValue: '<article><p>第一段&nbsp;文本</p><p>第二段</p></article>' },
      status: { name: '待处理', id: '100005' },
      statusStageId: '1',
      categoryId: 'Req',
      workitemType: { name: '产品类需求' },
      assignedTo: { name: '夏悸' },
      creator: { name: '沈晓晶' },
      space: { name: '纷析云财务' },
      gmtCreate: 1792738861000,
      gmtModified: 1792738861000,
    } },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const detail = await client.detail('wid')
  assert.equal(detail.serialNumber, 'EVXU-1095')
  assert.equal(detail.creator, '沈晓晶')
  assert.equal(detail.description, '第一段 文本\n第二段')
  assert.equal(detail.type, '产品类需求')
})

test('detail unwraps a rich-text envelope delivered as a JSON string', () => {
  const detail = detailOf({
    id: 'wid',
    serialNumber: 'EVXU-1',
    description: JSON.stringify({ htmlValue: '<p>甲&nbsp;乙</p><p>丙</p>' }),
  })
  assert.equal(detail.description, '甲 乙\n丙')
})

test('detail carries the rich html and maps attachments to oss urls', async () => {
  const { fetch } = fakeFetch([
    { match: '/files/abc123', json: { url: 'https://oss.example/shot.png' } },
    { match: '/attachments', json: [{ fileIdentifier: 'abc123', name: '截图.png', size: 2048, creator: { name: '沈晓晶' } }] },
    { match: '/workitems/wid', json: {
      id: 'wid',
      serialNumber: 'EVXU-1',
      description: JSON.stringify({ htmlValue: '<p>甲<img src="https://devops.aliyun.com/x?fileIdentifier=abc123"></p>' }),
    } },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const detail = await client.detail('wid')
  assert.match(detail.descriptionHtml, /<img src="https:\/\/oss\.example\/shot\.png">/)
  assert.equal(detail.description, '甲')
  assert.deepEqual(detail.attachments.map((f) => [f.id, f.name, f.size, f.url]), [['abc123', '截图.png', 2048, 'https://oss.example/shot.png']])
  assert.equal(detail.attachments[0].kind, 'image')
})

test('attachment kind decides preview vs download', () => {
  assert.equal(mediaKind('截图.PNG'), 'image')
  assert.equal(mediaKind('录屏.mp4'), 'video')
  assert.equal(mediaKind('需求说明.docx'), 'file')
  assert.equal(mediaKind('没有扩展名'), 'file')
  assert.equal(mediaKind(null), 'file')
})

test('attachment download resolves the oss url on the host side', async () => {
  const { fetch, calls } = fakeFetch([
    { match: '/files/f1', json: { url: 'https://oss.example/a.pdf' }, headers: { 'x-total': '1' } },
    { match: 'https://oss.example/a.pdf', json: {}, headers: { 'content-type': 'application/pdf', 'content-length': '12' } },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const file = await client.file({ id: 'wid', fileId: 'f1' })
  assert.equal(file.contentType, 'application/pdf')
  assert.equal(file.size, 12)
  assert.ok(file.body)
  // 只请求云效换链接口，不把外部地址透传给下载逻辑
  assert.ok(calls.some((call) => call.url.includes('/workitems/wid/files/f1')))
})

test('attachment download refuses a missing file id', async () => {
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch: async () => { throw new Error('should not fetch') }, env: {} })
  await assert.rejects(() => client.file({ id: 'wid' }), /缺少附件 id/)
})

test('detail swaps embedded images for anonymous oss urls', async () => {
  const { fetch, calls } = fakeFetch([
    { match: '/files/f1', json: { url: 'https://oss.example/img.png' } },
    { match: '/workitems/wid', json: {
      id: 'wid',
      serialNumber: 'EVXU-1',
      description: JSON.stringify({ htmlValue: '<p><img src="https://devops.aliyun.com/projex/api/workitem/file/url?fileIdentifier=f1"></p>' }),
    } },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const detail = await client.detail('wid')
  assert.match(detail.descriptionHtml, /<img src="https:\/\/oss\.example\/img\.png">/)
  assert.ok(!detail.descriptionHtml.includes('devops.aliyun.com'))
  assert.ok(calls.some((call) => call.url.endsWith('/workitems/wid/files/f1')))
})

test('card carries the priority custom field', () => {
  const card = cardOf({
    id: 'x',
    serialNumber: 'EVXU-1',
    customFieldValues: [
      { fieldName: '项目模块', values: [{ displayValue: '全局' }] },
      { fieldId: 'priority', fieldName: '优先级', values: [{ displayValue: '紧急' }] },
    ],
  })
  assert.equal(card.priority, '紧急')
  assert.equal(cardOf({ id: 'y', customFieldValues: [] }).priority, '')
})

test('card carries the assignee user id used by the filter', () => {
  const card = cardOf({ id: 'x', assignedTo: { id: 'u9', name: '梁鑫焱' } })
  assert.equal(card.assignee, '梁鑫焱')
  assert.equal(card.assigneeId, 'u9')
  assert.equal(cardOf({ id: 'y' }).assigneeId, '')
})

test('assignee filter adds a user condition and skips blank values', () => {
  const group = JSON.parse(searchBody({ spaceId: 's', category: 'Req', assignee: ' u1 ' }).conditions).conditionGroups[0]
  const condition = group.find((entry) => entry.fieldIdentifier === 'assignedTo')
  assert.deepEqual(condition.value, ['u1'])
  assert.equal(condition.className, 'user')
  assert.equal(condition.format, 'list')
  assert.equal(searchBody({ spaceId: 's', category: 'Req', assignee: '  ' }).conditions.includes('assignedTo'), false)
})

test('priority filter adds a list condition on the standard field', () => {
  const body = searchBody({ spaceId: 's', category: 'Req', stages: ['1'], priority: 'high' })
  const group = JSON.parse(body.conditions).conditionGroups[0]
  const condition = group.find((entry) => entry.fieldIdentifier === 'priority')
  assert.equal(condition.value[0], '498c2c7c68879672ca3508be5e')
  assert.equal(condition.className, 'list')
  assert.equal(searchBody({ spaceId: 's', category: 'Req', stages: ['1'] }).conditions.includes('priority'), false)
})

test('phase maps onto the category status name', async () => {
  const { fetch, calls } = fakeFetch([
    { match: '/workflow', json: { statuses: [{ id: '142838', name: '开发中' }, { id: '100005', name: '待处理' }] } },
    { match: '/workitems/wid', json: { id: 'wid', categoryId: 'Req', status: { name: '待处理', id: '100005' } } },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  await client.transition({ id: 'wid', phase: 'start' })
  const put = calls.find((call) => call.init.method === 'PUT')
  assert.deepEqual(put.body, { status: '142838' })
})

test('unknown phase is rejected before any write', () => {
  assert.equal(statusForPhase('Req', 'start'), '开发中')
  assert.equal(statusForPhase('Bug', 'pushed'), '已修复')
  assert.throws(() => statusForPhase('Req', 'nope'), /未知阶段/)
})

test('organizations come from the platform endpoint, not the org-scoped projex path', async () => {
  const { fetch, calls } = fakeFetch([
    { match: '/oapi/v1/platform/organizations', json: [{ id: 'o1', name: '纷析云' }, { id: 'o2', name: '测试组织' }] },
  ])
  const list = await listOrganizations({ token: 't', organizationId: 'o1' }, { fetch, env: {} })
  assert.deepEqual(list, [{ id: 'o1', name: '纷析云' }, { id: 'o2', name: '测试组织' }])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://openapi-rdc.aliyuncs.com/oapi/v1/platform/organizations')
  assert.equal(calls[0].init.headers['x-yunxiao-token'], 't')
})

test('organizations survive a missing org id and a wrapped response', async () => {
  const { fetch } = fakeFetch([
    { match: '/oapi/v1/platform/organizations', json: { organizations: [{ id: 'o1' }, { id: 'o1', name: '重复' }, {}] } },
  ])
  const list = await listOrganizations({ token: 't', baseUrl: 'https://acme.devops.aliyuncs.com' }, { fetch, env: {} })
  assert.deepEqual(list, [{ id: 'o1', name: 'o1' }])
})

test('organization permission errors surface without a token leak', async () => {
  const { fetch } = fakeFetch([
    { match: '/oapi/v1/platform/organizations', status: 403, json: { errorMessage: 'Current token has no permission to api.' } },
  ])
  await assert.rejects(
    listOrganizations({ token: 'secret-token' }, { fetch, env: {} }),
    (error) => error.message.includes('permission') && !error.message.includes('secret-token'),
  )
})

test('comment and codeup endpoints follow the edition paths', () => {
  const center = resolveConnection({ token: 'cfg', organizationId: 'org' }, env)
  assert.equal(center.comments('wid'), 'https://env.example/oapi/v1/projex/organizations/org/workitems/wid/comments')
  assert.equal(center.extRelations('wid'), 'https://env.example/oapi/v1/projex/organizations/org/workitems/wid/extRelationRecords')
  assert.equal(center.codeupRepositories, 'https://env.example/oapi/v1/codeup/organizations/org/repositories')
  const region = resolveConnection({ token: 'cfg', edition: 'region', baseUrl: 'https://org.example' }, {})
  assert.equal(region.comments('wid'), 'https://org.example/oapi/v1/projex/workitems/wid/comments')
  assert.equal(region.codeupRepositories, 'https://org.example/oapi/v1/codeup/repositories')
})

import { repoIdOf, repoPathOf } from '../server/board.js'

test('codeup commit url maps back to the repository id', () => {
  const repositories = [
    { id: 7502743, pathWithNamespace: 'fxy/fenxi365/financial-v5' },
    { id: 1, httpUrlToRepo: 'https://codeup.aliyun.com/fxy/fenxi365/financial-v5-saas.git' },
  ]
  assert.equal(repoPathOf('https://codeup.aliyun.com/fxy/fenxi365/financial-v5/commit/abc123'), 'fxy/fenxi365/financial-v5')
  assert.equal(repoPathOf('git@codeup.aliyun.com:fxy/fenxi365/financial-v5.git'), 'fxy/fenxi365/financial-v5')
  assert.equal(repoPathOf(''), '')
  assert.equal(repoIdOf(repositories, 'https://codeup.aliyun.com/fxy/fenxi365/financial-v5/commit/abc123'), '7502743')
  assert.equal(repoIdOf(repositories, 'https://codeup.aliyun.com/fxy/fenxi365/financial-v5-saas/commit/x'), '1')
  assert.equal(repoIdOf(repositories, 'https://codeup.aliyun.com/other/repo/commit/x'), '')
  assert.equal(repoIdOf(repositories, ''), '')
})

test('comment posts markdown and links the pushed commits', async () => {
  const { fetch, calls } = fakeFetch([
    { match: '/comments', json: { id: 'comment-1' } },
    { match: '/extRelationRecords', json: { id: 'relation-1' } },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const result = await client.comment({
    id: 'wid',
    content: '## 改动\n- 余额表打印边距可调',
    commits: [{ sha: 'abc1234', title: 'feat(print): 边距', url: 'https://codeup.aliyun.com/fxy/fenxi365/financial-v5/commit/abc1234', projectId: '7502743' }],
  })
  assert.equal(result.commentId, 'comment-1')
  assert.deepEqual(result.commits, [{ sha: 'abc1234', linked: true }])
  const posted = calls.find((call) => call.url.endsWith('/workitems/wid/comments'))
  assert.equal(posted.init.headers['x-yunxiao-token'], 't')
  assert.equal(posted.body.formatType, 'MARKDOWN')
  assert.match(posted.body.content, /\*\*关联提交\*\*/)
  assert.match(posted.body.content, /\[abc1234\]\(https:\/\/codeup\.aliyun\.com\/fxy\/fenxi365\/financial-v5\/commit\/abc1234\)/)
  const relation = calls.find((call) => call.url.endsWith('/extRelationRecords'))
  assert.deepEqual(relation.body, {
    category: 'codeupCommit',
    projectId: '7502743',
    commitSha: 'abc1234',
    title: 'feat(print): 边距',
    url: 'https://codeup.aliyun.com/fxy/fenxi365/financial-v5/commit/abc1234',
  })
})

test('comment resolves the repository id from a codeup commit url', async () => {
  const { fetch, calls } = fakeFetch([
    { match: '/oapi/v1/codeup/organizations/o/repositories', json: [{ id: 7502743, pathWithNamespace: 'fxy/fenxi365/financial-v5' }] },
    { match: '/comments', json: { id: 'comment-2' } },
    { match: '/extRelationRecords', json: { id: 'relation-2' } },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const result = await client.comment({
    id: 'wid',
    content: '修正边距',
    commits: [{ sha: 'def5678', url: 'https://codeup.aliyun.com/fxy/fenxi365/financial-v5/commit/def5678' }],
  })
  assert.deepEqual(result.commits, [{ sha: 'def5678', linked: true }])
  const relation = calls.find((call) => call.url.endsWith('/extRelationRecords'))
  assert.equal(relation.body.projectId, '7502743')
})

test('comment refuses an empty change record before any write', async () => {
  const { fetch, calls } = fakeFetch([])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  await assert.rejects(client.comment({ id: 'wid', content: '   ' }), /评论内容/)
  assert.equal(calls.length, 0)
})

test('a failed commit link still keeps the comment and reports the reason', async () => {
  const { fetch } = fakeFetch([
    { match: '/comments', json: { id: 'comment-3' } },
    { match: '/extRelationRecords', status: 403, json: { errorMessage: 'NoPermission' } },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const result = await client.comment({ id: 'wid', content: '改动', commits: [{ sha: 'def5678', projectId: '9' }] })
  assert.equal(result.commentId, 'comment-3')
  assert.equal(result.commits[0].linked, false)
  assert.match(result.commits[0].error, /NoPermission/)
})

test('a commit link reported as failed is verified against the relation list', async () => {
  const calls = []
  // 云效先写关联记录再同步 appshell：记录已入库，接口却返回 500
  let relations = []
  const reply = (json, status = 200) => new Response(JSON.stringify(json), {
    status, headers: { 'x-total': '1' },
  })
  const fetch = async (url, init = {}) => {
    calls.push({ url, init })
    if (String(url).includes('/comments')) return reply({ id: 'comment-5' })
    if (String(url).includes('/extRelationRecords')) {
      if (init.method === 'POST') {
        relations = [{ category: 'codeupCommit', projectId: '9', businessId: 'abcdef12' }]
        return reply({ errorMessage: 'save ext relation to appshell failed' }, 500)
      }
      return reply(relations)
    }
    throw new Error(`unmocked ${url}`)
  }
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const result = await client.comment({ id: 'wid', content: '改动', commits: [{ sha: 'abcdef12', projectId: '9' }] })
  assert.equal(result.commits[0].linked, true)
  assert.match(result.commits[0].note, /appshell/)
  assert.equal(calls.filter((call) => call.init.method === 'POST' && call.url.endsWith('/extRelationRecords')).length, 1)
})

test('a commit already linked is not posted a second time', async () => {
  const { fetch, calls } = fakeFetch([
    { match: '/extRelationRecords', json: [{ category: 'codeupCommit', projectId: '9', businessId: 'ABC1234' }] },
    { match: '/comments', json: { id: 'comment-6' } },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const result = await client.comment({ id: 'wid', content: '改动', commits: [{ sha: 'abc1234', projectId: '9' }] })
  assert.deepEqual(result.commits, [{ sha: 'abc1234', linked: true, alreadyLinked: true }])
  assert.equal(calls.filter((call) => call.init.method === 'POST' && call.url.endsWith('/extRelationRecords')).length, 0)
})

test('a commit already mentioned in the record is not appended twice', async () => {
  const { fetch, calls } = fakeFetch([
    { match: '/comments', json: { id: 'comment-4' } },
    { match: '/extRelationRecords', json: { id: 'relation-4' } },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  await client.comment({ id: 'wid', content: '已推送 abc1234 修好边距', commits: [{ sha: 'abc1234', projectId: '9' }] })
  const posted = calls.find((call) => call.url.endsWith('/comments'))
  assert.equal(posted.body.content, '已推送 abc1234 修好边距')
})

test('comments are normalized with author, format and newest first', async () => {
  const { fetch, calls } = fakeFetch([
    { match: '/workitems/wid/comments', json: [
      { id: 'c1', content: '旧评论', contentFormat: 'MARKDOWN', user: { name: '沈晓晶' }, gmtCreate: 1000 },
      { id: 'c2', content: '<p>新评论</p>', contentFormat: 'RICHTEXT', user: { name: '夏悸' }, gmtCreate: 2000 },
      { id: 'c3', content: '时间缺失', contentFormat: 'MARKDOWN' },
    ] },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  assert.deepEqual(await client.comments('wid'), [
    { id: 'c2', content: '<p>新评论</p>', format: 'RICHTEXT', user: '夏悸', createdAt: 2000 },
    { id: 'c1', content: '旧评论', format: 'MARKDOWN', user: '沈晓晶', createdAt: 1000 },
    { id: 'c3', content: '时间缺失', format: 'MARKDOWN', user: '', createdAt: null },
  ])
  assert.equal(calls[0].init.method, 'GET')
  assert.equal(calls[0].url, 'https://openapi-rdc.aliyuncs.com/oapi/v1/projex/organizations/o/workitems/wid/comments')
})

test('update sends only the changed fields', async () => {
  const { fetch, calls } = fakeFetch([{ match: '/workitems/wid', json: {} }])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const result = await client.updateWorkitem({
    id: 'wid', subject: ' 新标题 ', description: '## 描述', assignedTo: 'u1',
  })
  const put = calls[0]
  assert.equal(put.init.method, 'PUT')
  assert.deepEqual(put.body, {
    subject: '新标题',
    description: '## 描述',
    formatType: 'MARKDOWN',
    assignedTo: 'u1',
  })
  assert.deepEqual(result, { workitemId: 'wid', updated: ['subject', 'description', 'assignedTo'] })
  await client.updateWorkitem({ id: 'wid', description: '<p>富文本</p><img src="https://oss.example/embed/f1">', formatType: 'RICHTEXT' })
  assert.deepEqual(calls[1].body, {
    description: '<p>富文本</p><img src="https://oss.example/embed/f1">',
    formatType: 'RICHTEXT',
  })
})

test('update refuses empty title, bad description or assignee and an empty patch before writing', async () => {
  const { fetch, calls } = fakeFetch([])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  await assert.rejects(client.updateWorkitem({ id: 'wid', subject: '   ' }), /标题/)
  await assert.rejects(client.updateWorkitem({ id: 'wid', description: 42 }), /描述必须是文本/)
  await assert.rejects(client.updateWorkitem({ id: 'wid', description: 'x'.repeat(100001) }), /100000/)
  await assert.rejects(client.updateWorkitem({ id: 'wid', description: 'x', formatType: 'HTML' }), /RICHTEXT 或 MARKDOWN/)
  await assert.rejects(client.updateWorkitem({ id: 'wid', assignedTo: '  ' }), /负责人/)
  await assert.rejects(client.updateWorkitem({ id: 'wid', assignedTo: 42 }), /负责人/)
  await assert.rejects(client.updateWorkitem({ id: 'wid' }), /没有需要更新的内容/)
  assert.equal(calls.length, 0)
})

test('comments rewrite embedded images to anonymous oss urls', async () => {
  const { fetch, calls } = fakeFetch([
    { match: '/workitems/wid/comments', json: [
      { id: 'c1', content: '<p><img src="https://devops.aliyun.com/projex/api/workitem/file/url?fileIdentifier=f1"></p>', contentFormat: 'RICHTEXT', user: { name: '甲' }, gmtCreate: 1 },
    ] },
    { match: '/files/f1', json: { url: 'https://oss.example/comment.png' } },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const comments = await client.comments('wid')
  assert.match(comments[0].content, /https:\/\/oss\.example\/comment\.png/)
  assert.ok(!comments[0].content.includes('devops.aliyun.com'))
  assert.ok(calls.some((call) => call.url.endsWith('/workitems/wid/files/f1')))
})

test('flow endpoints support both editions', () => {
  const center = resolveConnection({ token: 'cfg', organizationId: 'org' }, {})
  assert.equal(center.flowPipelines, 'https://openapi-rdc.aliyuncs.com/oapi/v1/flow/organizations/org/pipelines')
  assert.equal(center.flowPipelineRuns('p/1'), 'https://openapi-rdc.aliyuncs.com/oapi/v1/flow/organizations/org/pipelines/p%2F1/runs')
  assert.equal(center.flowPipelineRun('p1', 'r1'), 'https://openapi-rdc.aliyuncs.com/oapi/v1/flow/organizations/org/pipelines/p1/runs/r1')
  const region = resolveConnection({ token: 'cfg', edition: 'region', baseUrl: 'https://region.example' }, {})
  assert.equal(region.flowPipelines, 'https://region.example/oapi/v1/flow/pipelines')
  assert.equal(region.flowPipelineRuns('p1'), 'https://region.example/oapi/v1/flow/pipelines/p1/runs')
  assert.equal(region.flowPipelineRun('p1', 'r1'), 'https://region.example/oapi/v1/flow/pipelines/p1/runs/r1')
})

test('pipelines list maps the documented Flow fields', async () => {
  const { fetch, calls } = fakeFetch([{
    match: '/oapi/v1/flow/organizations/o/pipelines?',
    json: [{ pipelineId: 101, pipelineName: '前端发布', createTime: 1700000000000, createAccountId: 'u1' }],
    headers: { 'x-total': '1' },
  }])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const result = await client.pipelines({ page: 1, perPage: 30 })
  assert.deepEqual(result, {
    items: [{ pipelineId: '101', pipelineName: '前端发布', createTime: 1700000000000, createAccountId: 'u1' }],
    total: 1,
    page: 1,
    perPage: 30,
  })
  assert.equal(calls[0].url, 'https://openapi-rdc.aliyuncs.com/oapi/v1/flow/organizations/o/pipelines?page=1&perPage=30')
  assert.equal(calls[0].init.method, 'GET')
})

test('pipeline runs enrich missing status from GetPipelineRun', async () => {
  const { fetch, calls } = fakeFetch([
    { match: '/pipelines/101/runs/9', json: {
      pipelineRunId: 9, pipelineId: 101, status: 'SUCCESS', startTime: 1000, endTime: 2000, triggerMode: 1, stages: [],
    } },
    { match: '/pipelines/101/runs?', json: [
      { pipelineRunId: 9, pipelineId: 101, startTime: 1000, endTime: 2000, triggerMode: 1, creatorAccountId: 'u1' },
    ], headers: { 'x-total': '1' } },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  const result = await client.pipelineRuns({ pipelineId: '101', page: 1, perPage: 10 })
  assert.deepEqual(result, {
    items: [{
      pipelineRunId: '9', pipelineId: '101', status: 'SUCCESS', startTime: 1000, endTime: 2000,
      triggerMode: 1, creatorAccountId: 'u1',
    }],
    total: 1,
    page: 1,
    perPage: 10,
  })
  assert.ok(calls.some((call) => call.url.endsWith('/pipelines/101/runs/9')))
})

test('pipeline run detail normalizes stages and jobs', async () => {
  const { fetch } = fakeFetch([{ match: '/pipelines/101/runs/9', json: {
    pipelineRunId: 9, pipelineId: 101, status: 'RUNNING', startTime: 1000, endTime: 0, triggerMode: 1,
    stages: [{
      index: 'Group0-Stage0',
      name: '构建',
      stageInfo: {
        status: 'RUNNING', startTime: 1100, endTime: 0,
        jobs: [{ id: 21212, name: '编译', status: 'SUCCESS', startTime: 1200, endTime: 1300, runnerStatus: 'ONLINE' }],
      },
    }],
  } }])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  assert.deepEqual(await client.pipelineRun({ pipelineId: '101', pipelineRunId: '9' }), {
    pipelineRunId: '9', pipelineId: '101', status: 'RUNNING', startTime: 1000, endTime: null,
    triggerMode: 1, creatorAccountId: '',
    stages: [{
      index: 'Group0-Stage0', name: '构建', status: 'RUNNING', startTime: 1100, endTime: null,
      jobs: [{ id: '21212', name: '编译', status: 'SUCCESS', startTime: 1200, endTime: 1300, runnerStatus: 'ONLINE' }],
    }],
  })
})

test('running a pipeline posts JSON params and returns the run id', async () => {
  const { fetch, calls } = fakeFetch([{ match: '/pipelines/101/runs', method: 'POST', json: 77 }])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  assert.deepEqual(await client.runPipeline({ pipelineId: '101', params: { envs: { ENV: 'test' } } }), {
    pipelineId: '101', pipelineRunId: '77',
  })
  assert.equal(calls[0].init.method, 'POST')
  assert.deepEqual(calls[0].body, { params: '{"envs":{"ENV":"test"}}' })
  await assert.rejects(client.runPipeline({ pipelineId: '101', params: [] }), /JSON 对象/)
  await assert.rejects(client.runPipeline({ pipelineId: '101', params: '{bad' }), /JSON/)
  assert.equal(calls.length, 1)
})

test('pipeline run permission errors keep the HTTP status', async () => {
  const { fetch } = fakeFetch([{ match: '/pipelines/101/runs', method: 'POST', status: 403, json: { errorMessage: 'denied' } }])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  await assert.rejects(client.runPipeline({ pipelineId: '101' }), (error) => {
    assert.equal(error.status, 403)
    assert.match(error.message, /权限|denied/)
    return true
  })
})

test('pipeline list permission errors keep the HTTP status', async () => {
  const { fetch } = fakeFetch([{ match: '/flow/organizations/o/pipelines?', status: 403, json: { errorCode: 'Forbidden', errorMessage: 'denied' } }])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  await assert.rejects(client.pipelines(), (error) => {
    assert.equal(error.status, 403)
    assert.equal(error.errorCode, 'Forbidden')
    return true
  })
})

test('flow capability check distinguishes denied from transient failures', () => {
  const denied = Object.assign(new Error('denied'), { status: 403 })
  assert.deepEqual(flowCapabilityFromError(denied), {
    available: false, provisional: false, error: '当前云效账号或令牌没有流水线权限',
  })
  assert.deepEqual(flowCapabilityFromError(Object.assign(new Error('未授权'), { status: 401 })), {
    available: false, provisional: false, error: '当前云效账号或令牌没有流水线权限',
  })
  assert.deepEqual(flowCapabilityFromError(Object.assign(new Error('rate limited'), { status: 429 })), {
    available: true, provisional: true, error: 'rate limited',
  })
  assert.deepEqual(flowCapabilityFromError(new Error('')), {
    available: true, provisional: true, error: '读取流水线权限失败',
  })
})

test('running a pipeline without params posts an empty body', async () => {
  const { fetch, calls } = fakeFetch([{ match: '/pipelines/101/runs', method: 'POST', json: 88 }])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  assert.deepEqual(await client.runPipeline({ pipelineId: '101' }), {
    pipelineId: '101', pipelineRunId: '88',
  })
  assert.deepEqual(calls[0].body, {})
})

test('OAuth 403（权限未同步）时回落到 PAT 重试一次', async () => {
  const headers = []
  const fetch = async (url, init = {}) => {
    headers.push(init.headers || {})
    if (init.headers?.authorization) {
      return new Response(
        JSON.stringify({ errorCode: 'InvalidPipeline.NotHavePipelinePermission', errorMessage: 'InvalidPipeline.NotHavePipelinePermission' }),
        { status: 403 },
      )
    }
    return new Response(JSON.stringify([{ pipelineId: 101, pipelineName: 'p' }]), {
      status: 200,
      headers: { 'x-total': '1' },
    })
  }
  const oauth = { getAccessToken: async () => 'oat-1' }
  const client = createClient({ token: 'pt-1', organizationId: 'o' }, { fetch, env: {}, oauth })
  const list = await client.pipelines()
  assert.equal(list.items.length, 1)
  assert.equal(headers.length, 2)
  assert.equal(headers[0].authorization, 'Bearer oat-1')
  assert.equal(headers[1]['x-yunxiao-token'], 'pt-1')
})

test('权限拒绝只回错误码时补成中文提示', async () => {
  const { fetch } = fakeFetch([
    { match: '/pipelines/101/runs', status: 403, json: { errorCode: 'InvalidPipeline.NotHavePipelinePermission' } },
  ])
  const client = createClient({ token: 't', organizationId: 'o' }, { fetch, env: {} })
  await assert.rejects(client.pipelineRuns({ pipelineId: '101' }), /没有该流水线权限/)
})
