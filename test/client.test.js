import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

// client.js 是浏览器模块：用假的 module loader 和 React 在 Node 里加载，只取纯函数做行为测试
let captured = null
globalThis.window = { __ModuleLoader__: { load(module) { captured = module } } }
await import('../client.js')

const stubReact = {
  createElement: () => null,
  useEffect: () => {},
  useRef: (value) => ({ current: value ?? null }),
  useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
}
const exported = captured.factory((name) => {
  if (name === 'react') return stubReact
  throw new Error(`unexpected module: ${name}`)
})
const { isHtml, hasRichMedia, editPatch, markdownToHtml, commentKind, mergePeople, mergeMemberOptions, assigneeOptionsWithFallback, emptyText, oauthSummary, oauthScopeText, flowStatusLabel, flowTriggerLabel, flowRunActive, parseFlowRunParams, htmlIsEmpty, mergeAttachmentFiles, attachmentUploadUrl, embedSrcOf } = exported.__test

test('client edit patch only submits changed fields', () => {
  const detail = { subject: '旧标题', description: '旧描述' }
  assert.deepEqual(editPatch(detail, { subject: ' 旧标题 ', description: '旧描述', assignedTo: '' }), {})
  assert.deepEqual(editPatch(detail, { subject: '新标题', description: '旧描述', assignedTo: 'u1' }), { subject: '新标题', assignedTo: 'u1' })
  assert.deepEqual(editPatch(detail, { subject: '旧标题', description: '新描述', assignedTo: '' }), { description: '新描述' })
})

test('client leaves an empty title to the server boundary', () => {
  assert.deepEqual(editPatch({ subject: '旧', description: 'x' }, { subject: '  ', description: 'x', assignedTo: '' }), { subject: '' })
})

test('rich text and rich media detection', () => {
  assert.equal(isHtml('<p>富文本</p>'), true)
  assert.equal(isHtml('# Markdown 标题'), false)
  assert.equal(hasRichMedia('<p><img src="https://x"></p>'), true)
  assert.equal(hasRichMedia('<table><tr><td>x</td></tr></table>'), true)
  assert.equal(hasRichMedia('<p>纯文字</p>'), false)
})

test('markdown renderer escapes html and keeps lists, bold and links', () => {
  const html = markdownToHtml('- **加粗** <script>alert(1)</script>\n\n[链接](https://example.com)')
  assert.match(html, /<ul><li><strong>加粗<\/strong> &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/li><\/ul>/)
  assert.match(html, /<p><a href="https:\/\/example\.com">链接<\/a><\/p>/)
})

test('rich text editor treats blank markup as an empty description', () => {
  assert.equal(htmlIsEmpty(''), true)
  assert.equal(htmlIsEmpty('<p><br></p>'), true)
  assert.equal(htmlIsEmpty('<p>&nbsp;</p>'), true)
  assert.equal(htmlIsEmpty('<p>需求描述</p>'), false)
  assert.equal(htmlIsEmpty('<ul><li>条目</li></ul>'), false)
  // 只有图片也算有内容，提交时会走上传并写回描述的流程
  assert.equal(htmlIsEmpty('<p><img src="https://oss.example/embed/f1"></p>'), false)
  assert.equal(htmlIsEmpty('<table><tr><td>x</td></tr></table>'), false)
})

test('attachment picker enforces count, size and duplicate limits', () => {
  const first = { name: '截图.png', size: 1024 }
  const second = { name: '说明.pdf', size: 2048 }
  const third = { name: '录屏.mp4', size: 1536 }
  const oversized = { name: '大文件.zip', size: 2049 }

  const accepted = mergeAttachmentFiles([first], [second], { maxCount: 2, maxBytes: 2048 })
  assert.deepEqual(accepted.files, [first, second])
  assert.equal(accepted.error, '')

  const rejected = mergeAttachmentFiles([first], [first, second, oversized, third], { maxCount: 2, maxBytes: 2048 })
  assert.deepEqual(rejected.files, [first, second])
  assert.match(rejected.error, /已在列表中/)
  assert.match(rejected.error, /超过 0 MB|超过/)
  assert.match(rejected.error, /最多上传 2 个附件/)
})

test('attachment upload url keeps the filename and org', () => {
  const url = attachmentUploadUrl('wid/1', '截图 1.png', 'org-1')
  assert.equal(url, '/api/yunxiao-taskboard/attachment?id=wid%2F1&name=%E6%88%AA%E5%9B%BE+1.png&orgId=org-1')
  assert.equal(attachmentUploadUrl('wid', 'a.txt', ''), '/api/yunxiao-taskboard/attachment?id=wid&name=a.txt')
})

test('create dialog wires the rich text editor and attachment upload', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /function RichTextEditor\(/)
  assert.match(source, /contentEditable: true/)
  assert.match(source, /formatType: 'RICHTEXT'/)
  assert.match(source, /uploadAttachmentFile\(created\.id, file, orgId\)/)
  assert.match(source, /'x-dsh-taskboard-action': 'attachment'/)
  // 粘贴图片插入描述，提交时上传并整体写回富文本
  assert.match(source, /data-yx-inline-id/)
  assert.match(source, /function prepareDescription\(/)
  assert.match(source, /function replaceInlineImages\(/)
  assert.match(source, /updateWorkitem', \{ id: created\.id, description: finalHtml, formatType: 'RICHTEXT'/)
})

test('embedded image src is read from the upload response html', () => {
  assert.equal(embedSrcOf('<img src="https://oss.example/embed/f1" />'), 'https://oss.example/embed/f1')
  assert.equal(embedSrcOf("<img alt='x' src='https://oss.example/embed/f2'>"), 'https://oss.example/embed/f2')
  assert.equal(embedSrcOf(''), '')
})

test('client builds the assignee filter from user ids', () => {
  const columns = [
    { cards: [{ assignee: '梁鑫焱', assigneeId: 'u1' }, { assignee: '张三', assigneeId: 'u2' }] },
    { cards: [{ assignee: '梁鑫焱', assigneeId: 'u1' }, { assignee: '未分配', assigneeId: '' }] },
  ]
  assert.deepEqual(mergePeople([{ id: 'u3', name: '李四' }], columns), [
    { id: 'u3', name: '李四' },
    { id: 'u1', name: '梁鑫焱' },
    { id: 'u2', name: '张三' },
  ])
  assert.deepEqual(mergePeople(undefined, columns), [{ id: 'u1', name: '梁鑫焱' }, { id: 'u2', name: '张三' }])
})

test('filtered empty board explains the assignee filter', () => {
  assert.equal(emptyText(null, [{ cards: [] }], '', 'u1'), '该负责人下暂无工作项')
  assert.equal(emptyText(null, [{ cards: [] }], 'EVXU-1', ''), '没有匹配的工作项')
  assert.equal(emptyText(null, [{ cards: [] }], '', ''), '这里还没有工作项')
})

test('missing token prompt offers OAuth login as well as PAT', () => {
  assert.equal(
    emptyText(new Error('未配置云效令牌，也未登录云效账号'), null, '', ''),
    '未配置云效令牌，请在插件设置里登录云效账号或填写令牌',
  )
})

test('OAuth status summary covers pending, connected, other site and expired states', () => {
  assert.equal(oauthSummary(null), '')
  assert.equal(oauthSummary({ pending: { startedAt: 1 }, connected: false }), '等待浏览器完成授权')
  assert.equal(oauthSummary({ connected: true, matchesBaseUrl: false, usable: false }), '授权属于其他站点，请在当前站点重新登录')
  assert.equal(oauthSummary({ connected: true, matchesBaseUrl: true, needsReauth: true, usable: false }), '授权已失效，请重新登录')
  assert.equal(oauthSummary({ connected: true, matchesBaseUrl: true, needsReauth: false, usable: true }), '已通过云效账号登录')
  assert.equal(oauthSummary({ connected: false, usable: false }), '尚未登录云效账号')
})

test('OAuth UI reminds users to grant project collaboration read/write permission', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /项目协作.*读写权限/)
})

test('OAuth scope text translates product codes and access levels', () => {
  assert.equal(
    oauthScopeText('app_stack:read assistanx:read base:read codeup:read flow:read packages:read projex:read_write test_hub:read'),
    '应用交付（只读）、云效 AI 助手（只读）、组织管理（只读）、代码管理（只读）、流水线（只读）、制品仓库（只读）、项目协作（读写）、测试管理（只读）',
  )
  assert.equal(oauthScopeText('projex:read unknown:read custom:read_write'), '项目协作（只读）、unknown（只读）、custom（读写）')
  assert.equal(oauthScopeText(''), '由云效账号权限决定')
  assert.equal(oauthScopeText(null), '由云效账号权限决定')
})

test('pipeline status, trigger labels and active state are presented in Chinese', () => {
  assert.equal(flowStatusLabel('SUCCESS'), '成功')
  assert.equal(flowStatusLabel('FAIL'), '失败')
  assert.equal(flowStatusLabel('RUNNING'), '运行中')
  assert.equal(flowStatusLabel('WAITING'), '等待中')
  assert.equal(flowStatusLabel('CANCELED'), '已取消')
  assert.equal(flowStatusLabel('UNKNOWN_X'), 'UNKNOWN_X')
  assert.equal(flowTriggerLabel(1), '人工触发')
  assert.equal(flowTriggerLabel(2), '定时触发')
  assert.equal(flowTriggerLabel(3), '代码提交触发')
  assert.equal(flowTriggerLabel(5), '流水线触发')
  assert.equal(flowTriggerLabel(6), 'Webhook 触发')
  assert.equal(flowTriggerLabel(99), '模式 99')
  assert.equal(flowRunActive({ status: 'RUNNING' }), true)
  assert.equal(flowRunActive({ status: 'WAITING' }), true)
  assert.equal(flowRunActive({ status: 'SUCCESS' }), false)
})

test('flow run params accepts a JSON object and rejects invalid input', () => {
  assert.equal(parseFlowRunParams(''), null)
  assert.equal(parseFlowRunParams('   '), null)
  assert.deepEqual(parseFlowRunParams('{"envs":{"ENV":"test"}}'), { envs: { ENV: 'test' } })
  assert.throws(() => parseFlowRunParams('{bad'), /合法的 JSON 对象/)
  assert.throws(() => parseFlowRunParams('[]'), /JSON 对象/)
  assert.throws(() => parseFlowRunParams('null'), /JSON 对象/)
})

test('board and pipelines switch through a shared tab bar', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /function FeatureTabs\(/)
  assert.match(source, /role: 'tablist'/)
  assert.match(source, /role: 'tab'/)
  assert.match(source, /aria-selected/)
  assert.doesNotMatch(source, /返回看板/)
  assert.doesNotMatch(source, /yx-flow-entry/)
})

test('assignee options include project members regardless of active filters', () => {
  assert.deepEqual(mergeMemberOptions([{ id: 'u1', name: '梁鑫焱' }], [
    { id: 'u1', name: '梁鑫焱' }, { id: 'u2', name: '张三' },
  ]), [{ id: 'u1', name: '梁鑫焱' }, { id: 'u2', name: '张三' }])
  assert.deepEqual(mergeMemberOptions(undefined, [{ id: 'u2', name: '张三' }]), [{ id: 'u2', name: '张三' }])
})

test('remembered assignee keeps a labeled option when no longer in the member list', () => {
  const members = [{ id: 'u1', name: '梁鑫焱' }]
  assert.equal(assigneeOptionsWithFallback(members, 'u1', '梁鑫焱'), members)
  assert.deepEqual(assigneeOptionsWithFallback(members, 'u9', '旧负责人'), [
    { id: 'u9', name: '旧负责人' }, { id: 'u1', name: '梁鑫焱' },
  ])
  assert.deepEqual(assigneeOptionsWithFallback(members, 'u9', ''), [
    { id: 'u9', name: 'u9' }, { id: 'u1', name: '梁鑫焱' },
  ])
  assert.deepEqual(assigneeOptionsWithFallback(members, '', ''), members)
})

test('comment renderer prefers contentFormat and falls back to content sniffing', () => {
  assert.equal(commentKind({ content: '  ', format: 'MARKDOWN' }), 'empty')
  assert.equal(commentKind({ content: '<p>富文本</p>', format: 'RICHTEXT' }), 'html')
  assert.equal(commentKind({ content: '# 标题', format: 'MARKDOWN' }), 'markdown')
  // 格式明确时不再按内容猜：Markdown 里的 HTML 片段仍按 Markdown 转义
  assert.equal(commentKind({ content: '<div>代码里提到 div</div>', format: 'MARKDOWN' }), 'markdown')
  assert.equal(commentKind({ content: '<p>无格式字段</p>' }), 'html')
  assert.equal(commentKind({ content: '无格式纯文本' }), 'markdown')
})
