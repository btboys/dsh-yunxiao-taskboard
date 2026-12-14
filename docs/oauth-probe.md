# 云效 OAuth 验证原型

独立脚本，用来验证云效开放能力的网页授权链路是否可用；**不接入看板插件，不改现有 PAT 逻辑**。

## 验证范围

只跑：

1. OAuth 元数据发现
2. 动态客户端注册（DCR）
3. 浏览器登录授权（OAuth 2.0 授权码 + PKCE S256，本机回环回调）
4. 授权码换 token
5. 用 OAuth 访问令牌调用 Projex 和 Codeup 各一个只读接口
6. 可选：把 `scope` 写入授权请求，并记录 token 回显和两个接口的实际响应

不包含：刷新令牌、令牌持久化、多账号、Region 站、写入类接口、接入 DSH 插件、自动编排多组授权。

## 运行

```bash
# 自动打开浏览器；授权完成后回到终端看结果
node scripts/oauth-probe.mjs

# 指定组织（不传则使用组织列表中的第一个）
node scripts/oauth-probe.mjs --org-id <组织ID>

# 可选：延长等待授权时间、指定站点、手动打开授权地址
node scripts/oauth-probe.mjs --org-id <组织ID> --timeout 900
node scripts/oauth-probe.mjs --base-url https://openapi-rdc.aliyuncs.com --no-open

# scope 对照：请求 scope 并输出机器可读结果（进度日志被抑制）
node scripts/oauth-probe.mjs --org-id <组织ID> --scope projex:read_write --json > b.json

# 基线对照：不传 --scope
node scripts/oauth-probe.mjs --org-id <组织ID> --json > a.json
```

- 脚本会在 `127.0.0.1` 的随机端口启动一次性回调服务；回调校验 `state`，授权码换令牌时校验 PKCE。
- 浏览器里复用现有云效登录态，并在授权页点击确认即可；脚本不会接触账号密码。
- access token、refresh token 只放在进程内存，不写磁盘、不打印；进程退出即丢失。
- 每次运行都会调用 DCR。实测相同 `client_name` 重复注册返回同一个 `client_id`，新的本机回调端口也能正常授权。
- `--scope <scope>` 会去掉首尾空白后原样写入授权 URL 的 `scope` 参数；不传时不会添加该参数。多个 scope 用空格分隔时需要加引号，脚本不拆分或改写 scope。
- `--json` 只在标准输出打印一个 JSON 对象，不输出脚本进度日志；报告不含 access token、refresh token、授权码、组织名称，也不含项目/代码库名称样本，只保留状态、错误信息、数量等对照字段。
- 脚本退出码为 `0` 表示 DCR、授权、换 token、两个接口请求都成功；任一接口失败（包括 scope 生效导致的 403）时返回 `1`，但 `--json` 仍会输出可解析的 JSON（接口结果或结构化错误），便于保存证据。

## scope 实测（只读）

2026-12-14 的基线实测未带 `scope`；带 `scope` 的线上结论需要实际运行 A/B 后再填写，本版不预设结论。

1. 固定同一个云效账号、组织 ID 和站点。
2. 运行上面的 A（不传 `--scope`）和 B（`--scope projex:read_write`），每次在新的浏览器授权页确认；不要把 A 的 token 拿来当 B。
3. 对比两个 JSON：

| 字段 | 含义 |
| --- | --- |
| `requestedScope` | 本次授权请求携带的 scope；基线为 `null` |
| `tokenScope` | token 端点回显的 `scope`；未返回时为 `null` |
| `projex.status` / `projex.errorCode` | Projex 读取接口的 HTTP 状态与错误码 |
| `codeup.status` / `codeup.errorCode` | Codeup 读取接口的 HTTP 状态与错误码 |
| `ok` | 仅表示两个接口是否都成功，不等同于 scope 是否生效 |

判定：

- B 的 Projex 为 `200`、Codeup 为 `403`：至少在这两个接口之间观察到了 scope 限制。
- B 的 Projex 为 `200`、Codeup 为 `200`：`scope=projex:read_write` 没有阻止 Codeup，当前证据支持“scope 不限权”。
- B 的 Projex 不是 `200`（例如 `401`/`403`），或授权直接失败：记录 `errorStatus`、`errorCode` 和原始错误信息，实验无效，不据此下结论。补跑一次 A2 可排除偶发因素。
- 如需区分 `read` 与 `read_write`，再用 `--scope projex:read` 运行 C；写入验证和清理不在本版范围内。

本版每次运行仍使用相同的 `client_name`，也没有自动编排 A/B/C。若云效复用了旧的授权态，应改为分别重新注册不同 `client_name` 的客户端后再测。

## 实测记录（2026-12-14，中心站）

使用配置中的组织，实际账号在浏览器确认授权后：

| 环节 | 结果 |
| --- | --- |
| 元数据发现 | `issuer=https://openapi-rdc.aliyuncs.com` |
| DCR | 成功获取 `client_id` |
| 浏览器授权 + 本地回调 | 成功收到授权码 |
| code 换 token | `token_type=Bearer`，`expires_in=86400`，返回 `refresh_token` |
| Projex：`POST /oapi/v1/projex/organizations/{orgId}/projects:search` | HTTP 200，2 个项目 |
| Codeup：`GET /oapi/v1/codeup/organizations/{orgId}/repositories` | HTTP 200，70 个代码库 |

**实测确认：OAuth 访问令牌可通过 `Authorization: Bearer <token>` 调用这两个云效 OpenAPI。** 脚本也准备了 `x-yunxiao-token` 回退探测（401/403 时尝试），但线上环境第一次使用 Bearer 就成功，未触发回退。

注意：不传 `--org-id` 时，第一次运行选中了另一个组织（“极客”），两个接口都返回 200 但列表为空。若看到 0 条结果，先确认组织是否正确，再用 `--org-id` 重试。

以上结果来自不带 `scope` 的基线运行。

## 测试

```bash
node --test test/oauth-probe.test.js
```

本地模拟服务覆盖：PKCE S256、授权 URL 的 scope 开关、`state` 不匹配拒绝、DCR、授权码换 token、scope 回显、两种鉴权头回退、Projex/Codeup 调用及 403 错误码、`--json` 输出、参数校验，以及日志和 JSON 不包含令牌。

## 后续接入插件前还需验证

- Region 站（独立授权域）是否同样可用。
- 写接口是否接受该 OAuth 访问令牌：工作项创建/编辑、状态流转、评论、提交关联。
- 令牌刷新、失效/撤销表现，以及刷新令牌是否轮换。
- 带 `scope` 的线上 A/B/C 实测，以及 `projex:read_write` 是否同时允许写入。
