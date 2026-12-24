window.__ModuleLoader__.load({
  id: 'dsh-yunxiao-taskboard',
  factory(require) {
    const React = require('react')
    const { useEffect, useRef, useState } = React
    const h = React.createElement
    const SPACE_KEY = 'yunxiao.spaceId'
    // 筛选也记住：优先级全局一份；负责人 userId 是项目维度的，按项目分开记（yunxiao.assignee.<spaceId>）
    const PRIORITY_KEY = 'yunxiao.priority'
    const ASSIGNEE_PREFIX = 'yunxiao.assignee.'
    const ASSIGNEE_NAME_PREFIX = 'yunxiao.assigneeName.'
    // 组织与类别也各自记住；搜索输入框是临时输入，不缓存
    const ORG_KEY = 'yunxiao.orgId'
    const CATEGORY_KEY = 'yunxiao.category'
    const assigneeKey = (spaceId) => ASSIGNEE_PREFIX + spaceId
    const assigneeNameKey = (spaceId) => ASSIGNEE_NAME_PREFIX + spaceId
    // 状态列颜色按名字取；云端改状态名就回落到默认灰
    const STATUS_COLORS = {
      待处理: '#b4791f', 待确认: '#b4791f', 再次打开: '#c2543f',
      设计中: '#2f6bb8', 开发中: '#2f6bb8', 测试中: '#5f7fb0', 处理中: '#2f6bb8',
      已完成: '#2f8a5f', 已修复: '#2f8a5f',
      已取消: '#8a8a8a', 已关闭: '#8a8a8a', 暂不修复: '#8a8a8a',
    }
    const PRIORITY_COLORS = { 紧急: '#bd5f4e', 高: '#c98d4a', 中: '#5e7fa6', 低: '#b0a894' }
    const PRIORITIES = [{ id: 'urgent', label: '紧急' }, { id: 'high', label: '高' }, { id: 'medium', label: '中' }, { id: 'low', label: '低' }]
    const OAUTH_SCOPE_PRODUCTS = {
      app_stack: '应用交付',
      assistanx: '云效 AI 助手',
      base: '组织管理',
      codeup: '代码管理',
      flow: '流水线',
      packages: '制品仓库',
      projex: '项目协作',
      test_hub: '测试管理',
    }
    // 只有还没进入流程的状态才给「处理」入口
    const OPEN_STATUSES = new Set(['待处理', '待确认', '再次打开'])
    // 列宽下限：再窄卡片标题就会一字一行，宁可横向滚动
    const COLUMN_MIN_WIDTH = 192
    const PHASE_LABEL = { Req: { start: '开发中', pushed: '测试中' }, Bug: { start: '处理中', pushed: '已修复' } }
    // 与 Host 侧 ATTACHMENT_LIMITS 保持一致；前端先拦住明显超限的选择
    const MAX_ATTACHMENT_COUNT = 5
    const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

    function Icon({ size = 16 } = {}) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': true,
      }, h('rect', { x: 3, y: 3, width: 18, height: 18, rx: 2 }), h('path', { d: 'M8 7v10M12 7v6M16 7v8' }))
    }

    async function rpc(method, args, extraHeaders) {
      const response = await fetch('/api/yunxiao-taskboard', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...extraHeaders },
        body: JSON.stringify({ method, args }),
      })
      const text = await response.text()
      let payload
      try {
        payload = JSON.parse(text)
      } catch {
        const detail = text.trim().slice(0, 160)
        throw new Error(`服务器返回了非 JSON 响应 (HTTP ${response.status})${detail ? `：${detail}` : ''}`)
      }
      if (!payload.ok) {
        const error = new Error(payload.error || '请求失败')
        if (payload.status != null) error.status = payload.status
        if (payload.errorCode) error.errorCode = payload.errorCode
        throw error
      }
      return payload.value
    }

    function formatTime(value, dateOnly) {
      if (value == null || value === '') return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      const pad = (n) => String(n).padStart(2, '0')
      // 非本年日期带上年份，否则看不出是哪年；卡片上跨年日期只留日期，详情里仍给完整时间
      if (date.getFullYear() !== new Date().getFullYear()) {
        const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
        return dateOnly ? day : `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`
      }
      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    function emptyText(error, columns, q, assignee) {
      const message = error?.message || ''
      if (message.includes('令牌')) return '未配置云效令牌，请在插件设置里登录云效账号或填写令牌'
      if (message.includes('组织 ID')) return '未配置组织 ID，请在插件设置里填写'
      if (error) return message
      if (!columns) return ''
      if (columns.reduce((n, col) => n + col.cards.length, 0)) return ''
      if (q) return '没有匹配的工作项'
      if (assignee) return '该负责人下暂无工作项'
      return '这里还没有工作项'
    }

    function oauthSummary(status) {
      if (!status) return ''
      if (status.pending) return '等待浏览器完成授权'
      if (status.connected && !status.matchesBaseUrl) return '授权属于其他站点，请在当前站点重新登录'
      if (status.connected && status.needsReauth) return '授权已失效，请重新登录'
      if (status.connected && status.usable) return '已通过云效账号登录'
      if (status.connected) return '授权不可用，请重新登录'
      return '尚未登录云效账号'
    }

    function oauthScopeText(scope) {
      const parts = String(scope ?? '').trim().split(/\s+/).filter(Boolean)
      if (!parts.length) return '由云效账号权限决定'
      return parts.map((part) => {
        const split = part.indexOf(':')
        if (split < 0) return part
        const product = part.slice(0, split)
        const access = part.slice(split + 1)
        const name = OAUTH_SCOPE_PRODUCTS[product] || product
        const level = access === 'read' ? '只读' : access === 'read_write' ? '读写' : access
        return `${name}（${level}）`
      }).join('、')
    }

    const FLOW_STATUS_LABELS = {
      SUCCESS: '成功', FAIL: '失败', RUNNING: '运行中', WAITING: '等待中',
      CANCELED: '已取消', CANCELLED: '已取消', SKIPPED: '已跳过',
    }
    const FLOW_TRIGGER_LABELS = {
      1: '人工触发', 2: '定时触发', 3: '代码提交触发', 5: '流水线触发', 6: 'Webhook 触发',
    }

    function flowStatusLabel(status) {
      const key = String(status || '').trim().toUpperCase()
      return FLOW_STATUS_LABELS[key] || status || '未知'
    }

    function flowTriggerLabel(mode) {
      if (mode === undefined || mode === null || mode === '') return '未知'
      return FLOW_TRIGGER_LABELS[Number(mode)] || `模式 ${mode}`
    }

    function flowRunActive(run) {
      const status = String(run?.status || '').trim().toUpperCase()
      return status === 'RUNNING' || status === 'WAITING'
    }

    function formatDuration(ms) {
      if (!Number.isFinite(ms) || ms < 0) return ''
      const seconds = Math.round(ms / 1000)
      if (seconds < 60) return `${seconds} 秒`
      const minutes = Math.floor(seconds / 60)
      return `${minutes} 分 ${seconds % 60} 秒`
    }

    // 负责人下拉用用户 ID 作值：云效的负责人条件只认 ID，传姓名会匹配 0 条
    function mergePeople(known, columns) {
      const next = Array.isArray(known) ? known.slice() : []
      const seen = new Set(next.map((person) => person.id))
      for (const col of columns || []) {
        for (const card of col.cards || []) {
          if (!card.assigneeId || seen.has(card.assigneeId)) continue
          seen.add(card.assigneeId)
          next.push({ id: card.assigneeId, name: card.assignee || card.assigneeId })
        }
      }
      return next
    }

    // 负责人下拉要独立于当前筛选：项目成员全部进选项，避免恢复的负责人找不到 option
    function mergeMemberOptions(known, members) {
      return mergePeople(known, [{
        cards: (members || []).map((member) => ({ assigneeId: member.id, assignee: member.name })),
      }])
    }

    // 记住的负责人已不在选项里（如已退出项目）时补一个代表该筛选的选项，显示上次记住的名字
    function assigneeOptionsWithFallback(people, savedId, savedName) {
      if (!savedId || people.some((person) => person.id === savedId)) return people
      return [{ id: savedId, name: savedName || savedId }, ...people]
    }

    // 版本文案优先级：升级完成 > 已升级待重启 > 有新版 > 当前版本
    function versionLabel(info, state) {
      if (state?.status === 'done') return `已升级到 v${state.version}，重启 DSH 生效`
      if (info.pendingRestart) return `v${info.current} · 重启 DSH 生效`
      if (info.updateAvailable) return `v${info.current} → v${info.latest}`
      return `v${info.current}`
    }

    function versionTitle(info, state) {
      if (state?.status === 'failed') return `升级失败：${state.error}`
      if (state?.status === 'done') return '重启 DSH 后新版本生效'
      if (info.updateAvailable && !info.canUpdate) {
        return info.linked
          ? '本地开发安装，请用 pnpm 更新依赖'
          : '当前环境不支持一键升级，请在插件页或 DSH Desktop 升级'
      }
      return '插件版本'
    }

    // 右上角版本标记：平时显示当前版本，有新版时显示最新版号 + 一键升级
    function VersionBadge({ info, state, onUpgrade }) {
      if (!info) return null
      const upgrading = state?.status === 'running'
      const done = state?.status === 'done'
      const failed = state?.status === 'failed'
      return h('span', {
        title: versionTitle(info, state),
        style: {
          display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none',
          fontSize: 11.5, color: failed ? 'var(--m-err)' : 'var(--m-muted)', whiteSpace: 'nowrap',
        },
      },
        h('span', null, versionLabel(info, state)),
        failed ? h('span', null, '升级失败') : null,
        info.updateAvailable && info.canUpdate && !done ? h('button', {
          type: 'button', onClick: onUpgrade, disabled: upgrading,
          title: `升级到 v${info.latest}`,
          style: {
            border: 0, borderRadius: 999, padding: '2px 10px', fontSize: 11.5,
            background: 'var(--m-primary)', color: 'var(--m-primary-ink)', cursor: upgrading ? 'default' : 'pointer',
            opacity: upgrading ? 0.65 : 1,
          },
        }, upgrading ? '升级中…' : '升级') : null)
    }

    // 台账行：没有卡片容器，靠一根横线分隔；hover（或触屏常显）时才露出流转/处理
    function Card({ card, statuses, error, workspaces, canProcess, pickerOpen, dragging, onLoadStatuses, onToggleWorkspaces, onProcess, onMove, onOpen, onDragStart, onDragEnd }) {
      const [hover, setHover] = useState(false)
      const showActions = hover || !!statuses || pickerOpen
      return h('article', {
        className: 'yx-row',
        draggable: true,
        style: { opacity: dragging ? 0.45 : 1, cursor: 'grab' },
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        onClick: () => onOpen(card),
        onDragStart: (event) => {
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('text/plain', card.id)
          onDragStart(card)
        },
        onDragEnd,
      },
        h('div', { className: 'yx-r1' },
          h('span', { className: 'yx-serial' }, card.serialNumber), // taste-skill-ignore: 工作项编号用等宽字体，扫视对齐（app-screens ID 规范）
          h('span', { className: 'yx-time' }, formatTime(card.updatedAt, true))),
        h('div', { className: 'yx-title' }, card.subject || '(无标题)'),
        h('div', { className: 'yx-meta' },
          h('span', { className: 'yx-who' },
            h('span', { className: 'yx-ava', 'aria-hidden': true }, (card.assignee || '?').slice(0, 1)),
            card.assignee || '未分配'),
          card.priority ? h('span', { className: 'yx-prio' },
            h('span', { className: 'yx-pd', style: { background: PRIORITY_COLORS[card.priority] || '#b0a894' } }),
            card.priority) : null,
          h('span', { className: 'yx-acts', style: { opacity: showActions ? 1 : undefined, pointerEvents: showActions ? 'auto' : undefined } },
            h('button', {
              type: 'button', className: 'yx-act',
              onClick: (event) => { event.stopPropagation(); onLoadStatuses(card) },
            }, statuses ? '收起' : '流转'),
            canProcess ? h('button', {
              type: 'button', className: 'yx-act',
              onClick: (event) => { event.stopPropagation(); onToggleWorkspaces(card) },
            }, pickerOpen ? '取消' : '处理') : null)),
        pickerOpen ? h('select', {
          className: 'yx-inline-select', value: '', autoFocus: true,
          onClick: (event) => event.stopPropagation(),
          onChange: (event) => event.target.value && onProcess(card, event.target.value),
        },
          h('option', { value: '' }, workspaces.length ? '选择工作区' : '没有可用的工作区'),
          workspaces.map((workspace) => h('option', { key: workspace.workspaceId, value: workspace.workspaceId },
            `${workspace.title} · ${workspace.path.split('/').slice(-1)[0]}`))) : null,
        statuses ? h('select', {
          className: 'yx-inline-select', value: '',
          onClick: (event) => event.stopPropagation(),
          onChange: (event) => event.target.value && onMove(card, event.target.value),
        },
          h('option', { value: '' }, '选择目标状态'),
          statuses.map((status) => h('option', { key: status.id, value: status.id }, status.name))) : null,
        error ? h('div', { className: 'yx-error' }, error) : null)
    }

    // 云效描述是富文本（含内联图片）。只保留排版标签，去掉脚本类节点和事件属性。
    const RICH_TAGS = new Set([
      'P', 'DIV', 'SPAN', 'BR', 'HR', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'SUB', 'SUP',
      'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'CODE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
      'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'COLGROUP', 'COL',
      'A', 'IMG', 'FIGURE', 'FIGCAPTION', 'STRIKE',
    ])
    const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'FORM', 'INPUT', 'BUTTON'])
    const KEEP_ATTRS = new Set([
      'href', 'src', 'alt', 'title', 'width', 'height',
      'colspan', 'rowspan', 'align', 'valign', 'target', 'rel', 'loading',
    ])
    // 保留 style 会让成员可写的评论注入全屏 CSS，样式统一由下面按标签补
    const HTML_TAG = /<\/?[a-z][^>]*>/i

    function isHtml(text) {
      return HTML_TAG.test(String(text ?? ''))
    }

    // 富文本重新排版成 Markdown 会丢图片/表格等，保存前需要用户确认
    function hasRichMedia(html) {
      return /<(img|table|video|figure|iframe)\b/i.test(String(html ?? ''))
    }

    function sanitizeHtml(html) {
      if (!html) return ''
      const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html')
      const clean = (node) => {
        for (const child of [...node.children]) {
          if (DROP_TAGS.has(child.tagName)) { child.remove(); continue }
          if (!RICH_TAGS.has(child.tagName)) {
            clean(child)
            child.replaceWith(...child.childNodes)
            continue
          }
          for (const attribute of [...child.attributes]) {
            const name = attribute.name.toLowerCase()
            if (name.startsWith('on') || !KEEP_ATTRS.has(name)) child.removeAttribute(attribute.name)
            else if ((name === 'href' || name === 'src') && !/^(https?:\/\/|\/|#)/i.test(attribute.value.trim())) child.removeAttribute(attribute.name)
          }
          if (child.tagName === 'A') {
            child.setAttribute('target', '_blank')
            child.setAttribute('rel', 'noreferrer')
          }
          if (child.tagName === 'IMG') {
            // 粘进来的本地图片只有 data: 地址，发不到云效，直接丢掉而不是留一个破图
            if (!child.getAttribute('src')) { child.remove(); continue }
            child.setAttribute('loading', 'lazy')
            child.style.maxWidth = '100%'
            child.style.height = 'auto'
            child.style.borderRadius = '6px'
            child.style.cursor = 'zoom-in'
          }
          if (['TD', 'TH'].includes(child.tagName)) {
            child.style.border = child.style.border || '1px solid var(--m-line)'
            child.style.padding = child.style.padding || '4px 8px'
          }
          clean(child)
        }
      }
      clean(doc.body)
      return doc.body.innerHTML
    }

    function markdownToHtml(markdown) {
      const escape = (text) => text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
      const inline = (text) => escape(text)
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*]+)\*/g, '<em>$1</em>')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>')
      const blocks = []
      let paragraph = []
      let list = []
      const flushParagraph = () => {
        if (paragraph.length) blocks.push(`<p>${inline(paragraph.join(' '))}</p>`)
        paragraph = []
      }
      const flushList = () => {
        if (list.length) blocks.push(`<ul>${list.map((item) => `<li>${inline(item)}</li>`).join('')}</ul>`)
        list = []
      }
      for (const line of String(markdown || '').replace(/\r\n?/g, '\n').split('\n')) {
        const heading = /^(#{1,6})\s+(.+)$/.exec(line)
        const item = /^\s*[-*+]\s+(.+)$/.exec(line)
        if (!line.trim() || heading || item) {
          flushParagraph()
          if (!item) flushList()
          if (heading) blocks.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`)
          if (item) list.push(item[1])
        } else {
          flushList()
          paragraph.push(line)
        }
      }
      flushParagraph()
      flushList()
      return blocks.join('') || '<p>（无描述）</p>'
    }

    // 评论可能是 Markdown 也可能是云效富文本；先按 contentFormat 判定，缺失时才看内容
    function commentKind(comment) {
      const content = String(comment?.content ?? '')
      if (!content.trim()) return 'empty'
      if (comment?.format === 'RICHTEXT') return 'html'
      if (comment?.format === 'MARKDOWN') return 'markdown'
      return isHtml(content) ? 'html' : 'markdown'
    }

    function commentHtml(comment) {
      const kind = commentKind(comment)
      if (kind === 'empty') return '<p>（无内容）</p>'
      const content = String(comment?.content ?? '')
      return sanitizeHtml(kind === 'html' ? content : markdownToHtml(content))
    }

    // 只提交改过的字段，避免把未触碰的富文本描述覆盖成纯文本
    function editPatch(detail, form) {
      const patch = {}
      const subject = String(form?.subject ?? '').trim()
      if (subject !== String(detail?.subject ?? '').trim()) patch.subject = subject
      if (form?.description !== (detail?.description ?? '')) patch.description = form?.description ?? ''
      if (form?.assignedTo) patch.assignedTo = form.assignedTo
      return patch
    }

    function formatSize(bytes) {
      if (!bytes && bytes !== 0) return ''
      if (bytes < 1024) return `${bytes} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
      return `${(bytes / 1024 / 1024).toFixed(1)} MB`
    }

    // 描述里粘贴的图片先存成浏览器临时地址，提交时上传云效换成永久嵌入地址
    const INLINE_IMAGE_PREFIX = 'https://yx-inline.invalid/'

    // 富文本编辑器只把排版标签发出去；空白段落视为没有描述，图片/表格等媒体算有内容
    function htmlIsEmpty(html) {
      const source = String(html ?? '')
      if (/<(img|hr|table|video|iframe)\b/i.test(source)) return false
      const text = source
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;|&#160;/gi, ' ')
        .trim()
      return !text
    }

    function inlineImageIdOf(src) {
      const value = String(src ?? '')
      return value.startsWith(INLINE_IMAGE_PREFIX) ? value.slice(INLINE_IMAGE_PREFIX.length) : ''
    }

    function escapeHtmlText(text) {
      return String(text ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
    }

    function embedSrcOf(html) {
      const match = /<img\b[^>]*\bsrc=["']([^"']+)["']/i.exec(String(html ?? ''))
      return match ? match[1] : ''
    }

    // 富文本里的粘贴图片不能直接提交（blob:/data: 地址云效打不开）：先换成占位地址再消毒，
    // 返回待上传的图片列表，上传成功后把占位地址替换成云效的永久嵌入地址。
    function prepareDescription(html, files) {
      const source = String(html ?? '')
      if (!source) return { html: '', images: [] }
      const doc = new DOMParser().parseFromString(`<div>${source}</div>`, 'text/html')
      const images = []
      const seen = new Set()
      for (const image of doc.querySelectorAll('img[data-yx-inline-id]')) {
        const id = image.getAttribute('data-yx-inline-id') || ''
        const file = files?.get?.(id)
        if (!file) { image.remove(); continue }
        image.setAttribute('src', `${INLINE_IMAGE_PREFIX}${id}`)
        image.removeAttribute('data-yx-inline-id')
        if (!seen.has(id)) {
          seen.add(id)
          images.push({ id, file })
        }
      }
      return { html: sanitizeHtml(doc.body.innerHTML), images }
    }

    function stripInlineImages(html) {
      const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html')
      for (const image of doc.querySelectorAll('img')) {
        if (inlineImageIdOf(image.getAttribute('src'))) image.remove()
      }
      return doc.body.innerHTML
    }

    function replaceInlineImages(html, urls) {
      const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html')
      for (const image of doc.querySelectorAll('img')) {
        const id = inlineImageIdOf(image.getAttribute('src'))
        if (!id) continue
        const url = urls.get(id)
        if (url) image.setAttribute('src', url)
        else image.remove()
      }
      return doc.body.innerHTML
    }

    // 选择附件：去重、数量上限和单文件上限都在这里统一判断，返回可直接展示的错误
    function mergeAttachmentFiles(existing, incoming, { maxCount = MAX_ATTACHMENT_COUNT, maxBytes = MAX_ATTACHMENT_BYTES } = {}) {
      const files = Array.isArray(existing) ? existing.slice() : []
      const errors = []
      const seen = new Set(files.map((file) => `${file.name}:${file.size}`))
      for (const file of incoming || []) {
        if (!file) continue
        const key = `${file.name}:${file.size}`
        if (seen.has(key)) {
          errors.push(`${file.name} 已在列表中`)
          continue
        }
        if (file.size > maxBytes) {
          errors.push(`${file.name} 超过 ${Math.round(maxBytes / 1024 / 1024)} MB`)
          continue
        }
        if (files.length >= maxCount) {
          errors.push(`最多上传 ${maxCount} 个附件，其他文件未加入`)
          break
        }
        seen.add(key)
        files.push(file)
      }
      return { files, error: errors.join('；') }
    }

    function attachmentUploadUrl(id, name, orgId) {
      const params = new URLSearchParams({ id: String(id), name: String(name) })
      if (orgId) params.set('orgId', orgId)
      return `/api/yunxiao-taskboard/attachment?${params.toString()}`
    }

    // 文件本体作为请求体直传 Host；Host 再以 multipart 转给云效，令牌不进页面
    async function uploadAttachmentFile(id, file, orgId) {
      const response = await fetch(attachmentUploadUrl(id, file.name, orgId), {
        method: 'POST',
        headers: {
          'content-type': file.type || 'application/octet-stream',
          'x-dsh-taskboard-action': 'attachment',
        },
        body: file,
      })
      const text = await response.text()
      let payload
      try {
        payload = JSON.parse(text)
      } catch {
        const detail = text.trim().slice(0, 160)
        throw new Error(`服务器返回了非 JSON 响应 (HTTP ${response.status})${detail ? `：${detail}` : ''}`)
      }
      if (!payload.ok) throw new Error(payload.error || '附件上传失败')
      return payload.value
    }

    const RICH_TOOLBAR = [
      { label: '粗', title: '加粗', command: 'bold', style: { fontWeight: 700 } },
      { label: '斜', title: '斜体', command: 'italic', style: { fontStyle: 'italic' } },
      { label: '下', title: '下划线', command: 'underline', style: { textDecoration: 'underline' } },
      { label: '删', title: '删除线', command: 'strikeThrough', style: { textDecoration: 'line-through' } },
      { label: '标题', title: '小标题', command: 'formatBlock', value: 'H3' },
      { label: '列表', title: '无序列表', command: 'insertUnorderedList' },
      { label: '1.', title: '有序列表', command: 'insertOrderedList' },
      { label: '引用', title: '引用', command: 'formatBlock', value: 'BLOCKQUOTE' },
      { label: '代码', title: '代码块', command: 'formatBlock', value: 'PRE' },
    ]

    // 轻量富文本：contentEditable + 浏览器原生编辑命令，不引入编辑器依赖
    function RichTextEditor({ onChange, onInlineImage, placeholder }) {
      const editorRef = useRef(null)
      const savedRange = useRef(null)
      const objectUrls = useRef([])
      const [linkOpen, setLinkOpen] = useState(false)
      const [linkUrl, setLinkUrl] = useState('')
      const [linkError, setLinkError] = useState('')

      // 弹窗关闭时释放粘贴图片的临时地址
      useEffect(() => () => {
        for (const url of objectUrls.current) URL.revokeObjectURL(url)
        objectUrls.current = []
      }, [])

      function run(command, value) {
        const editor = editorRef.current
        if (!editor) return
        editor.focus()
        document.execCommand(command, false, value ?? null)
        onChange(editor.innerHTML)
      }

      // 打开链接输入框会转移焦点，先记住编辑器里的选区
      function openLink() {
        const editor = editorRef.current
        const selection = window.getSelection()
        savedRange.current = null
        if (editor && selection && selection.rangeCount) {
          const range = selection.getRangeAt(0)
          if (editor.contains(range.commonAncestorContainer)) savedRange.current = range.cloneRange()
        }
        setLinkUrl('')
        setLinkError('')
        setLinkOpen(true)
      }

      function applyLink() {
        const url = linkUrl.trim()
        if (!/^https?:\/\//i.test(url)) {
          setLinkError('链接必须以 http:// 或 https:// 开头')
          return
        }
        const editor = editorRef.current
        const selection = window.getSelection()
        if (savedRange.current && selection) {
          selection.removeAllRanges()
          selection.addRange(savedRange.current)
        }
        editor.focus()
        if (!selection || selection.isCollapsed) {
          // 没有选中文本时插入一个可点击的链接文本，而不是无声失败
          document.execCommand('insertHTML', false, `<a href="${escapeHtmlText(url)}">${escapeHtmlText(url)}</a>`)
        } else {
          document.execCommand('createLink', false, url)
        }
        setLinkOpen(false)
        onChange(editor.innerHTML)
      }

      return h('div', { className: 'yx-rte' },
        h('div', { className: 'yx-rte-toolbar', role: 'toolbar', 'aria-label': '描述格式' },
          RICH_TOOLBAR.map((item) => h('button', {
            key: item.title,
            type: 'button',
            className: 'yx-rte-btn',
            title: item.title,
            'aria-label': item.title,
            // 按下按钮时不要抢走编辑器选区，否则命令作用不到选中文本
            onMouseDown: (event) => event.preventDefault(),
            onClick: () => run(item.command, item.value),
            style: item.style,
          }, item.label)),
          h('button', {
            type: 'button', className: 'yx-rte-btn', title: '插入链接', 'aria-label': '插入链接',
            onMouseDown: (event) => event.preventDefault(),
            'aria-expanded': linkOpen,
            onClick: () => (linkOpen ? setLinkOpen(false) : openLink()),
          }, '链接'),
          h('button', {
            type: 'button', className: 'yx-rte-btn', title: '清除格式', 'aria-label': '清除格式',
            onMouseDown: (event) => event.preventDefault(),
            onClick: () => run('removeFormat'),
          }, '清除')),
        linkOpen ? h('div', { className: 'yx-rte-linkrow' },
          h('input', {
            value: linkUrl, autoFocus: true, placeholder: 'https://example.com', 'aria-label': '链接地址',
            onChange: (event) => { setLinkUrl(event.target.value); setLinkError('') },
            onKeyDown: (event) => {
              if (event.key === 'Enter') { event.preventDefault(); applyLink() }
              if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); setLinkOpen(false) }
            },
            style: { ...fieldStyle, flex: 1, minWidth: 120, padding: '4px 8px' },
          }),
          h('button', { type: 'button', className: 'yx-rte-btn', onClick: applyLink }, '插入'),
          h('button', { type: 'button', className: 'yx-rte-btn', onClick: () => setLinkOpen(false) }, '取消'),
          linkError ? h('span', { role: 'alert', style: { color: 'var(--m-err)', fontSize: 11.5, flexBasis: '100%' } }, linkError) : null) : null,
        h('div', {
          ref: editorRef,
          className: 'yx-rte-body',
          contentEditable: true,
          suppressContentEditableWarning: true,
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': '描述',
          'data-placeholder': placeholder || '填写描述…',
          onInput: (event) => onChange(event.currentTarget.innerHTML),
          // 粘贴截图直接在描述里排版；附件列表只放单独选择或拖入的文件
          onPaste: (event) => {
            const files = Array.from(event.clipboardData?.files || []).filter((file) => String(file.type || '').startsWith('image/'))
            if (!files.length || !onInlineImage) return
            event.preventDefault()
            const editor = editorRef.current
            if (!editor) return
            editor.focus()
            for (const file of files) {
              const id = globalThis.crypto?.randomUUID?.() || `img-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
              if (!onInlineImage(id, file)) continue
              const url = URL.createObjectURL(file)
              objectUrls.current.push(url)
              document.execCommand('insertHTML', false, `<img src="${url}" data-yx-inline-id="${id}" alt="${escapeHtmlText(file.name)}">`)
            }
            onChange(editor.innerHTML)
          },
        }))
    }

    function Alert({ message, tone }) {
      const warning = tone === 'warning'
      return h('div', {
        role: warning ? 'status' : 'alert',
        style: warning
          ? { color: 'var(--m-warn)', background: 'var(--m-warn-bg)', border: '1px solid var(--m-warn-line)', borderRadius: 8, padding: '8px 10px', fontSize: 13 }
          : { color: 'var(--m-err)', background: 'var(--m-err-bg)', borderRadius: 8, padding: '8px 10px', fontSize: 13 },
      }, message)
    }

    const FILE_KIND_LABEL = { image: '图片', video: '视频', file: '文件' }

    function attachmentHref(detail, file) {
      const query = `id=${encodeURIComponent(detail.id)}&fileId=${encodeURIComponent(file.id)}&name=${encodeURIComponent(file.name)}`
      return `/api/yunxiao-taskboard/file?${query}`
    }

    // 详情阅读态：字段 + 描述 + 附件
    function ReadView({ detail, rows, onPreviewFile }) {
      return h('div', null,
        h('h2', { style: { margin: '0 0 14px', fontSize: 16.5, lineHeight: 1.45, fontWeight: 650 } }, detail.subject || '(无标题)'),
        h('dl', {
          style: { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '7px 14px', margin: '0 0 16px', fontSize: 13 },
        },
          rows.flatMap(([label, value]) => [
            h('dt', { key: `k-${label}`, style: { color: 'var(--m-muted)' } }, label),
            h('dd', { key: `v-${label}`, style: { margin: 0, color: 'var(--m-ink)' } }, value),
          ])),
        h('div', { style: { fontSize: 12, color: 'var(--m-muted)', marginBottom: 6 } }, '描述'),
        h('div', {
          style: {
            wordBreak: 'break-word', fontSize: 13.5, color: 'var(--m-ink)', lineHeight: 1.65,
            background: 'var(--m-soft)', border: '1px solid var(--m-line-soft)', borderRadius: 8, padding: '10px 12px',
            overflowX: 'auto',
          },
          dangerouslySetInnerHTML: {
            __html: detail.descriptionHtml && isHtml(detail.descriptionHtml)
              ? sanitizeHtml(detail.descriptionHtml)
              : sanitizeHtml(markdownToHtml(detail.description)),
          },
        }),
        detail.attachments && detail.attachments.length ? h('div', null,
          h('div', { style: { fontSize: 12, color: 'var(--m-muted)', margin: '16px 0 6px' } }, `附件 ${detail.attachments.length}`),
          detail.attachments.map((file) => {
            const kind = FILE_KIND_LABEL[file.kind] ? file.kind : 'file'
            const previewable = !!file.url && (kind === 'image' || kind === 'video')
            const href = file.url ? attachmentHref(detail, file) : undefined
            return h(href ? 'a' : 'div', {
              key: file.id,
              href,
              // 同源下载链接才能让 download 生效；可预览的交给站内浮层
              download: previewable ? undefined : file.name,
              title: !href ? '附件地址不可用' : (previewable ? '点击预览' : '点击下载'),
              onClick: previewable
                ? (event) => { event.preventDefault(); event.stopPropagation(); onPreviewFile(file) }
                : (event) => event.stopPropagation(),
              style: {
                display: 'flex', alignItems: 'center', gap: 8, textDecoration: 'none',
                border: '1px solid var(--m-line-soft)', borderRadius: 8, padding: '8px 10px', marginBottom: 6,
                color: href ? 'var(--m-ink)' : 'var(--m-muted)', cursor: href ? 'pointer' : 'default',
              },
            },
              h('span', {
                style: {
                  flex: 'none', fontSize: 11, color: 'var(--m-muted)', border: '1px solid var(--m-line)',
                  borderRadius: 4, padding: '0 5px', lineHeight: 1.6,
                },
              }, FILE_KIND_LABEL[kind]),
              h('span', { style: { flex: 1, fontSize: 13, wordBreak: 'break-all' } }, file.name),
              h('span', { style: { flex: 'none', fontSize: 11.5, color: 'var(--m-muted)' } }, formatSize(file.size)),
              h('span', { style: { flex: 'none', fontSize: 11.5, color: 'var(--m-muted)' } }, href ? (previewable ? '预览' : '下载') : '不可用'))
          })) : null)
    }

    function editField(text, control) {
      return h('label', { style: { display: 'block', marginBottom: 12 } },
        h('span', { style: { display: 'block', fontSize: 12, color: 'var(--m-muted)', marginBottom: 4 } }, text),
        control)
    }

    // 编辑态：标题 / 负责人 / 描述，未改的字段不提交
    function EditForm({ detail, form, members, editError, saving, lossConfirmed, onChange, onCancel, onSave }) {
      return h('div', null,
        editField('标题 *', h('input', {
          value: form.subject, autoFocus: true,
          onChange: (event) => onChange({ subject: event.target.value }),
          style: { ...fieldStyle, width: '100%', boxSizing: 'border-box' },
        })),
        editField('负责人', h('select', {
          value: form.assignedTo,
          onChange: (event) => onChange({ assignedTo: event.target.value }),
          style: { ...fieldStyle, width: '100%', boxSizing: 'border-box' },
        },
          h('option', { value: '' }, `保持当前（${detail.assignee || '未分配'}）`),
          members.map((member) => h('option', { key: member.id, value: member.id }, member.name)))),
        editField('描述', h('textarea', {
          rows: 8, value: form.description,
          onChange: (event) => onChange({ description: event.target.value }),
          style: { ...fieldStyle, width: '100%', boxSizing: 'border-box', resize: 'vertical', font: 'inherit', lineHeight: 1.6 },
        })),
        h('div', { style: { fontSize: 11.5, color: 'var(--m-muted)', marginTop: -6, marginBottom: 12 } }, '描述以 Markdown 重新排版保存；只在改动描述时生效，未改动则保留云效原富文本内容。'),
        lossConfirmed ? h(Alert, {
          tone: 'warning',
          message: '原描述包含图片或表格，保存后会按 Markdown 重新排版并丢失这些内容。确认请点「仍然保存」。',
        }) : null,
        editError ? h(Alert, { message: editError }) : null,
        h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 } },
          h('button', {
            type: 'button', onClick: onCancel,
            style: { border: '1px solid var(--m-line)', background: 'var(--m-bg)', color: 'var(--m-ink2)', borderRadius: 8, padding: '7px 16px', cursor: 'pointer', fontSize: 13 },
          }, '取消'),
          h('button', {
            type: 'button', onClick: onSave, disabled: saving,
            style: { border: 0, background: 'var(--m-primary)', color: 'var(--m-primary-ink)', borderRadius: 8, padding: '7px 18px', cursor: saving ? 'default' : 'pointer', fontSize: 13, opacity: saving ? 0.7 : 1 },
          }, saving ? '保存中…' : lossConfirmed ? '仍然保存' : '保存')))
    }

    // 评论展示与发布
    function Comments({ comments, commentsError, commentError, draft, posting, onDraftChange, onSubmit }) {
      return h('section', {
        style: { marginTop: 20, borderTop: '1px solid var(--m-line-soft)', paddingTop: 14 },
      },
        h('div', { style: { fontSize: 12, color: 'var(--m-muted)', marginBottom: 8 } }, comments ? `评论 ${comments.length}` : '评论'),
        commentsError ? h(Alert, { message: commentsError.message || String(commentsError) }) : null,
        comments === null && !commentsError ? h('div', { style: { color: 'var(--m-muted)', fontSize: 13 } }, '评论加载中…') : null,
        comments && comments.length ? comments.map((comment) => h('article', {
          key: comment.id,
          style: { border: '1px solid var(--m-line-soft)', borderRadius: 8, padding: '8px 10px', marginBottom: 8 },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, fontSize: 12, color: 'var(--m-muted)' } },
            h('span', {
              style: { width: 18, height: 18, flex: 'none', borderRadius: '50%', background: 'var(--m-soft)', display: 'inline-grid', placeItems: 'center', fontSize: 10, color: 'var(--m-muted)' },
            }, (comment.user || '?').slice(0, 1)),
            h('span', { style: { color: 'var(--m-ink2)', fontWeight: 600 } }, comment.user || '未知用户'),
            h('span', null, formatTime(comment.createdAt))),
          h('div', {
            style: { wordBreak: 'break-word', fontSize: 13, color: 'var(--m-ink)', lineHeight: 1.65 },
            dangerouslySetInnerHTML: { __html: commentHtml(comment) },
          }))) : (comments ? h('div', { style: { color: 'var(--m-muted)', fontSize: 13 } }, '还没有评论') : null),
        h('div', { style: { marginTop: 10 } },
          h('textarea', {
            rows: 3, value: draft, placeholder: '写评论…支持 Markdown，Ctrl/⌘+Enter 发布',
            onChange: (event) => onDraftChange(event.target.value),
            onKeyDown: (event) => {
              if (event.isComposing) return
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) onSubmit()
            },
            style: { ...fieldStyle, width: '100%', boxSizing: 'border-box', resize: 'vertical', font: 'inherit', lineHeight: 1.6 },
          }),
          commentError ? h(Alert, { message: commentError }) : null,
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: 8 } },
            h('button', {
              type: 'button', onClick: onSubmit, disabled: posting || !draft.trim(),
              style: { border: 0, background: 'var(--m-primary)', color: 'var(--m-primary-ink)', borderRadius: 8, padding: '7px 18px', cursor: posting || !draft.trim() ? 'default' : 'pointer', fontSize: 13, opacity: posting || !draft.trim() ? 0.55 : 1 },
            }, posting ? '发布中…' : '发布评论'))))
    }

    // 抽屉里的操作面板外壳：一行浅底、标题、控件、错误、取消
    function PanelBar({ label, error, onCancel, children }) {
      return h('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
          padding: '9px 16px', borderBottom: '1px solid var(--m-line)', background: 'var(--m-soft)', fontSize: 12.5,
        },
      },
        h('span', { style: { color: 'var(--m-muted)' } }, label),
        children,
        error ? h('span', { role: 'alert', style: { color: 'var(--m-err)' } }, error) : null,
        h('span', { style: { flex: 1 } }),
        h('button', {
          type: 'button', onClick: onCancel,
          style: { border: 0, background: 'none', color: 'var(--m-muted)', cursor: 'pointer', fontSize: 12.5 },
        }, '取消'))
    }

    function Detail({ serial, detail, error, comments, commentsError, refreshError, orgId, workspaces, canProcess, onClose, onPostComment, onSave, onMoveStatus, onProcessWorkspace }) {
      const contentRef = React.useRef(null)
      const previewRef = React.useRef(null)
      const membersRequestId = React.useRef(0)
      const savingRef = React.useRef(false)
      const postingRef = React.useRef(false)
      const [preview, setPreview] = useState(null)
      const [editing, setEditing] = useState(false)
      const [form, setForm] = useState(null)
      const [members, setMembers] = useState([])
      const [editError, setEditError] = useState('')
      const [lossConfirmed, setLossConfirmed] = useState(false)
      const [saving, setSaving] = useState(false)
      const [draft, setDraft] = useState('')
      const [posting, setPosting] = useState(false)
      const [commentError, setCommentError] = useState('')
      const [moveOpen, setMoveOpen] = useState(false)
      const [statuses, setStatuses] = useState(null)
      const [statusLoading, setStatusLoading] = useState(false)
      const [statusError, setStatusError] = useState('')
      const [moving, setMoving] = useState(false)
      // 抽屉头部的小按钮共用一套样式，激活时压深一档
      const headBtn = (active) => ({
        border: '1px solid var(--m-line)', background: active ? 'var(--m-soft)' : 'var(--m-bg)',
        color: active ? 'var(--m-ink)' : 'var(--m-ink2)', cursor: 'pointer',
        borderRadius: 7, padding: '0 10px', height: 28, fontSize: 12.5,
      })
      const [processOpen, setProcessOpen] = useState(false)
      const [processing, setProcessing] = useState(false)
      const [processError, setProcessError] = useState('')

      useEffect(() => { previewRef.current = preview }, [preview])

      // 换一张工作项时收起上一张的流转面板与状态列表
      useEffect(() => {
        setMoveOpen(false)
        setProcessOpen(false)
        setStatuses(null)
        setStatusError('')
        setProcessError('')
      }, [detail && detail.id])

      useEffect(() => {
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          if (previewRef.current) { setPreview(null); return }
          onClose()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onClose])

      // 卸载后不再回填成员列表
      useEffect(() => () => { membersRequestId.current += 1 }, [])

      // 图片没登录云效会 401：换成占位，不留破图（描述和评论都覆盖）
      useEffect(() => {
        const root = contentRef.current
        if (!root) return
        const cleanups = []
        for (const image of root.querySelectorAll('img')) {
          const fail = () => {
            // 拿不到图就不要留任何可下载入口，只给一句提示
            const box = document.createElement('span')
            box.textContent = '图片需在云效网页登录后查看'
            box.style.cssText = 'display:inline-block;padding:6px 10px;border:1px dashed var(--m-line);border-radius:6px;color:var(--m-muted);font-size:12px'
            image.replaceWith(box)
            image.removeEventListener('error', fail)
          }
          image.addEventListener('error', fail)
          cleanups.push(() => image.removeEventListener('error', fail))
        }
        return () => cleanups.forEach((fn) => fn())
      }, [detail, comments])

      // 点图 → 弹层预览，不跳转、不下载
      function openPreview(event) {
        const image = event.target.closest?.('img')
        if (!image) return
        event.preventDefault()
        event.stopPropagation()
        setPreview({ url: image.currentSrc || image.src, name: image.alt || '图片', kind: 'image' })
      }

      function openAttachment(file) {
        setPreview({ url: file.url, name: file.name, kind: file.kind === 'video' ? 'video' : 'image' })
      }

      async function startEdit() {
        if (!detail) return
        setEditError('')
        setLossConfirmed(false)
        setMembers([])
        setForm({ subject: detail.subject || '', description: detail.description || '', assignedTo: '' })
        setEditing(true)
        if (!detail.spaceId) return
        const requestId = ++membersRequestId.current
        try {
          const list = await rpc('projectMembers', { spaceId: detail.spaceId, orgId })
          if (requestId === membersRequestId.current) setMembers(list)
        } catch (err) {
          if (requestId === membersRequestId.current) setEditError(`负责人列表加载失败：${err.message}`)
        }
      }

      function changeForm(next) {
        setForm((current) => ({ ...current, ...next }))
        if ('description' in next) setLossConfirmed(false)
      }

      async function submitEdit() {
        if (savingRef.current || !form) return
        // 空标题交给服务端拒绝，客户端不再重复校验
        const patch = editPatch(detail, form)
        if (!Object.keys(patch).length) {
          setEditError('没有修改内容')
          return
        }
        if (patch.description !== undefined && hasRichMedia(detail.descriptionHtml) && !lossConfirmed) {
          setLossConfirmed(true)
          return
        }
        savingRef.current = true
        setSaving(true)
        setEditError('')
        try {
          await onSave(patch)
          setEditing(false)
          setLossConfirmed(false)
        } catch (err) {
          setEditError(err.message)
        } finally {
          savingRef.current = false
          setSaving(false)
        }
      }

      async function submitComment() {
        if (postingRef.current) return
        const content = draft.trim()
        if (!content) return
        postingRef.current = true
        setPosting(true)
        setCommentError('')
        try {
          await onPostComment(content)
          setDraft('')
        } catch (err) {
          setCommentError(err.message)
        } finally {
          postingRef.current = false
          setPosting(false)
        }
      }

      async function toggleMove() {
        setProcessOpen(false)
        if (moveOpen) { setMoveOpen(false); return }
        setMoveOpen(true)
        setStatusError('')
        // statuses 为 null 才拉取：失败也保持 null，收起后再点一次就是重试
        if (statuses || statusLoading || !detail) return
        setStatusLoading(true)
        try {
          setStatuses(await loadTransitions(detail.id, orgId))
        } catch (err) {
          setStatuses(null)
          setStatusError(err.message)
        } finally {
          setStatusLoading(false)
        }
      }

      async function submitMove(statusId) {
        if (!statusId || moving) return
        const status = (statuses || []).find((item) => item.id === statusId)
        if (!status) return
        setMoving(true)
        setStatusError('')
        try {
          await onMoveStatus(status)
          setMoveOpen(false)
        } catch (err) {
          setStatusError(err.message)
        } finally {
          setMoving(false)
        }
      }

      function toggleProcess() {
        setMoveOpen(false)
        setProcessError('')
        setProcessOpen((current) => !current)
      }

      async function submitProcess(workspaceId) {
        if (!workspaceId || processing) return
        setProcessing(true)
        setProcessError('')
        try {
          await onProcessWorkspace(workspaceId)
          setProcessOpen(false)
        } catch (err) {
          setProcessError(err.message)
        } finally {
          setProcessing(false)
        }
      }

      const movable = (statuses || []).filter((item) => item.id !== (detail && detail.statusId))
      const statusHint = statuses
        ? (movable.length ? (moving ? '流转中…' : '选择目标状态') : '没有可流转的状态')
        : (statusError ? '加载失败，收起后重试' : '加载中…')
      const rows = detail ? [
        ['状态', detail.status],
        ['优先级', detail.priority],
        ['负责人', detail.assignee || '未分配'],
        ['创建人', detail.creator],
        ['类型', detail.type],
        ['项目', detail.space],
        ['创建', formatTime(detail.createdAt)],
        ['更新', formatTime(detail.updatedAt)],
      ].filter(([, value]) => value) : []

      return h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 60, display: 'flex', justifyContent: 'flex-end',
          background: 'var(--m-scrim)', backdropFilter: 'blur(1px)',
        },
        onClick: onClose,
      },
        h('aside', {
          onClick: (event) => event.stopPropagation(),
          style: {
            width: 920, maxWidth: '92vw', height: '100%', background: 'var(--m-bg)', borderLeft: '1px solid var(--m-line)',
            boxShadow: '-8px 0 28px rgba(50,40,25,.14)', display: 'flex', flexDirection: 'column',
            font: '14px/1.55 system-ui, -apple-system, "PingFang SC", sans-serif', color: 'var(--m-ink)',
          },
        },
          h('header', {
            style: { display: 'flex', alignItems: 'center', gap: 10, padding: '14px 16px', borderBottom: '1px solid var(--m-line-soft)' },
          },
            h('span', { style: { font: '600 12px/1.4 ui-monospace, Menlo, monospace', color: 'var(--m-muted)' } }, serial), // taste-skill-ignore: 工作项编号用等宽字体，扫视对齐（app-screens ID 规范）
            h('span', { style: { flex: 1 } }),
            detail && !editing ? h('button', {
              type: 'button', onClick: toggleMove, title: '流转状态',
              'aria-expanded': moveOpen, style: headBtn(moveOpen),
            }, moveOpen ? '收起流转' : '流转') : null,
            detail && !editing && canProcess ? h('button', {
              type: 'button', onClick: toggleProcess, title: '派发到工作区处理',
              'aria-expanded': processOpen, style: headBtn(processOpen),
            }, processOpen ? '收起处理' : '处理') : null,
            detail && !editing ? h('button', {
              type: 'button', onClick: startEdit, title: '编辑工作项', style: headBtn(false),
            }, '编辑') : null,
            h('button', {
              type: 'button', onClick: onClose, title: '关闭',
              style: {
                border: '1px solid var(--m-line)', background: 'var(--m-bg)', color: 'var(--m-muted)', cursor: 'pointer',
                borderRadius: 7, width: 28, height: 28, fontSize: 15, lineHeight: 1,
              },
            }, '×')),
          detail && moveOpen ? h(PanelBar, { label: '流转到', error: statusError, onCancel: () => setMoveOpen(false) },
            h('select', {
              className: 'yx-select', value: '', disabled: moving || !statuses, autoFocus: true,
              'aria-label': '选择目标状态', onClick: (event) => event.stopPropagation(),
              onChange: (event) => submitMove(event.target.value),
              style: { ...fieldStyle, minWidth: 168, background: 'var(--m-bg)' },
            },
              h('option', { value: '' }, statusHint),
              movable.map((item) => h('option', { key: item.id, value: item.id }, item.name)))) : null,
          detail && processOpen ? h(PanelBar, { label: '派发到', error: processError, onCancel: () => setProcessOpen(false) },
            h('select', {
              className: 'yx-select', value: '', disabled: processing || !workspaces.length, autoFocus: true,
              'aria-label': '选择工作区', onClick: (event) => event.stopPropagation(),
              onChange: (event) => submitProcess(event.target.value),
              style: { ...fieldStyle, minWidth: 220, maxWidth: '60vw', background: 'var(--m-bg)' },
            },
              h('option', { value: '' }, workspaces.length ? (processing ? '启动中…' : '选择工作区') : '没有可用的工作区'),
              workspaces.map((workspace) => h('option', { key: workspace.workspaceId, value: workspace.workspaceId },
                `${workspace.title} · ${workspace.path.split('/').slice(-1)[0]}`)))) : null,
          h('div', {
            ref: contentRef,
            onClick: openPreview,
            style: { padding: 16, overflowY: 'auto', flex: 1 },
          },
            error ? h(Alert, { message: error.message }) : null,
            refreshError ? h(Alert, { tone: 'warning', message: refreshError }) : null,
            detail ? h('div', null,
              editing && form
                ? h(EditForm, {
                  detail, form, members, editError, saving, lossConfirmed,
                  onChange: changeForm,
                  onCancel: () => { setEditing(false); setEditError(''); setLossConfirmed(false) },
                  onSave: submitEdit,
                })
                : h(ReadView, { detail, rows, onPreviewFile: openAttachment }),
              h(Comments, {
                comments,
                commentsError,
                commentError,
                draft,
                posting,
                onDraftChange: setDraft,
                onSubmit: submitComment,
              }))
              : (!error ? h('div', { style: { color: 'var(--m-muted)', fontSize: 13 } }, '加载中…') : null))),
        preview ? h('div', {
          onClick: (event) => { event.stopPropagation(); setPreview(null) },
          style: {
            position: 'fixed', inset: 0, zIndex: 70, background: 'rgba(20,17,12,.82)',
            display: 'grid', placeItems: 'center', padding: 24, cursor: 'zoom-out',
          },
        },
          preview.kind === 'video' ? h('video', {
            src: preview.url, controls: true, autoPlay: true, playsInline: true,
            'aria-label': preview.name,
            style: { maxWidth: '94vw', maxHeight: '92vh', borderRadius: 8, boxShadow: '0 12px 40px rgba(0,0,0,.45)', background: '#000' },
          }) : h('img', {
            src: preview.url, alt: preview.name || '预览',
            style: { maxWidth: '94vw', maxHeight: '92vh', objectFit: 'contain', borderRadius: 8, boxShadow: '0 12px 40px rgba(0,0,0,.45)' },
          }),
          h('button', {
            type: 'button', onClick: (event) => { event.stopPropagation(); setPreview(null) }, title: '关闭预览',
            style: {
              position: 'fixed', top: 18, right: 20, border: '1px solid rgba(255,255,255,.35)', background: 'rgba(255,255,255,.12)',
              color: '#fff', borderRadius: 8, width: 32, height: 32, fontSize: 17, cursor: 'pointer', lineHeight: 1,
            },
          }, '×')) : null)
    }

    function Settings({ initial, orgs, onSave, onClose, onAuthChanged }) {
      const [form, setForm] = useState({
        token: '',
        organizationId: initial.organizationId || '',
        baseUrl: initial.baseUrl || '',
        edition: initial.edition || '',
      })
      const [saving, setSaving] = useState(false)
      const [error, setError] = useState(null)
      const [showPermissions, setShowPermissions] = useState(false)
      const [oauth, setOAuth] = useState(null)
      const [oauthBusy, setOAuthBusy] = useState(false)
      const [oauthError, setOAuthError] = useState('')
      const [oauthNotice, setOAuthNotice] = useState('')
      const onAuthChangedRef = useRef(onAuthChanged)
      const inputStyle = { width: '100%', boxSizing: 'border-box', border: '1px solid var(--m-line)', background: 'var(--m-soft)', color: 'var(--m-ink)', borderRadius: 7, padding: '7px 10px', fontSize: 13, outline: 'none' }

      useEffect(() => { onAuthChangedRef.current = onAuthChanged }, [onAuthChanged])

      useEffect(() => {
        let stop = false
        rpc('oauthStatus').then((data) => {
          if (!stop) setOAuth(data)
        }).catch((err) => {
          if (!stop) setOAuthError(err.message)
        })
        return () => { stop = true }
      }, [])

      // 浏览器授权在 Host 侧完成；这里只轮询脱敏状态，令牌不会进入页面。
      useEffect(() => {
        if (!oauth?.pending) return undefined
        let stop = false
        let timer = null
        async function poll() {
          try {
            const data = await rpc('oauthStatus')
            if (stop) return
            setOAuth(data)
            if (!data.pending) {
              if (data.lastError) setOAuthError(data.lastError)
              else setOAuthError('')
              if (data.connected && data.usable) {
                setOAuthNotice('登录成功，正在刷新看板…')
                const failure = await onAuthChangedRef.current?.()
                if (stop) return
                if (failure) setOAuthError(failure.message || '看板刷新失败')
                else setOAuthNotice('登录成功，看板已切换为云效账号授权。')
              }
              return
            }
          } catch (err) {
            if (!stop) setOAuthError(err.message)
          }
          if (!stop) timer = setTimeout(poll, 1000)
        }
        timer = setTimeout(poll, 600)
        return () => {
          stop = true
          if (timer) clearTimeout(timer)
        }
      }, [oauth?.pending?.startedAt])

      function field(key, label, extra) {
        return h('label', { style: { display: 'block', marginBottom: 12 } },
          h('div', { style: { fontSize: 12, color: 'var(--m-muted)', marginBottom: 4 } }, label),
          h('input', {
            value: form[key],
            onChange: (event) => setForm((current) => ({ ...current, [key]: event.target.value })),
            style: inputStyle,
            ...(extra || {}),
          }))
      }

      async function save() {
        setSaving(true)
        setError(null)
        try {
          await onSave(form)
        } catch (err) {
          setError(err.message)
        } finally {
          setSaving(false)
        }
      }

      async function loginOAuth() {
        setOAuthBusy(true)
        setOAuthError('')
        setOAuthNotice('')
        try {
          const result = await rpc('oauthLogin')
          const data = await rpc('oauthStatus')
          setOAuth(data)
          if (!data.pending && data.connected && data.usable) {
            const failure = await onAuthChangedRef.current?.()
            if (failure) setOAuthError(failure.message || '看板刷新失败')
            else setOAuthNotice('登录成功，看板已切换为云效账号授权。')
          } else if (!result.opened) {
            setOAuthError('未能自动打开浏览器，请点击“打开授权页面”继续。')
          }
        } catch (err) {
          setOAuthError(err.message)
        } finally {
          setOAuthBusy(false)
        }
      }

      async function logoutOAuth() {
        setOAuthBusy(true)
        setOAuthError('')
        setOAuthNotice('')
        try {
          const data = await rpc('oauthLogout')
          setOAuth(data)
          setOAuthNotice('已退出云效账号；若已配置个人访问令牌，看板会继续使用令牌。')
          const failure = await onAuthChangedRef.current?.()
          if (failure) setOAuthError(failure.message || '看板刷新失败')
        } catch (err) {
          setOAuthError(err.message)
        } finally {
          setOAuthBusy(false)
        }
      }

      const oauthCurrent = Boolean(oauth?.connected && oauth?.matchesBaseUrl)
      const oauthPending = Boolean(oauth?.pending)
      const oauthLoginUrl = oauth?.pending?.authorizeUrl || ''
      const oauthButtonStyle = { border: 0, background: 'var(--m-primary)', color: 'var(--m-primary-ink)', borderRadius: 8, padding: '7px 14px', cursor: oauthBusy || oauthPending ? 'default' : 'pointer', fontSize: 13, opacity: oauthBusy || oauthPending ? 0.6 : 1 }
      const oauthSecondaryStyle = { border: '1px solid var(--m-line)', background: 'var(--m-bg)', color: 'var(--m-ink2)', borderRadius: 8, padding: '6px 12px', cursor: oauthBusy ? 'default' : 'pointer', fontSize: 12.5 }
      const authInfoStyle = { fontSize: 12, color: 'var(--m-muted)', lineHeight: 1.65, overflowWrap: 'anywhere' }

      return h('div', {
        style: { position: 'fixed', inset: 0, zIndex: 65, background: 'var(--m-scrim)', display: 'grid', placeItems: 'center', padding: 24 },
        onClick: onClose,
      },
        h('div', {
          onClick: (event) => event.stopPropagation(),
          style: {
            width: 460, maxWidth: '94vw', background: 'var(--m-bg)', borderRadius: 14, padding: 20,
            maxHeight: '90vh', overflowY: 'auto', boxSizing: 'border-box',
            boxShadow: '0 18px 50px rgba(50,40,25,.24)',
            font: '14px/1.55 system-ui, -apple-system, "PingFang SC", sans-serif',
          },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', marginBottom: 14 } },
            h('div', { style: { fontSize: 15, fontWeight: 650 } }, '云效连接设置'),
            h('span', { style: { flex: 1 } }),
            h('button', {
              type: 'button', onClick: onClose, title: '关闭',
              style: { border: '1px solid var(--m-line)', background: 'var(--m-bg)', color: 'var(--m-muted)', borderRadius: 7, width: 28, height: 28, cursor: 'pointer', fontSize: 15 },
            }, '×')),
          h('section', {
            'aria-label': '云效账号登录',
            style: { border: '1px solid var(--m-line)', background: 'var(--m-soft)', borderRadius: 10, padding: 12, marginBottom: 14 },
          },
            h('div', { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10, marginBottom: 6 } },
              h('div', { style: { fontSize: 13, fontWeight: 650 } }, '云效账号登录'),
              h('div', { style: { fontSize: 12, color: oauthCurrent && oauth?.usable ? 'var(--m-ok)' : 'var(--m-muted)', textAlign: 'right' } },
                oauth ? oauthSummary(oauth) : '正在读取授权状态…')),
            oauthCurrent && !oauthPending ? h('div', { style: { ...authInfoStyle, marginBottom: 8 } },
              h('div', null, `站点：${oauth.baseUrl || '—'}`),
              h('div', { title: oauth.scope ? `原始 scope：${oauth.scope}` : '' }, `授权范围：${oauthScopeText(oauth.scope)}`),
              h('div', null, oauth.expiresAt ? `访问令牌有效至 ${formatTime(oauth.expiresAt)}，到期自动刷新` : '访问令牌失效时自动刷新'),
              oauth.refreshExpiresAt ? h('div', null, `刷新令牌有效至 ${formatTime(oauth.refreshExpiresAt)}`) : null,
              !oauth.hasRefreshToken ? h('div', null, '云效未返回刷新令牌，访问令牌过期后需要重新登录。') : null) : null,
            oauth?.connected && !oauth.matchesBaseUrl && !oauthPending
              ? h('div', { style: { ...authInfoStyle, marginBottom: 8 } },
                  `已保存的授权属于 ${oauth.baseUrl || '其他站点'}，当前配置站点是 ${oauth.expectedBaseUrl}。为避免把令牌发送到错误站点，当前不会使用这份授权。`)
              : null,
            !oauth && !oauthError ? h('div', { style: authInfoStyle }, '正在读取授权状态…') : null,
            !oauth?.connected && !oauthPending && oauth
              ? h('div', { style: { ...authInfoStyle, marginBottom: 8 } }, '在浏览器中确认云效授权后，插件会自动保存并刷新访问令牌。令牌只保存在 Host 侧凭据存储中。')
              : null,
            oauthPending ? h('div', { style: { ...authInfoStyle, marginBottom: 8 } },
              h('div', null, '等待浏览器中确认云效授权（最长 5 分钟），完成后会自动刷新看板。'),
              oauthLoginUrl ? h('a', {
                href: oauthLoginUrl, target: '_blank', rel: 'noreferrer',
                style: { color: 'var(--m-link)', fontWeight: 600 },
              }, '如果浏览器没有打开，点此打开授权页面') : null) : null,
            oauth?.lastError && !oauthError
              ? h('div', { role: 'alert', style: { color: 'var(--m-warn)', background: 'var(--m-warn-bg)', border: '1px solid var(--m-warn-line)', borderRadius: 8, padding: '7px 10px', fontSize: 12.5, marginBottom: 8 } }, oauth.lastError)
              : null,
            oauthError
              ? h('div', { role: 'alert', style: { color: 'var(--m-err)', background: 'var(--m-err-bg)', borderRadius: 8, padding: '7px 10px', fontSize: 12.5, marginBottom: 8 } }, oauthError)
              : null,
            oauthNotice ? h('div', { role: 'status', style: { color: 'var(--m-ok)', fontSize: 12.5, marginBottom: 8 } }, oauthNotice) : null,
            !oauthPending ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 8 } },
              h('button', {
                type: 'button', onClick: loginOAuth, disabled: oauthBusy,
                style: oauthButtonStyle,
              }, oauthBusy ? '正在发起…' : oauthCurrent && oauth?.usable ? '重新授权' : oauth?.connected ? '重新登录' : '使用云效账号登录'),
              oauth?.connected ? h('button', {
                type: 'button', onClick: logoutOAuth, disabled: oauthBusy,
                style: oauthSecondaryStyle,
              }, '退出登录') : null) : null,
            h('div', { style: { ...authInfoStyle, marginTop: 8, color: 'var(--m-warn)', fontWeight: 600 } },
              '请确认授权账号在目标项目中拥有「项目协作」读写权限；OAuth 仅继承账号权限，不会自动授予读写权限。'),
            h('div', { style: { ...authInfoStyle, marginTop: 6 } },
              'OAuth 使用当前已保存的站点配置；不按 scope 缩小权限。中心版仍需正确填写组织 ID。')),
          h('div', { style: { fontSize: 12, color: 'var(--m-muted)', margin: '0 0 8px' } }, '或使用个人访问令牌'),
          field('token', `令牌${initial.hasToken ? '（已配置，留空不修改）' : ''}`, { type: 'password', placeholder: 'x-yunxiao-token' }),
          h('button', {
            type: 'button', onClick: () => setShowPermissions(true),
            style: { display: 'block', marginTop: -8, marginBottom: 12, padding: 0, border: 0, background: 'none', color: 'var(--m-muted)', cursor: 'pointer', fontSize: 12, textDecoration: 'underline' },
          }, '查看权限要求'),
          showPermissions ? h('div', {
            role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'yunxiao-permissions-title',
            onClick: () => setShowPermissions(false),
            style: { position: 'fixed', inset: 0, zIndex: 70, background: 'var(--m-scrim)', display: 'grid', placeItems: 'center', padding: 24 },
          }, h('div', {
            onClick: (event) => event.stopPropagation(),
            style: { width: 400, maxWidth: '94vw', background: 'var(--m-bg)', borderRadius: 12, padding: 20, boxShadow: '0 18px 50px rgba(50,40,25,.24)', font: '14px/1.65 system-ui, -apple-system, "PingFang SC", sans-serif' },
          },
            h('div', { id: 'yunxiao-permissions-title', style: { fontSize: 15, fontWeight: 650, marginBottom: 10 } }, '运行权限要求'),
            h('div', { style: { color: 'var(--m-ink2)' } },
              h('p', { style: { margin: '0 0 8px' } }, '使用云效账号登录前，请确认授权账号在目标项目中具有「项目协作」读写权限；OAuth 访问令牌继承该账号在云效中的角色，不能通过 scope 缩小或自动授予权限。'),
              h('p', { style: { margin: '0 0 8px' } }, '令牌必须具备项目和工作项的读取权限，否则插件无法读取并展示云效数据。中心版还需填写组织 ID。'),
              h('p', { style: { margin: '0 0 8px' } }, '组织列表需要组织读取权限；没有该权限时，可使用已填写的当前组织 ID，但无法浏览其他组织。'),
              h('p', { style: { margin: 0 } }, '如需创建工作项、流转状态或发表评论，还需具备相应的工作项写入权限；缺少写权限时这些操作会失败。')),
            h('button', { type: 'button', onClick: () => setShowPermissions(false), style: { display: 'block', margin: '16px 0 0 auto', border: 0, borderRadius: 7, padding: '7px 14px', background: 'var(--m-primary)', color: 'var(--m-primary-ink)', cursor: 'pointer' } }, '知道了')))
            : null,
          field('organizationId', '组织 ID（中心版必填，Region 版留空）'),
          field('baseUrl', 'API 域名（留空用默认 openapi-rdc.aliyuncs.com）'),
          h('label', { style: { display: 'block', marginBottom: 14 } },
            h('div', { style: { fontSize: 12, color: 'var(--m-muted)', marginBottom: 4 } }, '版本'),
            h('select', {
              value: form.edition,
              onChange: (event) => setForm((current) => ({ ...current, edition: event.target.value })),
              style: { ...inputStyle, background: 'var(--m-bg)' },
            },
              h('option', { value: '' }, '自动（有组织 ID 走中心版）'),
              h('option', { value: 'center' }, '中心版'),
              h('option', { value: 'region' }, 'Region 版'))),
          error ? h('div', { style: { color: 'var(--m-err)', background: 'var(--m-err-bg)', borderRadius: 8, padding: '7px 10px', fontSize: 12.5, marginBottom: 10 } }, error) : null,
          h('div', { style: { fontSize: 11.5, color: 'var(--m-muted)', marginBottom: 12 } }, `保存到 ${initial.store || '本地配置文件'}；未填的项回退到插件配置和环境变量。`),
          h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
            h('button', {
              type: 'button', onClick: onClose,
              style: { border: '1px solid var(--m-line)', background: 'var(--m-bg)', color: 'var(--m-ink2)', borderRadius: 8, padding: '7px 16px', cursor: 'pointer', fontSize: 13 },
            }, '取消'),
            h('button', {
              type: 'button', onClick: save, disabled: saving,
              style: { border: 0, background: 'var(--m-primary)', color: 'var(--m-primary-ink)', borderRadius: 8, padding: '7px 18px', cursor: saving ? 'default' : 'pointer', fontSize: 13, opacity: saving ? 0.7 : 1 },
            }, saving ? '保存中…' : '保存'))))
    }

    // 台账式看板的样式表：内联样式做不了 media query 与 :hover，这两类规则放这里
    const CSS = `
.yx-app{
  --ink:#1b1916;--ink2:#4c463b;--muted:#6f6659;--line:#e6e0d3;--line-soft:#f0ebdf;
  --hover:rgba(28,24,18,.045);--seg:#f2eee4;--seg-on:#fff;--ctl:#fff;--ctl-ink:#1b1916;
  --primary:#1b1916;--primary-ink:#fcfbf7;--primary-hover:#322d25;
  --sheet:#fff;--ava-bg:#efe8d9;--ava-ink:#7d7462;--act:#5c5346;--act-hover:#eae3d4;
  --icon:#a89e8b;--focus:#bdb3a0;--err:#a3342b;--err-bg:#fdf1ef;--err-ink:#8f2f1f;
  --ok:#2a6b48;--ok-bg:#f1f8f3;--spin-track:#c8bfae;--drop:rgba(180,121,31,.07);
  /* 弹层复用看板 token：语义相同的颜色只定义一次，深色主题自动跟随 */
  --m-bg:var(--sheet);--m-soft:var(--seg);--m-line:var(--line);--m-line-soft:var(--line-soft);
  --m-ink:var(--ink);--m-ink2:var(--ink2);--m-muted:var(--muted);--m-primary:var(--primary);
  --m-primary-ink:var(--primary-ink);--m-err:var(--err);--m-err-bg:var(--err-bg);--m-ok:var(--ok);--m-link:#2f6bb8;
  --m-warn:#8a5a1f;--m-warn-bg:#fdf6e6;--m-warn-line:#f3e2bd;--m-scrim:rgba(35,30,22,.3);
  height:100%;box-sizing:border-box;overflow:hidden;display:flex;flex-direction:column;
  background:transparent;color:var(--ink);color-scheme:light;
  font:14px/1.5 system-ui,-apple-system,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  -webkit-font-smoothing:antialiased;
}
.yx-app[data-yx-theme="dark"]{
  --ink:#eae4d8;--ink2:#c6bdac;--muted:#a2988a;--line:#3b352b;--line-soft:#2e2a23;
  --hover:rgba(255,255,255,.05);--seg:#262219;--seg-on:#3a342a;--ctl:#201d18;--ctl-ink:#eae4d8;
  --primary:#eae4d8;--primary-ink:#1a1712;--primary-hover:#f4eee2;
  --sheet:#1f1c17;--ava-bg:#332e25;--ava-ink:#b8ae9c;--act:#cbc2b2;--act-hover:#332e25;
  --icon:#7d7565;--focus:#5a5142;--err:#eab3a8;--err-bg:#3a211b;--err-ink:#f0b3a6;
  --ok:#8fd3a8;--ok-bg:#1b3325;--spin-track:#4a4335;--drop:rgba(180,121,31,.16);
  /* 其余 --m-* 由上面的别名跟随本主题，只覆盖没有对应看板 token 的几项 */
  --m-link:#8ab4e8;
  --m-warn:#e0b070;--m-warn-bg:#3a2d18;--m-warn-line:#584328;--m-scrim:rgba(0,0,0,.58);
  color-scheme:dark;
}
.yx-tabbar{display:flex;align-items:flex-end;gap:2px;padding:0 20px;border-bottom:1px solid var(--line);flex:none}
.yx-tab{position:relative;border:0;background:none;border-bottom:2px solid transparent;margin-bottom:-1px;padding:9px 14px 8px;font:inherit;font-size:13px;color:var(--muted);cursor:pointer;white-space:nowrap}
.yx-tab:hover{color:var(--ink)}
.yx-tab[aria-selected="true"]{color:var(--ink);font-weight:650;border-bottom-color:var(--primary)}
.yx-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;padding:11px 20px;border-bottom:1px solid var(--line);flex:none}
.yx-h1{margin:0;font-size:15px;font-weight:650;letter-spacing:-.01em;white-space:nowrap}
.yx-i-brand{display:flex;align-items:center;gap:8px;min-width:0}
.yx-select{border:1px solid var(--line);background:var(--ctl);border-radius:5px;padding:4px 7px;font:inherit;font-size:12.5px;color:var(--ctl-ink);max-width:190px;min-width:0;flex:none;outline:none;text-overflow:ellipsis}
.yx-select:focus{border-color:var(--focus)}
.yx-seg{display:flex;background:var(--seg);border-radius:6px;padding:2px;flex:none}
.yx-seg button{border:0;background:none;font:inherit;font-size:12.5px;color:var(--muted);padding:3px 10px;border-radius:4px;cursor:pointer}
.yx-seg button[aria-pressed="true"]{background:var(--seg-on);color:var(--ink);box-shadow:0 1px 2px rgba(0,0,0,.12)}
.yx-search-row{display:contents}
.yx-search{position:relative;flex:1 1 220px;max-width:320px;min-width:0}
.yx-input{width:100%;box-sizing:border-box;border:1px solid var(--line);background:var(--ctl);border-radius:5px;padding:5px 9px 5px 28px;font:inherit;font-size:13px;color:var(--ctl-ink);outline:none}
.yx-input:focus{border-color:var(--focus)}
.yx-input::placeholder{color:var(--muted)}
.yx-search svg{position:absolute;left:9px;top:50%;transform:translateY(-50%);color:var(--icon);pointer-events:none}
.yx-actions{display:flex;align-items:center;gap:6px;margin-left:auto;flex:none}
.yx-total{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.yx-btn{border:0;background:none;font:inherit;font-size:12.5px;color:var(--muted);padding:5px 6px;border-radius:4px;cursor:pointer;white-space:nowrap}
.yx-btn:hover{color:var(--ink);background:var(--hover)}
.yx-btn:disabled{cursor:default;opacity:.55}
.yx-new{border:0;background:var(--primary);color:var(--primary-ink);font:inherit;font-size:12.5px;padding:6px 12px;border-radius:5px;cursor:pointer;white-space:nowrap;flex:none}
.yx-new:hover{background:var(--primary-hover)}
.yx-new:disabled{opacity:.45;cursor:default}
.yx-more{display:none}
.yx-i-badge{display:inline-flex}
.yx-spin{display:inline-block;width:10px;height:10px;border-radius:50%;border:2px solid var(--spin-track);border-top-color:var(--act);animation:yx-spin .7s linear infinite;margin-right:5px;vertical-align:-1px}
.yx-notice{padding:7px 20px;font-size:12.5px;border-bottom:1px solid var(--line);background:var(--err-bg);color:var(--err-ink)}
.yx-notice[data-kind="ok"]{background:var(--ok-bg);color:var(--ok)}
.yx-note{display:grid;place-items:center;gap:6px;padding:44px 20px;color:var(--muted);font-size:13px}
.yx-group{flex:1;min-height:0;display:flex;flex-direction:column}
.yx-group-label{font-size:12px;font-weight:600;color:var(--muted);padding:10px 20px 0}
.yx-board{flex:1;min-height:0;display:flex;align-items:stretch;overflow-x:auto;overflow-y:hidden;padding:0 20px;scrollbar-gutter:stable}
.yx-col{flex:1 1 0;min-width:${COLUMN_MIN_WIDTH}px;display:flex;flex-direction:column;min-height:0}
.yx-col + .yx-col{border-left:1px solid var(--line)}
.yx-head{flex:none;display:flex;align-items:center;gap:7px;padding:11px 14px 9px;border-bottom:1px solid var(--line)}
.yx-dot{width:6px;height:6px;border-radius:50%;flex:none}
.yx-name{font-size:13px;font-weight:650;letter-spacing:.01em;white-space:nowrap;min-width:0;overflow:hidden;text-overflow:ellipsis}
.yx-count{margin-left:auto;font-size:13px;font-weight:600;color:var(--ink2);font-variant-numeric:tabular-nums;white-space:nowrap;padding-left:8px}
.yx-rows{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding-bottom:28px}
.yx-row{position:relative;padding:9px 14px 10px;border-bottom:1px solid var(--line-soft);cursor:grab}
.yx-row:hover{background:var(--hover)}
.yx-r1{display:flex;align-items:baseline;justify-content:space-between;gap:8px;white-space:nowrap}
.yx-serial{font-family:ui-monospace,"SF Mono",SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--muted);letter-spacing:.01em}
.yx-time{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
.yx-title{margin:3px 0 7px;font-size:14px;line-height:1.42;color:var(--ink);word-break:break-word;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.yx-meta{display:flex;align-items:center;gap:10px;font-size:12px;color:var(--muted);min-height:16px}
.yx-who{display:inline-flex;align-items:center;gap:5px;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.yx-ava{width:16px;height:16px;flex:none;border-radius:50%;background:var(--ava-bg);color:var(--ava-ink);display:inline-grid;place-items:center;font-size:9.5px}
.yx-prio{display:inline-flex;align-items:center;gap:4px;flex:none}
.yx-pd{width:5px;height:5px;border-radius:50%}
.yx-acts{margin-left:auto;display:flex;align-items:center;gap:2px;opacity:0;pointer-events:none;transition:opacity .12s;flex:none}
.yx-row:hover .yx-acts{opacity:1;pointer-events:auto}
.yx-act{border:0;background:none;font:inherit;font-size:12px;color:var(--act);padding:1px 4px;border-radius:4px;cursor:pointer}
.yx-act:hover{background:var(--act-hover)}
.yx-inline-select{margin-top:7px;width:100%;box-sizing:border-box;border:1px solid var(--line);border-radius:5px;padding:4px 7px;font:inherit;font-size:12px;background:var(--ctl);color:var(--ctl-ink)}
.yx-error{margin-top:7px;font-size:12px;color:var(--err);background:var(--err-bg);border-radius:5px;padding:4px 8px}
.yx-empty{padding:20px 14px;font-size:12.5px;color:var(--muted)}
.yx-sheet{position:fixed;inset:0;z-index:72;background:var(--m-scrim);display:flex;align-items:flex-end}
.yx-sheet-panel{width:100%;box-sizing:border-box;background:var(--sheet);border-radius:14px 14px 0 0;padding:16px 16px 20px;display:flex;flex-direction:column;gap:10px;box-shadow:0 -8px 30px rgba(0,0,0,.28)}
.yx-sheet-panel h2{margin:0 0 2px;font-size:15px;color:var(--ink)}
.yx-sheet-panel label{display:block;font-size:12px;color:var(--muted);margin-bottom:3px}
.yx-sheet-panel .yx-select{max-width:none;width:100%;box-sizing:border-box;padding:8px 10px;font-size:14px}
.yx-sheet-actions{display:flex;gap:8px;margin-top:2px}
.yx-sheet-actions .yx-btn{border:1px solid var(--line);background:var(--ctl);color:var(--ctl-ink);padding:8px 12px;font-size:13px;flex:1}
.yx-sheet-panel .yx-new{width:100%;padding:10px;font-size:14px;margin-top:4px}
.yx-flow-body{flex:1;min-height:0;display:flex}
.yx-flow-side{width:264px;flex:none;box-sizing:border-box;border-right:1px solid var(--line);padding:12px;display:flex;flex-direction:column;gap:10px;min-height:0}
.yx-flow-search{display:block;flex:none}
.yx-flow-filter{padding-left:9px}
.yx-flow-list{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:4px}
.yx-flow-pipe{display:block;width:100%;box-sizing:border-box;text-align:left;border:1px solid transparent;background:none;color:var(--ink);border-radius:8px;padding:8px 10px;cursor:pointer;font:inherit}
.yx-flow-pipe:hover{background:var(--hover)}
.yx-flow-pipe[aria-pressed="true"]{background:var(--seg);border-color:var(--line)}
.yx-flow-pipe-name{font-size:13px;font-weight:600;line-height:1.45;word-break:break-word}
.yx-flow-pipe-meta{font-size:11.5px;color:var(--muted);margin-top:2px}
.yx-flow-main{flex:1;min-width:0;min-height:0;overflow-y:auto;box-sizing:border-box;padding:16px 20px 24px}
.yx-flow-head{display:flex;align-items:flex-start;gap:10px;margin-bottom:12px}
.yx-flow-title{font-size:16px;font-weight:650;line-height:1.4;margin:0;min-width:0;word-break:break-word}
.yx-flow-meta{font-size:12px;color:var(--m-muted);margin-top:3px}
.yx-flow-runbox{border:1px solid var(--m-line);background:var(--m-soft);border-radius:10px;padding:12px;margin:10px 0 14px}
.yx-flow-runbox textarea{width:100%;box-sizing:border-box;border:1px solid var(--m-line);background:var(--m-bg);color:var(--m-ink);border-radius:7px;padding:7px 9px;font:12px/1.5 ui-monospace,Menlo,monospace;resize:vertical;outline:none}
.yx-flow-section{margin-top:16px;padding-top:14px;border-top:1px solid var(--line)}
.yx-flow-section-title{display:flex;align-items:center;gap:8px;margin:0 0 9px;font-size:13px;font-weight:650;color:var(--ink)}
.yx-flow-count{font-size:12px;color:var(--m-muted);font-weight:400}
.yx-flow-runs{display:flex;flex-direction:column;gap:5px}
.yx-flow-run{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;width:100%;box-sizing:border-box;text-align:left;border:1px solid var(--m-line-soft);background:var(--m-bg);color:var(--ink);border-radius:8px;padding:8px 10px;cursor:pointer;font:inherit}
.yx-flow-run:hover{background:var(--hover)}
.yx-flow-run[aria-pressed="true"]{border-color:var(--focus);background:var(--seg)}
.yx-flow-run-id{font:600 12.5px/1.4 ui-monospace,Menlo,monospace}
.yx-flow-run-meta{font-size:11.5px;color:var(--m-muted);margin-left:auto;text-align:right}
.yx-fstatus{display:inline-flex;align-items:center;border-radius:999px;padding:1px 7px;font-size:11.5px;font-weight:600;line-height:1.6;background:var(--seg);color:var(--m-muted)}
.yx-fstatus[data-status="SUCCESS"]{background:var(--ok-bg);color:var(--ok)}
.yx-fstatus[data-status="FAIL"]{background:var(--err-bg);color:var(--err)}
.yx-fstatus[data-status="RUNNING"],.yx-fstatus[data-status="WAITING"]{background:var(--m-warn-bg);color:var(--m-warn)}
.yx-flow-detail{border:1px solid var(--m-line);border-radius:10px;padding:12px;background:var(--m-soft)}
.yx-flow-stage{border-top:1px solid var(--m-line-soft);padding:9px 0 2px}
.yx-flow-stage:first-child{border-top:0;padding-top:0}
.yx-flow-stage-head{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:600}
.yx-flow-job{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;padding:5px 0 0 14px;font-size:12px;color:var(--m-ink2)}
.yx-flow-job-meta{font-size:11.5px;color:var(--m-muted);margin-left:auto}
.yx-flow-empty{color:var(--m-muted);font-size:12.5px;padding:12px 0}
.yx-rte{border:1px solid var(--m-line);border-radius:8px;background:var(--m-soft);overflow:hidden}
.yx-rte:focus-within{border-color:var(--focus)}
.yx-rte-toolbar{display:flex;flex-wrap:wrap;gap:2px;padding:4px 6px;border-bottom:1px solid var(--m-line-soft);background:var(--m-bg)}
.yx-rte-linkrow{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px;border-bottom:1px solid var(--m-line-soft);background:var(--m-bg)}
.yx-rte-btn{border:0;background:none;color:var(--m-ink2);font:inherit;font-size:12.5px;line-height:1.5;padding:3px 6px;border-radius:4px;cursor:pointer;min-width:24px}
.yx-rte-btn:hover{background:var(--hover);color:var(--m-ink)}
.yx-rte-body{min-height:132px;max-height:280px;overflow-y:auto;padding:9px 11px;outline:none;font-size:13.5px;line-height:1.65;color:var(--m-ink);word-break:break-word}
.yx-rte-body:empty:before{content:attr(data-placeholder);color:var(--m-muted);pointer-events:none}
.yx-rte-body p{margin:0 0 8px}
.yx-rte-body p:last-child{margin-bottom:0}
.yx-rte-body h3{margin:10px 0 6px;font-size:15px}
.yx-rte-body blockquote{margin:8px 0;padding:2px 10px;border-left:3px solid var(--m-line);color:var(--m-ink2)}
.yx-rte-body pre{margin:8px 0;padding:8px 10px;background:var(--m-bg);border:1px solid var(--m-line-soft);border-radius:6px;overflow-x:auto;font:12.5px/1.55 ui-monospace,Menlo,monospace}
.yx-rte-body ul,.yx-rte-body ol{margin:4px 0 8px;padding-left:22px}
.yx-rte-body a{color:var(--m-link)}
.yx-rte-body img{max-width:100%;height:auto;border-radius:6px;display:block;margin:6px 0}
.yx-attach-list{display:flex;flex-direction:column;gap:5px;margin-bottom:6px}
.yx-attach-item{display:flex;align-items:center;gap:8px;border:1px solid var(--m-line-soft);border-radius:7px;padding:6px 9px;background:var(--m-bg)}
.yx-attach-name{flex:1;min-width:0;font-size:12.5px;word-break:break-all}
.yx-attach-size{flex:none;font-size:11.5px;color:var(--m-muted)}
.yx-attach-remove{flex:none;border:0;background:none;color:var(--m-muted);cursor:pointer;font-size:15px;line-height:1;padding:2px 4px;border-radius:4px}
.yx-attach-remove:hover{background:var(--hover);color:var(--m-ink)}
.yx-attach-remove:disabled{cursor:default;opacity:.5}
.yx-create-row{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px}
@media (hover:none){.yx-acts{opacity:1;pointer-events:auto}}
@media (max-width:880px){
  .yx-bar{flex-wrap:wrap;gap:8px 10px;padding:10px 12px}
  .yx-h1{font-size:14px}
  .yx-i-brand{flex:1 1 auto}
  .yx-i-brand .yx-select{max-width:96px}
  .yx-i-org{display:none}
  .yx-i-search{flex:1 1 100%;max-width:none}
  .yx-search-row{display:flex;gap:8px;width:100%;order:1}
  .yx-search{flex:1 1 auto;max-width:none}
  .yx-input{font-size:14px;padding:8px 10px 8px 28px}
  .yx-actions{display:contents}
  .yx-i-filter,.yx-i-btn,.yx-i-total,.yx-i-badge{display:none}
  .yx-more{display:inline-flex;align-items:center;border:1px solid var(--line);background:var(--ctl);border-radius:5px;padding:7px 12px;font:inherit;font-size:13px;color:var(--ctl-ink);cursor:pointer;flex:none}
  .yx-notice{padding:7px 12px}
  .yx-group-label{padding:8px 12px 0}
  .yx-board{flex-direction:column;padding:0;overflow-x:hidden;overflow-y:auto}
  .yx-col{flex:none;min-width:0}
  .yx-col + .yx-col{border-left:0;border-top:1px solid var(--line)}
  .yx-head{padding:9px 12px 8px}
      .yx-row{padding:10px 12px}
      .yx-title{font-size:15px}
      .yx-rows{flex:none;overflow:visible;padding-bottom:14px}
      .yx-flow-body{flex-direction:column;overflow-y:auto}
      .yx-flow-side{width:auto;max-height:210px;border-right:0;border-bottom:1px solid var(--line)}
      .yx-flow-main{overflow:visible;padding:12px}
    }
@media (max-width:640px){.yx-create-row{grid-template-columns:1fr}}
`

    // 可流转状态列表：看板行内和详情抽屉都用这一份，避免两处各写一套错误处理
    async function loadTransitions(id, orgId) {
      return rpc('transitions', { id, orgId })
    }

    // 面板是透明底，配色必须跟着宿主走：宿主属性优先，其次采样宿主实际背景亮度
    function hostIsDark() {
      if (typeof document === 'undefined') return false
      const root = document.documentElement
      const body = document.body
      if (!root) return false
      if (body?.hasAttribute('data-ds-dark-theme')) return true
      if (root.getAttribute('data-theme') === 'dark' || root.classList.contains('dark')) return true
      const opaque = (value) => value && value !== 'transparent' && !/^rgba\(0, 0, 0, 0\)$/.test(value)
      const sample = [body, root].filter(Boolean).map((el) => getComputedStyle(el).backgroundColor).find(opaque)
      if (!sample) return window.matchMedia('(prefers-color-scheme: dark)').matches
      const [r, g, b] = (sample.match(/[\d.]+/g) || []).slice(0, 3).map(Number)
      const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
      // 亮度低于 0.35 视为深色底（#17161a ≈ 0.01，#fcfbf7 ≈ 0.97，中间留足余量）
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) < 0.35
    }

    function useHostTheme() {
      const [dark, setDark] = useState(() => hostIsDark())
      useEffect(() => {
        const sync = () => setDark(hostIsDark())
        const observer = new MutationObserver(sync)
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] })
        if (document.body) observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme', 'style', 'data-ds-dark-theme'] })
        const media = window.matchMedia('(prefers-color-scheme: dark)')
        media.addEventListener('change', sync)
        return () => { observer.disconnect(); media.removeEventListener('change', sync) }
      }, [])
      return dark
    }

    function FeatureTabs({ active, flowAvailable, onChange }) {
      if (!flowAvailable) return null
      return h('nav', { className: 'yx-tabbar', role: 'tablist', 'aria-label': '功能切换' },
        [{ id: 'board', name: '看板' }, { id: 'flow', name: '流水线' }].map((item) => h('button', {
          key: item.id,
          type: 'button',
          role: 'tab',
          className: 'yx-tab',
          'aria-selected': active === item.id,
          onClick: () => { if (active !== item.id) onChange(item.id) },
        }, item.name)))
    }

    function useFlowPipelines(orgId, reloadKey) {
      const [state, setState] = useState({ pipelines: null, total: 0, loading: false, error: '' })
      useEffect(() => {
        let stop = false
        setState((current) => ({ ...current, loading: true, error: '' }))
        rpc('pipelines', { orgId: orgId || undefined, page: 1, perPage: 30 }).then((data) => {
          if (stop) return
          const list = Array.isArray(data?.items) ? data.items : []
          setState({ pipelines: list, total: Number(data?.total) || list.length, loading: false, error: '' })
        }).catch((err) => {
          if (stop) return
          setState((current) => ({
            pipelines: current.pipelines || [], total: current.total, loading: false, error: err.message,
          }))
        })
        return () => { stop = true }
      }, [orgId, reloadKey])
      return state
    }

    function useStoredFlowPipeline(pipelines) {
      const [selectedPipelineId, setSelectedPipelineId] = useState(() => localStorage.getItem('yunxiao.flowPipelineId') || '')
      useEffect(() => {
        if (!Array.isArray(pipelines)) return
        setSelectedPipelineId((current) => {
          const next = pipelines.some((item) => item.pipelineId === current) ? current : (pipelines[0]?.pipelineId || '')
          if (next) localStorage.setItem('yunxiao.flowPipelineId', next)
          return next
        })
      }, [pipelines])
      function choosePipeline(pipelineId) {
        localStorage.setItem('yunxiao.flowPipelineId', pipelineId)
        setSelectedPipelineId(pipelineId)
      }
      return [selectedPipelineId, choosePipeline]
    }

    function useFlowRuns(orgId, pipelineId, reloadKey, liveTick) {
      const [state, setState] = useState({ runs: null, total: 0, loading: false, error: '' })
      useEffect(() => {
        if (!pipelineId) {
          setState({ runs: [], total: 0, loading: false, error: '' })
          return undefined
        }
        let stop = false
        setState((current) => ({ ...current, loading: true, error: '' }))
        rpc('pipelineRuns', {
          orgId: orgId || undefined, pipelineId, page: 1, perPage: 10,
        }).then((data) => {
          if (stop) return
          const items = Array.isArray(data?.items) ? data.items : []
          setState({ runs: items, total: Number(data?.total) || items.length, loading: false, error: '' })
        }).catch((err) => {
          if (stop) return
          setState({ runs: [], total: 0, loading: false, error: err.message })
        })
        return () => { stop = true }
      }, [pipelineId, orgId, reloadKey, liveTick])
      return state
    }

    function useStoredFlowRun(runs) {
      const [selectedRunId, setSelectedRunId] = useState('')
      useEffect(() => {
        if (!Array.isArray(runs)) return
        setSelectedRunId((current) => (
          runs.some((item) => item.pipelineRunId === current) ? current : (runs[0]?.pipelineRunId || '')
        ))
      }, [runs])
      return [selectedRunId, setSelectedRunId]
    }

    function useFlowRunDetail(orgId, pipelineId, runId, reloadKey, liveTick) {
      const [state, setState] = useState({ detail: null, runId: '', loading: false, error: '' })
      useEffect(() => {
        if (!pipelineId || !runId) {
          setState({ detail: null, runId: '', loading: false, error: '' })
          return undefined
        }
        let stop = false
        setState((current) => ({
          detail: current.runId === runId ? current.detail : null,
          runId, loading: true, error: '',
        }))
        rpc('pipelineRun', {
          orgId: orgId || undefined, pipelineId, pipelineRunId: runId,
        }).then((data) => {
          if (!stop) setState({ detail: data, runId, loading: false, error: '' })
        }).catch((err) => {
          if (!stop) setState({ detail: null, runId, loading: false, error: err.message })
        })
        return () => { stop = true }
      }, [pipelineId, runId, orgId, reloadKey, liveTick])
      return state
    }

    function parseFlowRunParams(text) {
      const trimmed = String(text ?? '').trim()
      if (!trimmed) return null
      let parsed
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        throw new Error('运行参数必须是合法的 JSON 对象')
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('运行参数必须是 JSON 对象')
      }
      return parsed
    }

    function FlowPipelineSidebar({
      pipelines, total, loading, filter, onFilterChange, selectedId, onSelect,
    }) {
      const visible = (pipelines || []).filter((item) => {
        const keyword = filter.trim().toLowerCase()
        return !keyword || String(item.pipelineName || '').toLowerCase().includes(keyword)
      })
      return h('aside', { className: 'yx-flow-side' },
        h('label', { className: 'yx-flow-search' },
          h('input', {
            className: 'yx-input yx-flow-filter', value: filter, placeholder: '搜索流水线',
            'aria-label': '搜索流水线', onChange: (event) => onFilterChange(event.target.value),
          })),
        !loading && pipelines?.length
          ? h('div', { style: { fontSize: 12, color: 'var(--m-muted)' } },
              `共 ${total} 条${total > pipelines.length ? `，显示前 ${pipelines.length} 条` : ''}`)
          : null,
        loading && !pipelines ? h('div', { className: 'yx-flow-empty' }, '加载中…') : null,
        !loading && pipelines && !pipelines.length ? h('div', { className: 'yx-flow-empty' }, '暂无可见流水线') : null,
        h('div', { className: 'yx-flow-list' },
          visible.map((item) => h('button', {
            key: item.pipelineId, type: 'button', className: 'yx-flow-pipe',
            'aria-pressed': item.pipelineId === selectedId,
            onClick: () => onSelect(item.pipelineId),
          },
            h('div', { className: 'yx-flow-pipe-name' }, item.pipelineName || `流水线 ${item.pipelineId}`),
            h('div', { className: 'yx-flow-pipe-meta' },
              `#${item.pipelineId}${item.createTime ? ` · ${formatTime(item.createTime, true)}` : ''}`)))),
        !loading && (pipelines || []).length > 0 && visible.length === 0
          ? h('div', { className: 'yx-flow-empty' }, '没有匹配的流水线')
          : null)
    }

    function FlowRunHistory({ runs, total, loading, error, selectedRunId, onSelect }) {
      return h('section', { className: 'yx-flow-section' },
        h('h3', { className: 'yx-flow-section-title' },
          '运行记录',
          h('span', { className: 'yx-flow-count' }, loading ? '加载中…' : `${total} 条`)),
        error ? h('div', {
          role: 'alert',
          style: { color: 'var(--m-err)', background: 'var(--m-err-bg)', borderRadius: 8, padding: '7px 10px', fontSize: 12.5, marginBottom: 8 },
        }, error) : null,
        runs?.length
          ? h('div', { className: 'yx-flow-runs' },
              runs.map((run) => h('button', {
                key: run.pipelineRunId, type: 'button', className: 'yx-flow-run',
                'aria-pressed': run.pipelineRunId === selectedRunId,
                onClick: () => onSelect(run.pipelineRunId),
              },
                h('span', { className: 'yx-flow-run-id' }, `#${run.pipelineRunId}`),
                h('span', { className: 'yx-fstatus', 'data-status': run.status }, flowStatusLabel(run.status)),
                h('span', { style: { fontSize: 12, color: 'var(--m-ink2)' } }, flowTriggerLabel(run.triggerMode)),
                h('span', { className: 'yx-flow-run-meta' },
                  [
                    run.startTime ? `开始 ${formatTime(run.startTime)}` : '',
                    run.startTime && run.endTime ? `耗时 ${formatDuration(run.endTime - run.startTime)}` : '',
                  ].filter(Boolean).join(' · ')))))
          : (!loading ? h('div', { className: 'yx-flow-empty' }, '暂无运行记录') : null),
        !loading && total > (runs?.length || 0)
          ? h('div', { style: { fontSize: 11.5, color: 'var(--m-muted)', marginTop: 6 } },
              `仅显示最近的 ${runs?.length || 0} 条运行记录`)
          : null)
    }

    function FlowRunDetailSection({ selectedRunId, detail, loading, error }) {
      return h('section', { className: 'yx-flow-section' },
        h('h3', { className: 'yx-flow-section-title' }, selectedRunId ? `运行详情 #${selectedRunId}` : '运行详情'),
        loading && !detail
          ? h('div', { className: 'yx-flow-empty' }, '加载运行详情…')
          : error
            ? h('div', {
                role: 'alert',
                style: { color: 'var(--m-err)', background: 'var(--m-err-bg)', borderRadius: 8, padding: '7px 10px', fontSize: 12.5 },
              }, error)
            : detail
              ? h('div', { className: 'yx-flow-detail' },
                  h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 10px', marginBottom: 9 } },
                    h('span', { className: 'yx-fstatus', 'data-status': detail.status }, flowStatusLabel(detail.status)),
                    h('span', { className: 'yx-flow-meta' },
                      `${flowTriggerLabel(detail.triggerMode)} · 开始 ${detail.startTime ? formatTime(detail.startTime) : '—'}${detail.endTime ? ` · 结束 ${formatTime(detail.endTime)}` : ''}`)),
                  detail.stages?.length
                    ? detail.stages.map((stage) => h('div', { key: stage.index, className: 'yx-flow-stage' },
                        h('div', { className: 'yx-flow-stage-head' },
                          h('span', { className: 'yx-fstatus', 'data-status': stage.status }, flowStatusLabel(stage.status)),
                          h('span', null, stage.name || stage.index)),
                        (stage.jobs || []).map((job, jobIndex) => h('div', {
                          key: `${stage.index}:${job.id}:${jobIndex}`, className: 'yx-flow-job',
                        },
                          h('span', null, job.name || job.id || '任务'),
                          h('span', { className: 'yx-fstatus', 'data-status': job.status }, flowStatusLabel(job.status)),
                          h('span', { className: 'yx-flow-job-meta' },
                            [
                              job.startTime ? formatTime(job.startTime) : '',
                              job.runnerStatus ? `Runner ${job.runnerStatus}` : '',
                            ].filter(Boolean).join(' · '))))))
                    : h('div', { className: 'yx-flow-empty' }, '暂无阶段信息'))
              : h('div', { className: 'yx-flow-empty' }, selectedRunId ? '加载运行详情…' : '选择一次运行查看阶段与任务状态'))
    }

    function FlowPanel({ orgId, orgName, onClose }) {
      const dark = useHostTheme()
      const [pipelineFilter, setPipelineFilter] = useState('')
      const [pipeTick, setPipeTick] = useState(0)
      const [runsTick, setRunsTick] = useState(0)
      const [detailTick, setDetailTick] = useState(0)
      const [liveTick, setLiveTick] = useState(0)
      const [runOpen, setRunOpen] = useState(false)
      const [runParams, setRunParams] = useState('')
      const [runError, setRunError] = useState('')
      const [running, setRunning] = useState(false)
      const [notice, setNotice] = useState('')
      const pipelineState = useFlowPipelines(orgId, pipeTick)
      const [selectedPipelineId, choosePipelineId] = useStoredFlowPipeline(pipelineState.pipelines)
      const runState = useFlowRuns(orgId, selectedPipelineId, runsTick, liveTick)
      const [selectedRunId, setSelectedRunId] = useStoredFlowRun(runState.runs)
      const detailState = useFlowRunDetail(orgId, selectedPipelineId, selectedRunId, detailTick, liveTick)

      const hasActiveRun = (runState.runs || []).some(flowRunActive) || flowRunActive(detailState.detail)
      useEffect(() => {
        if (!hasActiveRun) return undefined
        const timer = setInterval(() => setLiveTick((value) => value + 1), 5000)
        return () => clearInterval(timer)
      }, [hasActiveRun, selectedPipelineId, selectedRunId])

      function refreshAll() {
        setPipeTick((value) => value + 1)
        setRunsTick((value) => value + 1)
        setDetailTick((value) => value + 1)
        setNotice('')
      }

      function choosePipeline(pipelineId) {
        choosePipelineId(pipelineId)
        setSelectedRunId('')
        setRunOpen(false)
        setRunParams('')
        setRunError('')
        setNotice('')
      }

      async function submitRun() {
        setRunError('')
        setNotice('')
        let params
        try {
          params = parseFlowRunParams(runParams)
        } catch (err) {
          setRunError(err.message)
          return
        }
        setRunning(true)
        try {
          const result = await rpc('runPipeline', {
            orgId: orgId || undefined, pipelineId: selectedPipelineId, ...(params ? { params } : {}),
          })
          setNotice(`已触发流水线运行 #${result.pipelineRunId}`)
          setRunOpen(false)
          setRunParams('')
          setSelectedRunId(result.pipelineRunId)
          setRunsTick((value) => value + 1)
          setDetailTick((value) => value + 1)
        } catch (err) {
          setRunError(err.message)
        } finally {
          setRunning(false)
        }
      }

      const selectedPipeline = (pipelineState.pipelines || []).find((item) => item.pipelineId === selectedPipelineId) || null
      return h('div', { className: 'yx-app', 'data-yx-theme': dark ? 'dark' : 'light' },
        h('style', null, CSS),
        h(FeatureTabs, {
          active: 'flow', flowAvailable: true,
          onChange: (tab) => { if (tab === 'board') onClose() },
        }),
        h('header', { className: 'yx-bar' },
          h('div', { className: 'yx-i-brand' },
            h('h1', { className: 'yx-h1' }, '云效流水线'),
            orgName ? h('span', { style: { fontSize: 12, color: 'var(--m-muted)' } }, orgName) : null),
          h('div', { className: 'yx-actions' },
            h('button', {
              className: 'yx-btn', type: 'button', disabled: pipelineState.loading, onClick: refreshAll,
            }, pipelineState.loading ? '刷新中…' : '刷新'))),
        notice ? h('div', { className: 'yx-notice', role: 'status', 'data-kind': 'ok' }, notice) : null,
        pipelineState.error ? h('div', { className: 'yx-notice', role: 'alert' }, pipelineState.error) : null,
        h('div', { className: 'yx-flow-body' },
          h(FlowPipelineSidebar, {
            pipelines: pipelineState.pipelines, total: pipelineState.total, loading: pipelineState.loading,
            filter: pipelineFilter, onFilterChange: setPipelineFilter,
            selectedId: selectedPipelineId, onSelect: choosePipeline,
          }),
          h('main', { className: 'yx-flow-main' },
            !selectedPipeline
              ? h('div', { className: 'yx-flow-empty' }, pipelineState.pipelines?.length
                  ? '请选择左侧流水线'
                  : (pipelineState.loading ? '加载流水线…' : '暂无可查看的流水线'))
              : h('div', null,
                  h('div', { className: 'yx-flow-head' },
                    h('div', { style: { minWidth: 0, flex: 1 } },
                      h('h2', { className: 'yx-flow-title' }, selectedPipeline.pipelineName || `流水线 ${selectedPipeline.pipelineId}`),
                      h('div', { className: 'yx-flow-meta' },
                        `流水线 #${selectedPipeline.pipelineId}${selectedPipeline.createTime ? ` · 创建于 ${formatTime(selectedPipeline.createTime)}` : ''}`)),
                    h('button', {
                      className: 'yx-new', type: 'button',
                      onClick: () => { setRunOpen((value) => !value); setRunError(''); setNotice('') },
                    }, runOpen ? '收起运行参数' : '运行流水线')),
                  runOpen ? h('div', { className: 'yx-flow-runbox' },
                    h('div', { style: { fontSize: 12.5, fontWeight: 600, marginBottom: 5 } }, '运行参数（可选，JSON 对象）'),
                    h('textarea', {
                      rows: 3, value: runParams, placeholder: '例如 {"envs":{"ENV":"test"}}',
                      'aria-label': '运行参数 JSON', onChange: (event) => setRunParams(event.target.value),
                    }),
                    h('div', { style: { fontSize: 11.5, color: 'var(--m-muted)', margin: '5px 0 8px' } },
                      '不填参数将按流水线默认配置运行；参数格式由云效流水线定义。触发运行需要流水线读写权限。'),
                    runError ? h('div', {
                      role: 'alert',
                      style: { color: 'var(--m-err)', background: 'var(--m-err-bg)', borderRadius: 8, padding: '7px 10px', fontSize: 12.5, marginBottom: 8 },
                    }, runError) : null,
                    h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
                      h('button', {
                        type: 'button', onClick: () => { setRunOpen(false); setRunError(''); setRunParams('') },
                        style: { border: '1px solid var(--m-line)', background: 'var(--m-bg)', color: 'var(--m-ink2)', borderRadius: 8, padding: '6px 13px', cursor: 'pointer', fontSize: 12.5 },
                      }, '取消'),
                      h('button', {
                        type: 'button', className: 'yx-new', disabled: running, onClick: submitRun,
                      }, running ? '运行中…' : '确认运行')))
                    : null,
                  h(FlowRunHistory, {
                    runs: runState.runs, total: runState.total, loading: runState.loading, error: runState.error,
                    selectedRunId, onSelect: (runId) => { setSelectedRunId(runId); setNotice('') },
                  }),
                  h(FlowRunDetailSection, {
                    selectedRunId, detail: detailState.detail, loading: detailState.loading, error: detailState.error,
                  })))))
    }

    function Board({ ctx }) {
      const dark = useHostTheme()
      const [projects, setProjects] = useState([])
      const [spaceId, setSpaceId] = useState(() => localStorage.getItem(SPACE_KEY) || '')
      const [category, setCategory] = useState(() => localStorage.getItem(CATEGORY_KEY) === 'Bug' ? 'Bug' : 'Req')
      const [draft, setDraft] = useState('')
      const [q, setQ] = useState('')
      const [priority, setPriority] = useState(() => localStorage.getItem(PRIORITY_KEY) || '')
      const [tick, setTick] = useState(0)
      const [assignee, setAssignee] = useState(() => {
        const saved = localStorage.getItem(SPACE_KEY) || ''
        return saved ? (localStorage.getItem(assigneeKey(saved)) || '') : ''
      })
      const [people, setPeople] = useState([])
      const [columns, setColumns] = useState(null)
      const [error, setError] = useState(null)
      const [loading, setLoading] = useState(false)
      const [open, setOpen] = useState({})
      const [cardError, setCardError] = useState({})
      const [detail, setDetail] = useState(null)
      const [picker, setPicker] = useState(null)
      const [dragging, setDragging] = useState(null)
      const [dropTarget, setDropTarget] = useState(null)
      const [settings, setSettings] = useState(null)
      const [helpOpen, setHelpOpen] = useState(false)
      const [sheetOpen, setSheetOpen] = useState(false)
      const [flowCapabilities, setFlowCapabilities] = useState({ available: false, provisional: false, error: '' })
      const [flowOpen, setFlowOpen] = useState(false)
      const [flowCheckTick, setFlowCheckTick] = useState(0)
      const [orgs, setOrgs] = useState({ organizations: [], organizationId: '', edition: '', error: null })
      const [versionInfo, setVersionInfo] = useState(null)
      const [upgradeState, setUpgradeState] = useState(null)
      const [createOpen, setCreateOpen] = useState(false)
      const [createForm, setCreateForm] = useState({ subject: '', descriptionHtml: '', assignedTo: '' })
      const [createFiles, setCreateFiles] = useState([])
      const [attachError, setAttachError] = useState('')
      const [uploadProgress, setUploadProgress] = useState(null)
      const [createTone, setCreateTone] = useState('ok')
      const attachInputRef = useRef(null)
      // 描述里的粘贴图片：id → File，提交时按 id 上传并替换占位地址
      const inlineImagesRef = useRef(new Map())
      const [members, setMembers] = useState([])
      const [workitemTypes, setWorkitemTypes] = useState([])
      const [typesLoading, setTypesLoading] = useState(false)
      const [typesError, setTypesError] = useState('')
      const typesRequestId = useRef(0)
      const detailRequestId = useRef(0)
      // 记录负责人下拉缓存属于哪个项目；选项列表本身只有 people 这一份 state
      const peopleSpace = useRef('')
      const [creating, setCreating] = useState(false)
      const [createError, setCreateError] = useState('')
      const [createResult, setCreateResult] = useState('')
      const orgId = orgs.organizationId || ''
      const cardsById = new Map((columns || []).flatMap((col) => col.cards.map((card) => [card.id, card])))
      const workspaces = ctx.workspaces.list.getSnapshot().items

      useEffect(() => {
        let stop = false
        rpc('version').then((data) => { if (!stop) setVersionInfo(data) }).catch(() => {})
        return () => { stop = true }
      }, [])

      useEffect(() => {
        let stop = false
        rpc('flowCapabilities', { orgId: orgId || undefined }).then((data) => {
          if (!stop) setFlowCapabilities(data || { available: false, provisional: false, error: '' })
        }).catch((err) => {
          if (!stop) {
            setFlowCapabilities({
              available: true, provisional: true, error: err?.message || '读取流水线权限失败',
            })
          }
        })
        return () => { stop = true }
      }, [orgId, tick, flowCheckTick])

      async function upgradePlugin() {
        setUpgradeState({ status: 'running' })
        try {
          // 自定义头让跨域页面无法直接触发安装（带自定义头的跨域请求要先过预检）
          const result = await rpc('update', undefined, { 'x-dsh-taskboard-action': 'update' })
          setVersionInfo((info) => info
            ? { ...info, current: result.version, latest: result.version, updateAvailable: false, pendingRestart: true }
            : info)
          setUpgradeState({ status: 'done', version: result.version })
        } catch (err) {
          setUpgradeState({ status: 'failed', error: err.message })
        }
      }

      useEffect(() => {
        const timer = setTimeout(() => setQ(draft.trim()), 300)
        return () => clearTimeout(timer)
      }, [draft])

      useEffect(() => {
        let stop = false
        rpc('projects', orgId || undefined).then((list) => {
          if (stop) return
          setProjects(list)
          setSpaceId((current) => {
            const keep = current && list.some((item) => item.id === current)
            const next = keep ? current : (list[0]?.id || '')
            if (next) localStorage.setItem(SPACE_KEY, next)
            // 项目换掉了（含首次恢复），负责人筛选跟着新项目读回
            if (next !== current) switchAssignee(next)
            return next
          })
        }).catch((err) => { if (!stop) setError(err) })
        return () => { stop = true }
      }, [orgs.organizationId])

      useEffect(() => {
        let stop = false
        rpc('organizations').then((data) => {
          if (stop) return
          // 本地记住的组织优先：配置里没有、组织列表里存在才用，避免指到一个已退出的组织
          const wanted = localStorage.getItem(ORG_KEY) || ''
          if (wanted && !data.organizationId && data.organizations.some((org) => org.id === wanted)) {
            data = { ...data, organizationId: wanted }
          }
          setOrgs(data)
        }).catch(() => {})
        return () => { stop = true }
      }, [])

      useEffect(() => {
        if (!spaceId) return
        let stop = false
        setLoading(true)
        rpc('board', { spaceId, category, q, priority, assignee, orgId }).then((board) => {
          if (stop) return
          applyBoard(board, spaceId)
          setError(null)
        }).catch((err) => {
          if (!stop) setError(err)
        }).finally(() => { if (!stop) setLoading(false) })
        return () => { stop = true }
      }, [spaceId, category, q, priority, assignee, tick, orgs.organizationId])

      // 负责人选项来自项目成员，与当前筛选无关：记住的负责人即使筛选下没有卡片也能显示名字
      useEffect(() => {
        if (!spaceId) return
        let stop = false
        rpc('projectMembers', { spaceId, orgId: orgId || undefined }).then((members) => {
          if (stop) return
          if (peopleSpace.current !== spaceId) peopleSpace.current = spaceId
          setPeople((known) => mergeMemberOptions(known, members))
        }).catch(() => {})
        return () => { stop = true }
      }, [spaceId, orgId])

      // 看板数据的唯一写入口：写列 + 按项目累积负责人下拉选项（筛选后列表不能缩水）
      function applyBoard(board, boardSpaceId) {
        setColumns(board.columns)
        setPeople((known) => mergePeople(peopleSpace.current === boardSpaceId ? known : [], board.columns))
        peopleSpace.current = boardSpaceId
      }

      function choosePriority(value) {
        if (value) localStorage.setItem(PRIORITY_KEY, value)
        else localStorage.removeItem(PRIORITY_KEY)
        setPriority(value)
      }

      // 负责人筛选按项目各记一份，换项目互不覆盖
      function chooseAssignee(value, targetSpace = spaceId) {
        if (targetSpace) {
          if (value) {
            localStorage.setItem(assigneeKey(targetSpace), value)
            // 记住名字：负责人退出项目后选项仍能显示上次的名字
            const name = people.find((person) => person.id === value)?.name
            if (name) localStorage.setItem(assigneeNameKey(targetSpace), name)
          } else {
            localStorage.removeItem(assigneeKey(targetSpace))
            localStorage.removeItem(assigneeNameKey(targetSpace))
          }
        }
        setAssignee(value)
      }

      // 换项目后读回该项目自己记住的负责人，没有就是「全部负责人」
      function assigneeOf(nextSpace) {
        return nextSpace ? (localStorage.getItem(assigneeKey(nextSpace)) || '') : ''
      }

      function switchAssignee(nextSpace) {
        peopleSpace.current = ''
        setPeople([])
        setAssignee(assigneeOf(nextSpace))
      }

      // 负责人 userId 是项目维度的，换组织/重建连接先清空，落到具体项目后再读回该项目的筛选
      function resetAssigneeFilter() {
        // 只清界面状态，不动 localStorage：旧项目记住的负责人要在切回来时仍在
        setAssignee('')
        peopleSpace.current = ''
        setPeople([])
      }

      // 组织切换、设置重建最后都会落到 nextSpace，对齐成和 chooseSpace 一样的读回逻辑
      function landAssignee(nextSpace) {
        if (nextSpace) {
          switchAssignee(nextSpace)
          return assigneeOf(nextSpace)
        }
        resetAssigneeFilter()
        return ''
      }

      function chooseSpace(id) {
        localStorage.setItem(SPACE_KEY, id)
        switchAssignee(id)
        setSpaceId(id)
      }

      async function openCreate() {
        setCreateOpen(true)
        setCreateError('')
        setCreateResult('')
        setCreateTone('ok')
        setCreateForm({ subject: '', descriptionHtml: '', assignedTo: '', workitemTypeId: '' })
        setCreateFiles([])
        setAttachError('')
        setUploadProgress(null)
        inlineImagesRef.current = new Map()
        setMembers([])
        setWorkitemTypes([])
        setTypesError('')
        const requestId = ++typesRequestId.current
        setTypesLoading(true)
        const selectedSpace = spaceId
        const selectedCategory = category
        const selectedOrg = orgId
        const [memberResult, typeResult] = await Promise.allSettled([
          rpc('projectMembers', { spaceId: selectedSpace, orgId: selectedOrg }),
          rpc('workitemTypes', { spaceId: selectedSpace, category: selectedCategory, orgId: selectedOrg }),
        ])
        if (requestId !== typesRequestId.current) return
        if (memberResult.status === 'fulfilled') setMembers(memberResult.value)
        else setCreateError(memberResult.reason.message)
        if (typeResult.status === 'fulfilled') setWorkitemTypes(typeResult.value)
        else setTypesError(typeResult.reason.message)
        setTypesLoading(false)
      }

      async function reloadCreateTypes(nextCategory = category, nextSpace = spaceId) {
        const requestId = ++typesRequestId.current
        setWorkitemTypes([])
        setTypesError('')
        setTypesLoading(true)
        setCreateForm((form) => ({ ...form, workitemTypeId: '' }))
        try {
          const types = await rpc('workitemTypes', { spaceId: nextSpace, category: nextCategory, orgId })
          if (requestId === typesRequestId.current) setWorkitemTypes(types)
        } catch (err) {
          if (requestId === typesRequestId.current) setTypesError(err.message)
        } finally {
          if (requestId === typesRequestId.current) setTypesLoading(false)
        }
      }

      function addAttachments(picked) {
        if (!picked.length) return
        const { files, error } = mergeAttachmentFiles(createFiles, picked)
        setCreateFiles(files)
        setAttachError(error)
      }

      function pickAttachments(event) {
        const picked = Array.from(event.target.files || [])
        // 清空 input，重新选同一个文件也能触发 change
        event.target.value = ''
        addAttachments(picked)
      }

      function removeAttachment(index) {
        setCreateFiles((current) => current.filter((_, position) => position !== index))
        setAttachError('')
      }

      // 描述里的粘贴图片：只接受图片且限制单文件大小；通过后由编辑器插入预览
      function acceptInlineImage(id, file) {
        if (!id || !file?.type?.startsWith('image/')) return false
        if (file.size > MAX_ATTACHMENT_BYTES) {
          setCreateError(`图片 ${file.name} 超过 ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)} MB，无法插入描述`)
          return false
        }
        inlineImagesRef.current.set(id, file)
        setCreateError('')
        return true
      }

      async function submitCreate() {
        if (creating) return
        setCreating(true)
        setCreateError('')
        setCreateResult('')
        setCreateTone('ok')
        setUploadProgress(null)
        let created = null
        try {
          const prepared = prepareDescription(createForm.descriptionHtml || '', inlineImagesRef.current)
          // 创建时先不放占位图片地址，等图片上传换成永久地址后再整体写回描述
          const firstHtml = prepared.images.length ? stripInlineImages(prepared.html) : prepared.html
          const description = htmlIsEmpty(firstHtml) ? '' : firstHtml
          created = await rpc('createWorkitem', {
            spaceId,
            category,
            workitemTypeId: createForm.workitemTypeId,
            assignedTo: createForm.assignedTo,
            subject: createForm.subject,
            ...(description ? { description, formatType: 'RICHTEXT' } : {}),
            orgId,
          })
          // 工作项已创建：之后任何失败都只报告在该工作项上，绝不重发创建
          const failures = []
          const label = created.serialNumber || created.id
          let descriptionSaved = false
          if (prepared.images.length) {
            const urls = new Map()
            for (const [index, image] of prepared.images.entries()) {
              setUploadProgress({ stage: '描述图片', done: index, total: prepared.images.length })
              try {
                const stored = await uploadAttachmentFile(created.id, image.file, orgId)
                const url = stored?.embedUrl || embedSrcOf(stored?.embedHtml)
                if (url) urls.set(image.id, url)
                else failures.push(`描述图片 ${image.file.name} 未返回嵌入地址`)
              } catch (err) {
                failures.push(`描述图片 ${image.file.name}：${err.message}`)
              }
            }
            const finalHtml = replaceInlineImages(prepared.html, urls)
            if (htmlIsEmpty(finalHtml)) {
              if (urls.size) failures.push('描述图片已上传，但描述内容为空，未写回')
            } else {
              try {
                await rpc('updateWorkitem', { id: created.id, description: finalHtml, formatType: 'RICHTEXT', orgId })
                descriptionSaved = true
              } catch (err) {
                failures.push(`描述保存失败：${err.message}`)
              }
            }
          }
          // 附件列表是独立附件，和描述内联图片互不影响
          for (const [index, file] of createFiles.entries()) {
            setUploadProgress({ stage: '附件', done: index, total: createFiles.length })
            try {
              await uploadAttachmentFile(created.id, file, orgId)
            } catch (err) {
              failures.push(`${file.name}：${err.message}`)
            }
          }
          if (failures.length) {
            setCreateTone('error')
            setCreateResult(`已创建 ${label}，但 ${failures.length} 项处理失败：${failures.join('；')}`)
          } else {
            const uploaded = []
            if (descriptionSaved) uploaded.push(`${prepared.images.length} 张描述图片`)
            if (createFiles.length) uploaded.push(`${createFiles.length} 个附件`)
            setCreateResult(`已创建 ${label}${uploaded.length ? `，已上传 ${uploaded.join('、')}` : ''}`)
          }
          setCreateOpen(false)
          setCreateFiles([])
          setUploadProgress(null)
          setTick((value) => value + 1)
        } catch (err) {
          if (!created) {
            setCreateError(err.message)
          } else {
            setCreateTone('error')
            setCreateResult(`已创建 ${created.serialNumber || created.id}，但后续处理失败：${err.message}`)
            setCreateOpen(false)
            setTick((value) => value + 1)
          }
        } finally {
          setCreating(false)
          setUploadProgress(null)
        }
      }

      // 切换组织写回插件配置，会话里的 yunxiao 工具也跟着换组织
      async function chooseOrg(id) {
        if (!id || id === orgs.organizationId) return
        localStorage.setItem(ORG_KEY, id)
        setLoading(true)
        setError(null)
        resetAssigneeFilter()
        try {
          await rpc('saveSettings', { organizationId: id })
          setOrgs((current) => ({ ...current, organizationId: id }))
          setSpaceId('')
          setColumns(null)
          const list = await rpc('projects', orgId || undefined)
          setProjects(list)
          const next = list[0]?.id || ''
          if (!next) {
            setLoading(false)
            setError(new Error('这个组织下没有可访问的项目'))
            return
          }
          localStorage.setItem(SPACE_KEY, next)
          setSpaceId(next)
          landAssignee(next)
        } catch (err) {
          setLoading(false)
          setError(err)
        }
      }

      async function showStatuses(card) {
        if (open[card.id]) {
          setOpen((prev) => ({ ...prev, [card.id]: undefined }))
          return
        }
        setCardError((prev) => ({ ...prev, [card.id]: '' }))
        try {
          const list = await loadTransitions(card.id, orgId)
          setOpen((prev) => ({ ...prev, [card.id]: list }))
        } catch (err) {
          setCardError((prev) => ({ ...prev, [card.id]: err.message }))
        }
      }

      async function dropOn(statusId, cardId) {
        const card = cardId ? cardsById.get(cardId) : null
        if (!card || card.statusId === statusId) return
        await move(card, statusId)
      }

      // 云效搜索索引有延迟：先本地搬卡片，避免看起来没生效
      function applyLocalMove(card, statusId) {
        setColumns((prev) => {
          if (!prev) return prev
          const target = prev.find((col) => col.id === statusId)
          if (!target) return prev
          return prev.map((col) => {
            if (col.id === statusId) {
              if (col.cards.some((item) => item.id === card.id)) return col
              return { ...col, cards: [{ ...card, statusId, status: col.label }, ...col.cards], total: col.total + 1 }
            }
            if (!col.cards.some((item) => item.id === card.id)) return col
            return { ...col, cards: col.cards.filter((item) => item.id !== card.id), total: Math.max(0, col.total - 1) }
          })
        })
      }

      // 等索引追平再对齐服务端，避免立刻拉回旧状态
      async function syncBoard() {
        setLoading(true)
        try {
          // 云效搜索索引有 1–2 秒延迟，等它追平再拉看板，否则会立刻看到旧状态
          await new Promise((resolve) => setTimeout(resolve, 1500))
          const board = await rpc('board', { spaceId, category, q, priority, assignee, orgId })
          applyBoard(board, spaceId)
        } finally {
          setLoading(false)
        }
      }

      async function move(card, statusId) {
        try {
          await rpc('transition', { id: card.id, status: statusId, orgId })
          setOpen((prev) => ({ ...prev, [card.id]: undefined }))
          setCardError((prev) => ({ ...prev, [card.id]: '' }))
          applyLocalMove(card, statusId)
          await syncBoard()
        } catch (err) {
          setCardError((prev) => ({ ...prev, [card.id]: err.message }))
        }
      }

      // 详情抽屉里流转：失败向上抛给抽屉展示，成功后同步抽屉与看板
      async function moveFromDetail(status) {
        const card = detail && detail.detail
        if (!card) throw new Error('工作项还没加载完，无法流转')
        await rpc('transition', { id: card.id, status: status.id, orgId })
        setDetail((prev) => (prev && prev.detail
          ? { ...prev, detail: { ...prev.detail, statusId: status.id, status: status.name } }
          : prev))
        applyLocalMove(card, status.id)
        try {
          await syncBoard()
        } catch {
          // 看板刷新失败不影响已经成功的流转
        }
      }

      async function showDetail(card) {
        const requestId = ++detailRequestId.current
        setDetail({ serial: card.serialNumber, detail: null, comments: null, commentsError: null, refreshError: null, error: null })
        const [detailResult, commentsResult] = await Promise.allSettled([
          rpc('detail', { id: card.id, orgId }),
          rpc('comments', { id: card.id, orgId }),
        ])
        // 连续点开两张卡片时，只认最后一次请求的结果
        if (requestId !== detailRequestId.current) return
        setDetail({
          serial: card.serialNumber,
          detail: detailResult.status === 'fulfilled' ? detailResult.value : null,
          error: detailResult.status === 'rejected' ? detailResult.reason : null,
          comments: commentsResult.status === 'fulfilled' ? commentsResult.value : null,
          commentsError: commentsResult.status === 'rejected'
            ? new Error(`评论加载失败：${commentsResult.reason?.message || commentsResult.reason}`)
            : null,
        })
      }

      // 关闭时作废进行中的详情请求，避免响应回来又把抽屉打开
      function closeDetail() {
        detailRequestId.current += 1
        setDetail(null)
      }

      async function postComment(content) {
        const id = detail?.detail?.id
        if (!id) throw new Error('工作项还没加载完成')
        await rpc('comment', { id, content, orgId })
        // 评论已写入；列表刷新失败只提示，不再当成发布失败
        try {
          const comments = await rpc('comments', { id, orgId })
          setDetail((current) => (current?.detail?.id === id ? { ...current, comments, commentsError: null } : current))
        } catch (err) {
          setDetail((current) => (current?.detail?.id === id
            ? { ...current, commentsError: new Error(`评论已发布，但列表刷新失败：${err.message}`) }
            : current))
        }
      }

      async function saveDetail(input) {
        const id = detail?.detail?.id
        if (!id) throw new Error('工作项还没加载完成')
        await rpc('updateWorkitem', { id, orgId, ...input })
        // 保存已成功；刷新失败只提示，不当作保存失败
        try {
          const data = await rpc('detail', { id, orgId })
          setDetail((current) => (current?.detail?.id === id ? { ...current, detail: data, error: null, refreshError: null } : current))
        } catch (err) {
          setDetail((current) => {
            if (current?.detail?.id !== id) return current
            const next = { ...current.detail }
            if (input.subject !== undefined) next.subject = input.subject
            if (input.description !== undefined) {
              next.description = input.description
              next.descriptionHtml = ''
            }
            return { ...current, detail: next, refreshError: `已保存，但刷新详情失败：${err.message}` }
          })
        }
        // 标题、负责人会体现在卡片上，刷新看板
        setTick((value) => value + 1)
      }

      // 派发会话的提示词，看板行内与详情抽屉共用
      function workspacePrompt(card) {
        const kind = card.category === 'Bug' ? '缺陷' : '需求'
        const phaseLabel = PHASE_LABEL[card.category] || PHASE_LABEL.Req
        return [
          `处理云效${kind} ${card.serialNumber}：${card.subject}`,
          '',
          `工作项 id：${card.id}`,
          `项目 spaceId：${card.spaceId || spaceId}`,
          '',
          `用本插件的工具读工作项：yunxiao_workitems({ action: "detail", id: "${card.id}" })。`,
          `状态已按开发阶段自动流转：开始开发 → ${phaseLabel.start}，提交并推送后调用 yunxiao_transition({ id: "${card.id}", phase: "pushed" }) 改为 ${phaseLabel.pushed}。`,
          `每完成一处需求改动，用 yunxiao_comment({ id: "${card.id}", content: "改了什么、为什么、怎么验证" }) 把改动写进需求评论留档。`,
          `代码推送到 Codeup 后，再调用 yunxiao_comment 并带上 commits：sha、提交标题、Codeup 提交页 url，提交记录会关联到需求；提交信息里也带上 #${card.serialNumber}。`,
          ...(Array.isArray(card.attachments) && card.attachments.length
            ? [`工作项附件：${card.attachments.map((file) => `${file.name}（${file.kind || 'file'}）`).join('、')}；需要时用 yunxiao_workitems({ action: "detail" }) 取匿名下载链接。`]
            : []),
          '不要用 curl 调云效接口，也不要加载 yunxiao-dev 技能，插件工具已经覆盖详情、图片、状态流转、评论留档和提交关联。',
        ].join('\n')
      }

      // 启动工作区会话并把工作项流转到开发阶段；失败抛给调用方决定怎么提示
      async function dispatchToWorkspace(card, workspaceId) {
        const phaseLabel = PHASE_LABEL[card.category] || PHASE_LABEL.Req
        ctx.uiWorkspace.startSession(workspaceId, { prompt: workspacePrompt(card), whenDraftExists: 'replace' })
        let updated
        try {
          // 接口返回更新后的工作项，抽屉据此同步状态文案与 statusId
          updated = await rpc('transition', { id: card.id, phase: 'start', orgId })
        } catch (err) {
          throw new Error(`状态未改为${phaseLabel.start}：${err.message}`)
        }
        try {
          const board = await rpc('board', { spaceId, category, q, priority, assignee, orgId })
          applyBoard(board, spaceId)
        } catch {
          // 看板刷新失败不影响已经启动的会话
        }
        return updated
      }

      async function processIn(card, workspaceId) {
        try {
          await dispatchToWorkspace(card, workspaceId)
          setPicker(null)
        } catch (err) {
          setCardError((prev) => ({ ...prev, [card.id]: err.message }))
        }
      }

      // 详情抽屉里派发：失败抛给抽屉展示，成功后状态改成开发阶段
      async function processFromDetail(workspaceId) {
        const card = detail && detail.detail
        if (!card) throw new Error('工作项还没加载完，无法派发')
        const updated = await dispatchToWorkspace(card, workspaceId)
        const phaseLabel = (PHASE_LABEL[card.category] || PHASE_LABEL.Req).start
        setDetail((prev) => (prev && prev.detail
          ? {
            ...prev,
            detail: {
              ...prev.detail,
              status: (updated && updated.status) || phaseLabel,
              statusId: (updated && updated.statusId) || prev.detail.statusId,
            },
          }
          : prev))
      }

      async function openSettings() {
        try {
          setSettings(await rpc('settings'))
        } catch (err) {
          setError(err)
        }
      }

      async function reloadConnectionData() {
        // 连接参数变了，整块重建：组织 → 项目 → 看板
        setLoading(true)
        setError(null)
        setColumns(null)
        resetAssigneeFilter()
        setSpaceId('')
        try {
          const data = await rpc('organizations')
          setOrgs(data)
          const activeOrg = data.organizationId || data.organizations[0]?.id || ''
          const list = await rpc('projects', activeOrg || undefined)
          setProjects(list)
          const next = list[0]?.id || ''
          if (!next) {
            const missing = new Error('这个组织下没有可访问的项目')
            setError(missing)
            return missing
          }
          setSpaceId(next)
          const nextAssignee = landAssignee(next)
          // 本闭包里的 assignee 仍是旧值，重建后必须按无负责人筛选拉取
          const board = await rpc('board', { spaceId: next, category, q, priority, assignee: nextAssignee, orgId: activeOrg })
          applyBoard(board, next)
          if (!board.columns?.length) {
            const empty = new Error('这个项目下没有可访问的工作项')
            setError(empty)
            return empty
          }
          setError(null)
        } catch (err) {
          setError(err)
          return err
        } finally {
          setLoading(false)
          setFlowCheckTick((value) => value + 1)
        }
        return null
      }

      async function saveSettings(form) {
        await rpc('saveSettings', form)
        setSettings(null)
        await reloadConnectionData()
      }

      if (flowOpen && flowCapabilities.available) {
        const orgName = orgs.organizations.find((org) => org.id === orgId)?.name || ''
        return h(FlowPanel, { orgId, orgName, onClose: () => setFlowOpen(false) })
      }

      const note = emptyText(error, columns, q, assignee)
      const savedAssigneeName = assignee && spaceId ? (localStorage.getItem(assigneeNameKey(spaceId)) || '') : ''
      const assigneeOptions = assigneeOptionsWithFallback(people, assignee, savedAssigneeName)
      const groups = []
      for (const col of columns || []) {
        let group = groups.find((row) => row.category === col.category)
        if (!group) groups.push((group = { category: col.category, columns: [] }))
        group.columns.push(col)
      }

      const totalCount = (columns || []).reduce((sum, col) => sum + (col.total || 0), 0)
      const notice = createResult || (error ? error.message : '')
      const noticeError = Boolean(error) || createTone === 'error'

      return h('div', { className: 'yx-app', 'data-yx-theme': dark ? 'dark' : 'light' },
        h('style', null, CSS),
        h(FeatureTabs, {
          active: 'board', flowAvailable: flowCapabilities.available,
          onChange: (tab) => { if (tab === 'flow' && flowCapabilities.available) setFlowOpen(true) },
        }),
        h('header', { className: 'yx-bar' },
          h('div', { className: 'yx-i-brand' },
            h('h1', { className: 'yx-h1' }, '云效进度'),
            orgs.organizations.length > 0 && orgs.edition !== 'region' ? h('select', {
              className: 'yx-select yx-i-org', value: orgs.organizationId, 'aria-label': '组织',
              title: orgs.error ? `组织列表读取失败：${orgs.error}` : '切换组织',
              onChange: (event) => chooseOrg(event.target.value),
            },
              orgs.organizationId ? null : h('option', { key: '__none', value: '' }, '选择组织'),
              orgs.organizations.map((org) => h('option', { key: org.id, value: org.id }, org.name || org.id))) : null,
            projects.length ? h('select', {
              className: 'yx-select', value: spaceId, 'aria-label': '项目', title: '切换项目',
              onChange: (event) => chooseSpace(event.target.value),
            },
              projects.map((project) => h('option', { key: project.id, value: project.id }, project.name || project.code || project.id))) : null),
          h('div', { className: 'yx-seg', role: 'group', 'aria-label': '工作项类型' },
            [['Req', '需求'], ['Bug', '缺陷']].map(([value, label]) => h('button', {
              key: value, type: 'button', 'aria-pressed': category === value,
              onClick: () => {
                localStorage.setItem(CATEGORY_KEY, value)
                setCategory(value)
              },
            }, label))),
          h('div', { className: 'yx-search-row' },
            h('label', { className: 'yx-search' },
              h('svg', {
                width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
                strokeWidth: 2, 'aria-hidden': true,
              }, h('circle', { cx: 10.5, cy: 10.5, r: 6.5 }), h('path', { d: 'm15.5 15.5 4 4' })),
              h('input', {
                className: 'yx-input', value: draft, placeholder: '搜索编号或标题', 'aria-label': '搜索编号或标题',
                onChange: (event) => setDraft(event.target.value),
              })),
            h('button', { className: 'yx-more', type: 'button', onClick: () => setSheetOpen(true) }, '筛选')),
          h('select', {
            className: 'yx-select yx-i-filter', value: priority, 'aria-label': '优先级',
            onChange: (event) => choosePriority(event.target.value),
          },
            h('option', { value: '' }, '全部优先级'),
            PRIORITIES.map((level) => h('option', { key: level.id, value: level.id }, level.label))),
          h('select', {
            className: 'yx-select yx-i-filter', value: assignee, 'aria-label': '负责人',
            onChange: (event) => chooseAssignee(event.target.value),
          },
            h('option', { value: '' }, '全部负责人'),
            assigneeOptions.map((person) => h('option', { key: person.id, value: person.id }, person.name))),
          h('div', { className: 'yx-actions' },
          h('span', { className: 'yx-total yx-i-total' }, `${totalCount} 项`),
          h('button', {
            className: 'yx-btn yx-i-btn', type: 'button', disabled: loading,
            onClick: () => setTick((value) => value + 1),
          },
            loading ? h('span', { className: 'yx-spin', 'aria-hidden': true }) : null,
            loading ? '刷新中' : '刷新'),
          h('button', { className: 'yx-btn yx-i-btn', type: 'button', onClick: openSettings }, '设置'),
          h('button', { className: 'yx-btn yx-i-btn', type: 'button', onClick: () => setHelpOpen(true) }, '帮助'),
          h('span', { className: 'yx-i-badge' }, h(VersionBadge, { info: versionInfo, state: upgradeState, onUpgrade: upgradePlugin })),
          h('button', { className: 'yx-new yx-i-new', type: 'button', onClick: openCreate, disabled: !spaceId }, '新建'))),

        notice ? h('div', { className: 'yx-notice', role: noticeError ? 'alert' : 'status', 'data-kind': noticeError ? 'error' : 'ok' }, notice) : null,
        flowCapabilities.provisional && flowCapabilities.error
          ? h('div', { className: 'yx-notice', role: 'status' },
              `流水线权限暂时无法确认：${flowCapabilities.error}。仍可打开流水线页重试。`)
          : null,
        note ? h('div', { className: 'yx-note' }, h(Icon), h('div', null, note)) : null,

        groups.map((group) => h('div', { key: group.category, className: 'yx-group' },
          groups.length > 1 ? h('div', { className: 'yx-group-label' }, group.category === 'Bug' ? '缺陷' : '需求') : null,
          h('div', { className: 'yx-board' },
            group.columns.map((col) => {
              // 负责人筛选已下推到云效查询，col.total 和 col.cards 就是筛选后的结果
              const color = STATUS_COLORS[col.label] || '#8a7f6b'
              const dropping = dropTarget === col.id && dragging !== null
              return h('section', {
                key: `${col.category}:${col.id}`,
                className: 'yx-col',
                style: { background: dropping ? 'var(--drop)' : undefined },
                onDragOver: (event) => {
                  if (!dragging) return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                  if (dropTarget !== col.id) setDropTarget(col.id)
                },
                onDragLeave: (event) => {
                  if (event.currentTarget.contains(event.relatedTarget)) return
                  setDropTarget((current) => (current === col.id ? null : current))
                },
                onDrop: (event) => {
                  event.preventDefault()
                  const cardId = event.dataTransfer.getData('text/plain') || dragging?.id
                  setDropTarget(null)
                  setDragging(null)
                  dropOn(col.id, cardId)
                },
              },
                h('header', { className: 'yx-head' },
                  h('span', { className: 'yx-dot', style: { background: color } }),
                  h('span', { className: 'yx-name' }, col.label),
                  h('span', { className: 'yx-count' }, col.total)),
                h('div', { className: 'yx-rows' },
                  col.cards.length
                  ? col.cards.map((card) => h(Card, {
                    key: card.id,
                    card,
                    statuses: open[card.id],
                    error: cardError[card.id],
                    workspaces,
                    canProcess: OPEN_STATUSES.has(col.label),
                    pickerOpen: picker === card.id,
                    dragging: dragging?.id === card.id,
                    onDragStart: setDragging,
                    onDragEnd: () => { setDragging(null); setDropTarget(null) },
                    onLoadStatuses: showStatuses,
                    onToggleWorkspaces: (target) => setPicker((current) => (current === target.id ? null : target.id)),
                    onProcess: processIn,
                    onMove: move,
                    onOpen: showDetail,
                  }))
                  : h('div', { className: 'yx-empty' }, '暂无')))
            })))),

        sheetOpen ? h('div', { className: 'yx-sheet', onClick: () => setSheetOpen(false) },
          h('div', { className: 'yx-sheet-panel', role: 'dialog', 'aria-modal': true, 'aria-label': '筛选', onClick: (event) => event.stopPropagation() },
            h('h2', null, '筛选'),
            orgs.organizations.length > 0 && orgs.edition !== 'region' ? h('div', null,
              h('label', { htmlFor: 'yx-sheet-org' }, '组织'),
              h('select', {
                id: 'yx-sheet-org', className: 'yx-select', value: orgs.organizationId,
                onChange: (event) => chooseOrg(event.target.value),
              },
                orgs.organizationId ? null : h('option', { key: '__none', value: '' }, '选择组织'),
                orgs.organizations.map((org) => h('option', { key: org.id, value: org.id }, org.name || org.id)))) : null,
            h('div', null,
              h('label', { htmlFor: 'yx-sheet-space' }, '项目'),
              h('select', {
                id: 'yx-sheet-space', className: 'yx-select', value: spaceId,
                onChange: (event) => chooseSpace(event.target.value),
              }, projects.map((project) => h('option', { key: project.id, value: project.id }, project.name || project.code || project.id)))),
            h('div', null,
              h('label', { htmlFor: 'yx-sheet-priority' }, '优先级'),
              h('select', {
                id: 'yx-sheet-priority', className: 'yx-select', value: priority,
                onChange: (event) => choosePriority(event.target.value),
              },
                h('option', { value: '' }, '全部优先级'),
                PRIORITIES.map((level) => h('option', { key: level.id, value: level.id }, level.label)))),
            h('div', null,
              h('label', { htmlFor: 'yx-sheet-assignee' }, '负责人'),
              h('select', {
                id: 'yx-sheet-assignee', className: 'yx-select', value: assignee,
                onChange: (event) => chooseAssignee(event.target.value),
              },
                h('option', { value: '' }, '全部负责人'),
                assigneeOptions.map((person) => h('option', { key: person.id, value: person.id }, person.name)))),
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: 'var(--m-muted)' } },
              h('span', null, '插件版本'),
              h(VersionBadge, { info: versionInfo, state: upgradeState, onUpgrade: upgradePlugin })),
            h('div', { className: 'yx-sheet-actions' },
              h('button', { type: 'button', className: 'yx-btn', onClick: () => { setSheetOpen(false); setTick((value) => value + 1) } }, '刷新'),
              h('button', { type: 'button', className: 'yx-btn', onClick: () => { setSheetOpen(false); openSettings() } }, '设置'),
              h('button', { type: 'button', className: 'yx-btn', onClick: () => { setSheetOpen(false); setHelpOpen(true) } }, '帮助')),
            h('button', { type: 'button', className: 'yx-new', onClick: () => setSheetOpen(false) }, '完成')))
          : null,

        helpOpen ? h('div', {
          role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'yunxiao-help-title',
          onClick: () => setHelpOpen(false),
          style: { position: 'fixed', inset: 0, zIndex: 70, background: 'var(--m-scrim)', display: 'grid', placeItems: 'center', padding: 24 },
        }, h('div', {
          onClick: (event) => event.stopPropagation(),
          style: { width: 620, maxWidth: '94vw', maxHeight: '88vh', overflowY: 'auto', background: 'var(--m-bg)', borderRadius: 14, padding: 24, boxShadow: '0 18px 50px rgba(50,40,25,.24)', font: '13px/1.65 system-ui, -apple-system, "PingFang SC", sans-serif' },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', marginBottom: 16 } },
            h('h2', { id: 'yunxiao-help-title', style: { margin: 0, fontSize: 18, fontWeight: 650 } }, '云效插件使用帮助'),
            h('span', { style: { flex: 1 } }),
            h('button', { type: 'button', onClick: () => setHelpOpen(false), 'aria-label': '关闭帮助', style: { border: '1px solid var(--m-line)', background: 'var(--m-bg)', color: 'var(--m-muted)', borderRadius: 7, width: 30, height: 30, cursor: 'pointer', fontSize: 16 } }, '×')),
          [
            ['插件能力', '按状态查看云效需求和缺陷；查看工作项详情、描述图片、附件和评论；编辑标题、描述和负责人；直接发布评论；搜索编号或标题，并按优先级、负责人筛选；拖拽卡片流转状态；创建需求或缺陷；将工作项派发到工作区处理。'],
            ['看板使用', '先选择组织（中心版）和项目，再切换「需求 / 缺陷」。输入编号或标题后点「刷新」搜索；优先级和负责人筛选会立即生效。拖动工作项到目标状态列即可流转。'],
            ['详情与流转', '点击工作项查看状态、负责人、创建人、项目、时间、描述、附件和评论；附件里的图片与视频可在详情内直接预览，其余类型点击下载；右上角「流转」可直接切换状态，不用回到看板；详情内可直接发布评论，点「编辑」修改标题、描述和负责人；含图片/表格的描述保存前会二次确认。状态流转会调用云效接口；令牌无工作项写权限时，操作会失败，不会仅在本地改变状态。'],
            ['创建工作项', '点击「新建」填写标题、描述和负责人，创建需求或缺陷；描述支持富文本排版（加粗、列表、引用、代码块、链接），可直接粘贴截图插入描述，也可以单独选择附件上传。负责人列表和工作项类型由所选项目加载。创建成功后可在看板中查看。'],
            ['派发到工作区', '点击开放状态工作项上的「处理」（看板行内或详情右上角），选择工作区后会启动会话并预填工作提示。插件会尝试将工作项流转到开发阶段；完成并推送后可使用 yunxiao_transition 更新状态。'],
                ['评论与提交关联', '详情内可直接发布 Markdown 评论；AI 侧使用 yunxiao_comment 将改动说明写入工作项评论，推送后可附带提交 SHA、标题和 Codeup 提交页 URL 关联提交。'],
                ['流水线', '当云效账号或令牌具备流水线权限时，顶部会显示「看板 / 流水线」Tab 切换。可在流水线页查看流水线列表、最近运行记录、阶段与任务状态，并使用默认配置或可选 JSON 运行参数触发新的运行；没有流水线读写权限时，触发运行会被云效拒绝并显示原因。'],
                ['账号登录与权限', '可在「设置」中点击「使用云效账号登录」，在浏览器完成 OAuth 授权后插件会自动保存并刷新访问令牌；也可继续使用个人访问令牌。请确认授权账号在目标项目中拥有「项目协作」读写权限；OAuth 权限等同授权账号在云效中的权限，不按 scope 缩小，也不会自动授予权限。中心版需填写组织 ID；组织列表需要组织读取权限，没有该权限时可使用已填写的组织 ID，但无法浏览其他组织。创建、状态流转、评论等写入功能还需相应写权限。令牌只保存在 Host 侧，不会回显到看板。'],
            ['配置入口', '点击「设置」使用云效账号登录，或填写个人访问令牌、组织 ID、API 域名和版本。两种凭据同时存在时优先使用网页授权，退出登录后回退到个人访问令牌。中心版通常需要组织 ID；Region 版组织 ID 留空，并按需填写组织 API 域名。'],
          ].map(([title, text]) => h('section', { key: title, style: { padding: '12px 0', borderTop: '1px solid var(--m-line-soft)' } },
            h('div', { style: { fontWeight: 650, color: 'var(--m-ink)', marginBottom: 3 } }, title),
            h('div', { style: { color: 'var(--m-ink2)' } }, text))),
          h('div', { style: { fontSize: 11.5, color: 'var(--m-muted)', borderTop: '1px solid var(--m-line-soft)', paddingTop: 12 } }, '具体可用功能取决于当前令牌的云效权限及所选工作区权限。')))
          : null,
        createOpen ? h('div', {
          style: { position: 'fixed', inset: 0, zIndex: 66, background: 'var(--m-scrim)', display: 'grid', placeItems: 'center', padding: 24 },
          onClick: () => { if (!creating) setCreateOpen(false) },
          onKeyDown: (event) => { if (event.key === 'Escape' && !creating) setCreateOpen(false) },
        },
          h('div', {
            role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'create-workitem-title',
            onClick: (event) => event.stopPropagation(),
            style: {
              width: 760, maxWidth: '94vw', maxHeight: '90vh', overflowY: 'auto', boxSizing: 'border-box',
              background: 'var(--m-bg)', borderRadius: 14, padding: 20, boxShadow: '0 18px 50px rgba(50,40,25,.24)',
            },
          },
            h('h2', { id: 'create-workitem-title', style: { margin: '0 0 14px', fontSize: 16 } }, category === 'Bug' ? '新建缺陷' : '新建需求'),
            h('div', { className: 'yx-create-row' },
              h('label', { style: { display: 'block' } }, h('span', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, '工作项类型 *'), h('select', { required: true, value: createForm.workitemTypeId || '', disabled: typesLoading || !!typesError, onChange: (event) => setCreateForm((form) => ({ ...form, workitemTypeId: event.target.value })), style: { ...fieldStyle, width: '100%', boxSizing: 'border-box' } }, h('option', { value: '' }, typesLoading ? '类型加载中…' : typesError ? '类型加载失败' : '请选择类型'), workitemTypes.map((type) => h('option', { key: type.id, value: type.id }, type.name))), typesError ? h('span', { role: 'alert', style: { display: 'block', color: 'var(--m-err)', fontSize: 12, marginTop: 4 } }, typesError) : null),
              h('label', { style: { display: 'block' } }, h('span', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, '负责人 *'), h('select', { required: true, value: createForm.assignedTo, onChange: (event) => setCreateForm((form) => ({ ...form, assignedTo: event.target.value })), style: { ...fieldStyle, width: '100%', boxSizing: 'border-box' } }, h('option', { value: '' }, members.length ? '请选择项目成员' : '暂无可选成员'), members.map((member) => h('option', { key: member.id, value: member.id }, member.name))))),
            h('label', { style: { display: 'block', marginBottom: 12 } }, h('span', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, '标题 *'), h('input', { autoFocus: true, value: createForm.subject, onChange: (event) => setCreateForm((form) => ({ ...form, subject: event.target.value })), style: { ...fieldStyle, width: '100%', boxSizing: 'border-box' } })),
            h('div', { style: { marginBottom: 12 } },
              h('div', { style: { fontSize: 12, color: 'var(--m-muted)', marginBottom: 4 } }, '描述'),
              h(RichTextEditor, {
                onChange: (html) => setCreateForm((form) => ({ ...form, descriptionHtml: html })),
                onInlineImage: acceptInlineImage,
                placeholder: '填写描述，可使用上方工具栏排版…',
              }),
              h('div', { style: { fontSize: 11.5, color: 'var(--m-muted)', marginTop: 4 } }, '支持富文本；可直接粘贴图片到描述中排版。附件请单独在下方选择。')),
            h('div', { style: { marginBottom: 12 } },
              h('div', { style: { fontSize: 12, color: 'var(--m-muted)', marginBottom: 4 } }, createFiles.length ? `附件 ${createFiles.length}/${MAX_ATTACHMENT_COUNT}` : '附件'),
              createFiles.length ? h('div', { className: 'yx-attach-list' }, createFiles.map((file, index) => h('div', {
                key: `${file.name}:${file.size}:${file.lastModified}`,
                className: 'yx-attach-item',
              },
                h('span', { className: 'yx-attach-name', title: file.name }, file.name),
                h('span', { className: 'yx-attach-size' }, formatSize(file.size)),
                h('button', {
                  type: 'button', className: 'yx-attach-remove', disabled: creating,
                  'aria-label': `移除附件 ${file.name}`,
                  onClick: () => removeAttachment(index),
                }, '×')))) : null,
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                h('input', {
                  ref: attachInputRef, type: 'file', multiple: true, style: { display: 'none' },
                  onChange: pickAttachments,
                }),
                h('button', {
                  type: 'button', disabled: creating || createFiles.length >= MAX_ATTACHMENT_COUNT,
                  onClick: () => attachInputRef.current && attachInputRef.current.click(),
                  style: { ...fieldStyle, cursor: creating || createFiles.length >= MAX_ATTACHMENT_COUNT ? 'default' : 'pointer' },
                }, '选择文件'),
                h('span', { style: { fontSize: 11.5, color: 'var(--m-muted)' } }, `最多 ${MAX_ATTACHMENT_COUNT} 个，单个不超过 10 MB`)),
              attachError ? h('div', { role: 'alert', style: { color: 'var(--m-err)', fontSize: 12, marginTop: 6 } }, attachError) : null),
            createError ? h('div', { role: 'alert', style: { color: 'var(--m-err)', fontSize: 12, marginBottom: 10 } }, createError) : null,
            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
              h('button', { type: 'button', onClick: () => setCreateOpen(false), disabled: creating, style: { ...fieldStyle, opacity: creating ? 0.55 : 1 } }, '取消'),
              h('button', {
                type: 'button', onClick: submitCreate,
                disabled: creating || !createForm.subject.trim() || !createForm.assignedTo || !members.length || !createForm.workitemTypeId || typesLoading || !!typesError,
                style: {
                  ...fieldStyle, background: 'var(--m-primary)', color: 'var(--m-primary-ink)',
                  opacity: creating || !createForm.subject.trim() || !createForm.assignedTo || !members.length || !createForm.workitemTypeId || typesLoading || !!typesError ? .55 : 1,
                },
              }, creating
                ? (uploadProgress ? `${uploadProgress.stage} ${Math.min(uploadProgress.done + 1, uploadProgress.total)}/${uploadProgress.total}…` : '创建中…')
                : createFiles.length ? `创建并上传 ${createFiles.length} 个附件` : '创建')))) : null,
        settings ? h(Settings, {
          initial: settings, orgs, onSave: saveSettings, onClose: () => setSettings(null),
          onAuthChanged: reloadConnectionData,
        }) : null,
        detail ? h(Detail, {
          serial: detail.serial,
          detail: detail.detail,
          error: detail.error,
          comments: detail.comments,
          commentsError: detail.commentsError,
          refreshError: detail.refreshError,
          orgId,
          workspaces,
          canProcess: detail.detail ? OPEN_STATUSES.has(detail.detail.status) : false,
          onClose: closeDetail,
          onPostComment: postComment,
          onSave: saveDetail,
          onMoveStatus: moveFromDetail,
          onProcessWorkspace: processFromDetail,
        }) : null)
    }

    const fieldStyle = {
      border: '1px solid var(--m-line)', background: 'var(--m-soft)', borderRadius: 7,
      padding: '5px 9px', fontSize: 12.5, color: 'var(--m-ink)', outline: 'none',
    }

    return {
      inject: ['slots', 'workspaces', 'uiWorkspace'],
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'yunxiao', label: '云效', order: 40,
        }, Icon))
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: 'yunxiao', inject: () => ({ ctx }),
        }, Board))
      },
      // 纯函数单元测试入口；浏览器加载时由 module loader 忽略
          __test: { isHtml, hasRichMedia, editPatch, markdownToHtml, commentKind, mergePeople, mergeMemberOptions, assigneeOptionsWithFallback, emptyText, oauthSummary, oauthScopeText, flowStatusLabel, flowTriggerLabel, flowRunActive, parseFlowRunParams, htmlIsEmpty, mergeAttachmentFiles, attachmentUploadUrl, embedSrcOf },
    }
  },
})
