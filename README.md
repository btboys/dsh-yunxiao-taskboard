# dsh-yunxiao-taskboard

DeepSeek Harness（DSH）插件：把阿里云云效的**需求和缺陷**按状态看板展示，点开即看详情，可一键派到工作区处理。

数据实时读云效 OpenAPI，本地不另存工作项。

## 🆕 v1.11.0 更新

- 新建需求 / 缺陷的描述改为富文本编辑器：加粗、斜体、下划线、删除线、小标题、列表、引用、代码块与链接，提交时以 `RICHTEXT` HTML 写入云效。
- 截图可直接粘贴进描述，像网页版一样在富文本里排版；提交时先上传换永久嵌入地址，再整体写回描述。
- 新建时可直接选择附件，工作项创建后逐个上传；最多 5 个、单个 10 MB，文件只经 Host 转给云效，令牌不进页面。
- 附件上传失败不影响已创建的工作项，界面会列出失败文件，便于之后单独补传；`yunxiao_create_workitem` 也支持本地路径附件。
- 修复侧边栏「云效」图标宽度写死导致文字与其他菜单项不对齐的问题，图标尺寸改为跟随宿主（展开 16 / 收起 18）。

## v1.10.0 更新

- 新增 **OAuth 2.0 网页授权登录**：动态客户端注册、PKCE S256、本机回环回调、自动刷新、401 重试与 PAT 回退；令牌保存在 DSH 凭据存储。
- 设置页新增云效账号登录状态、授权范围中文翻译、「项目协作」读写权限提示，以及退出登录。
- 新增 **流水线** 能力：看板 / 流水线 Tab 切换、流水线列表搜索、运行记录/阶段任务详情、自动刷新与可选 JSON 参数的运行触发。
- 修复并发刷新跨站点复用与 401 强制刷新复用旧令牌问题；共享 OAuth 核心并统一令牌存储与测试夹具。

## ✨ 功能

- 📋 **按状态看板** - 需求 / 缺陷分栏，按状态列展示，支持关键词与编号检索；工具条一行、手机两行，配色跟随宿主明暗主题
- 🔑 **云效账号网页登录** - 设置页通过 OAuth 2.0 授权码 + PKCE 完成浏览器授权，自动保存并刷新访问令牌；保留个人访问令牌回退
- 🏗️ **流水线** - 有流水线权限时通过顶部「看板 / 流水线」Tab 切换，可查看流水线、运行记录、阶段与任务状态，并用默认或自定义 JSON 参数触发运行
- ✍️ **新建需求 / 缺陷** - 选择项目、类别和项目成员负责人；描述支持富文本排版，可随工作项上传附件
- 🔍 **详情抽屉** - 状态、负责人、创建人、类型、项目、时间、描述（富文本排版保留）、附件
- 💬 **评论展示与发布** - 详情抽屉内按时间展示评论（Markdown / 富文本均可读），可直接发布 Markdown 评论
- ✏️ **需求编辑** - 详情内编辑标题、描述和负责人；未改动的字段不提交，未改描述时保留原富文本；含图片/表格的描述改前需二次确认
- 🖼️ **图片预览** - 描述内图片经 Host 换取 OSS 直链，点开弹层等比预览，不跳转不下载
- 🚀 **一键派发** - 「处理」按钮选择工作区，直接起会话并预填 prompt
- 📝 **改动留档** - `yunxiao_comment` 把每次改动写成需求评论，推送后把 Codeup 提交关联到需求
- 🛠️ **原生工具** - `yunxiao_workitems`（查询）、`yunxiao_project_members`（选择负责人）、`yunxiao_create_workitem`（创建 Req/Bug）、`yunxiao_transition`（流转状态）、`yunxiao_comment`（评论留档 / 关联提交）、`yunxiao_pipelines`（流水线与运行查询）、`yunxiao_run_pipeline`（触发运行）
- 🔐 **令牌只在 Host** - 令牌不出 Host 进程，前端不回显、不进日志
- 🔄 **版本更新提醒** - 右上角显示当前版本；npm 有新版本时显示最新版号并可一键升级（重启 DSH 生效）

## 📸 截图

**看板**：需求 / 缺陷分栏按状态展示，工作项行可拖拽流转，支持编号检索与优先级、负责人筛选；手机端工具条两行、按状态分组的清单。

**详情**：点开工作项可看描述、附件与评论；图片和视频附件在详情内直接预览，其他类型点击下载（服务端换取云效直链后带 `attachment` 头转发）；右上角「流转」直接切换状态，「处理」把工作项派发到工作区并自动流转到开发阶段。

![云效进度看板](docs/images/board.png)

**详情**：状态、负责人、类型、时间等字段，描述按原富文本排版展示（图片、附件同源）。

![工作项详情](docs/images/detail.png)

## 📦 安装

以 npm 组合包分发：[`dsh-yunxiao-taskboard`](https://www.npmjs.com/package/dsh-yunxiao-taskboard)，按组合包安装，无需本地目录。要求 DSH `>= 0.2.1-rc.3`（声明在 `engines.dsh`，兼容后续版本）。

**Web**：侧边栏「插件」→「添加插件」→ 搜索框填 `dsh-yunxiao-taskboard` → 安装。

**交给 Agent**：`plugin_manager` → `install_bundle`，`target` 填 `dsh-yunxiao-taskboard`。

**CLI**：

```bash
dsh plugin --profile <profile> add dsh-yunxiao-taskboard
```

CLI 只装依赖，还要在「插件」页启用 `dsh-yunxiao-taskboard` 组合包（等价于在 profile 的 `dsh.profile.bundles` 里追加）。

安装后在插件设置里使用云效账号登录，或填写个人访问令牌（配置见下）。

## ⚙️ 配置

插件 Config（设置页可改），非空值优先，空值退回环境变量：

| 字段 | 必填 | 空值退回 | 说明 |
| --- | --- | --- | --- |
| `token` | 未登录云效账号时必填 | `YUNXIAO_API_KEY` | 云效个人访问令牌，`writeOnly` |
| `organizationId` | 中心版必填 | `YUNXIAO_ORG_ID` | Region 版留空 |
| `baseUrl` | 否 | `YUNXIAO_API_BASE_URL` → `https://openapi-rdc.aliyuncs.com` | Region 版填组织域名 |
| `edition` | 否 | 由 `organizationId` 是否为空推断 | `center` / `region` |

请求鉴权：网页授权使用 `Authorization: Bearer <access_token>`；未登录、授权失效或刷新失败且配置了 PAT 时回退 `x-yunxiao-token`。同时存在有效 OAuth 授权与 PAT 时优先使用 OAuth。完整说明见 [docs/oauth-login.md](docs/oauth-login.md)。

## 🔑 云效账号登录（OAuth 2.0）

点击看板「设置」→「使用云效账号登录」：

> 请确认授权账号在目标项目中拥有 **「项目协作」读写权限**。OAuth 只会继承账号在云效中的权限，不会自动授予项目协作读写权限。

1. Host 发现当前站点的 OAuth 元数据，动态注册公共客户端（DCR），生成本次 `state` 与 PKCE S256。
2. 在浏览器打开云效授权页；本地一次性回环回调校验 `state` 后用授权码换取令牌。
3. 访问令牌、刷新令牌保存为 DSH `credentials` 的 `grant` 记录（`dsh-yunxiao-taskboard/oauth`），不写入 `yunxiao-taskboard.json`，也不会返回前端或写入日志。
4. 访问令牌到期前自动刷新；遇到 401 时单次刷新并重试一次，并发请求共用一次刷新。刷新失败时清除无效授权并回退到已配置的 PAT。
5. 「退出登录」删除本地凭据记录并切回 PAT（如果已配置）。

限制：OAuth 权限跟随授权账号在云效中的角色，不能用 `scope` 缩小；目标项目需要「项目协作」读写权限；一次只保存当前站点的一份授权；本机随机端口回调要求浏览器与 DSH Host 在同一台机器；退出登录只删除本地凭据，不保证云效服务端令牌立即失效；Region 站点的真实 OAuth 授权尚未做线上验证。

## 🏗️ 流水线

插件会探测当前凭据能否读取流水线列表；有权限时顶部出现「看板 / 流水线」Tab 切换。

- 查看流水线列表（界面显示前 30 条，可按名称搜索）、最近运行记录（界面显示最近 10 条），以及选中运行的阶段和任务状态。
- 运行中的流水线每 5 秒自动刷新运行记录和详情。
- 「运行流水线」可填写可选 JSON 参数（如运行变量、分支等），确认后调用云效 `CreatePipelineRun`；不填则使用流水线默认配置。
- 查看需要流水线读权限；触发运行需要流水线读写权限。无权限时界面不显示流水线 Tab，触发被拒时显示原因。
- 详细 API、参数与限制见 [docs/pipelines.md](docs/pipelines.md)。

## ✍️ 新建需求与缺陷

看板中的「新建需求/缺陷」会按当前项目与类别创建工作项。负责人必须从该项目成员列表中明确选择；AI 使用 `yunxiao_project_members` 查询后，再通过 `yunxiao_create_workitem` 创建，不能猜测负责人 ID。

- 描述是富文本编辑器，支持加粗、斜体、下划线、删除线、小标题、列表、引用、代码块和链接；提交时以 `RICHTEXT` HTML 写入云效，详情按原排版展示。
- 截图可以直接粘贴到描述里，图片作为描述内容排版；提交时先上传到云效换取永久嵌入地址，再把完整描述整体写回，不依赖浏览器临时地址。
- 附件列表只放单独选择的文件，最多 5 个、单个不超过 10 MB；文件由 Host 转成云效的 multipart 附件上传，令牌不进入页面，界面也不会把文件发往其他域名。
- 工作项创建成功后才上传附件。某个附件失败时只报告已创建的工作项和失败文件，可稍后单独补传，不会自动重试创建、避免产生重复工作项。
- `yunxiao_create_workitem` 的 `attachments` 参数接受本地文件绝对路径，限制同为最多 5 个、单个 10 MB。
- 附件上传需要云效「项目协作 / 工作项附件」读写权限；权限不足时工作项仍会创建，界面提示是哪个附件失败。

## 💬 评论与需求编辑

详情抽屉下半部分展示评论列表（按创建时间倒序），并在同一处发布评论：正文以 Markdown 保存，支持 `Ctrl/⌘+Enter` 快捷发布。发布后自动刷新评论列表。

点详情右上角「编辑」可修改标题、描述和负责人：

- 负责人列表来自当前项目成员；不选则保持原负责人。
- 描述只在改动时提交，并按 Markdown 重新排版；不改描述不会覆盖云效原有富文本内容。
- 原描述含图片或表格时，保存会先提示并需要再点一次「仍然保存」，避免静默丢失内容。
- 保存或评论成功后若详情/评论刷新失败，会提示「已保存，但刷新失败」，不会误报为保存失败。

部分写入操作要求令牌具备工作项写权限，权限不足时保存或评论会失败并在界面上给出原因。

## 📝 需求改动留档

开发需求/缺陷时用 `yunxiao_comment` 把改动写进工作项评论列表，推送后把 Codeup 提交关联到工作项：

```js
yunxiao_comment({
  id: 'EVXU-1095',
  content: '## 改动\n- 科目余额表打印支持边距调整\n- 已验证 A4/A5 打印',
  commits: [{ sha: 'abc1234', title: 'feat(print): 打印边距可调', url: 'https://codeup.aliyun.com/<组>/<库>/commit/abc1234' }],
})
```

- `content` 以 Markdown 写到评论列表；提交列表会自动补在正文末尾（正文已提到的提交不重复）。
- `commits[].url` 是 Codeup 提交页地址，插件用代码库列表反查关联接口要的代码库 id；反查不到时改传 `projectId`。
- 提交关联失败不回滚评论：返回值里 `commits` 逐个给出 `linked` 和失败原因。
- 云效偶尔会在写入关联记录后同步 appshell 失败，POST 报错但记录已存在；插件会回查关联列表核对真实结果，已写入的返回 `linked: true` 并带 `note`，重试时已关联的提交直接返回 `alreadyLinked: true`，不会重复关联。
- 提交信息里带 `#EVXU-1095` 时云效本身也会自动关联，双保险。

## 🧪 开发

```bash
node --test        # 覆盖创建校验、成员选择、连接解析、看板、流转、评论列表与发布、需求编辑、客户端纯函数与版本比较
```

OAuth 核心测试：`node --test test/oauth.test.js`。流水线服务端测试在 `test/yunxiao.test.js`。独立的 OAuth 探测脚本仍在 `node scripts/oauth-probe.mjs`，支持 `--scope` 对照和 `--json` 输出，说明见 [docs/oauth-probe.md](docs/oauth-probe.md)。

发布（`files` 白名单已限定包内容，`prepublishOnly` 先跑测试）：

```bash
npm pack --dry-run   # 核对 tarball 内容
npm publish          # publishConfig.access = public
```

代码结构：

```
index.js          Host 侧插件入口（工具注册、/yunxiao 路由、OAuth RPC）
client.js         Client 侧看板与详情 UI
server/           云效 API 封装、OAuth/凭据/请求鉴权、连接配置、看板逻辑
test/             node:test 单测
docs/superpowers/ 设计规格与实施计划
```

## 📄 License

MIT
