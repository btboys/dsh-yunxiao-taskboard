# 云效账号登录（OAuth 2.0）

插件在设置页提供「使用云效账号登录」。该功能不替代个人访问令牌（PAT）：已有令牌配置继续兼容，OAuth 不可用时自动回退。

> 授权前请确认云效账号在目标项目中拥有 **「项目协作」读写权限**。OAuth 授权继承账号权限，不会自动授予项目协作权限，也不能通过 `scope` 额外限制。

## 流程

1. 读取当前站点（`baseUrl`）的 `/.well-known/oauth-authorization-server`。
2. 动态客户端注册（DCR，公共客户端，`token_endpoint_auth_method=none`），回调地址使用本机一次性随机端口。
3. 生成随机 `state` 与 PKCE `S256`，在系统浏览器打开云效授权页。
4. 回环回调校验 `state`，Host 用授权码和 `code_verifier` 换取访问令牌、刷新令牌。
5. 授权记录保存到 DSH 凭据存储，前端只轮询 `oauthStatus` 的脱敏状态。
6. 后续请求优先使用 `Authorization: Bearer`；访问令牌过期或遇到 401 时刷新一次并重试一次。

## 存储与安全

- 记录类型是 DSH `credentials` 的 `grant`，key 为 `dsh-yunxiao-taskboard/oauth`；位于 DSH 管理的凭据文件，不在插件 JSON 配置中。
- `oauthStatus`、RPC 响应和界面不包含 access token、refresh token 或授权码；待授权阶段的 `authorizeUrl` 会包含公开的 `client_id`、`state` 和 PKCE challenge。
- `state` 只接受本次登录、只处理一次；PCKE 校验通过后才会保存授权；错误/超时/取消会关闭本地回调服务。
- 默认回调只监听 `127.0.0.1` 随机端口，要求浏览器与 DSH Host 同机。远程部署场景下浏览器可能无法访问该回调端口。

## 令牌刷新与回退

- 访问令牌接近过期（默认提前 60 秒）时主动刷新；刷新令牌有有效期字段时会一并检查。
- 并发刷新在 Host 内单飞，所有请求等待同一次刷新结果；刷新令牌轮换后会保存新值，响应未返回新刷新令牌时保留旧值。
- 某个请求收到 401 时，强制刷新一次并重试一次。若其他请求已经完成了刷新，会直接复用新令牌，不重复请求刷新端点。
- 刷新响应 `invalid_grant` 时删除失效授权记录，并回退到已配置的 PAT；无 PAT 时返回错误并提示重新登录。
- 网络错误或 5xx 刷新失败不删除凭据；若有 PAT 则回退 PAT，否则报错。
- 授权记录绑定了站点 `baseUrl`，配置切换到其他站点时不会把旧站点的令牌发过去。

## 授权范围显示

设置页会把令牌端点返回的原始 scope 翻译为中文产品名，并显示只读/读写；鼠标悬停可查看原始 scope。未识别的 scope 会保留原值。

| scope 产品段 | 界面含义 |
| --- | --- |
| `app_stack` | 应用交付 |
| `assistanx` | 云效 AI 助手 |
| `base` | 组织管理 |
| `codeup` | 代码管理 |
| `flow` | 流水线 |
| `packages` | 制品仓库 |
| `projex` | 项目协作 |
| `test_hub` | 测试管理 |

`read` 显示为“只读”，`read_write` 显示为“读写”。这些 scope 是授权服务器返回的元数据；按云效当前文档说明，令牌实际权限仍等同授权账号在云效中的角色。

## 限制

- OAuth 令牌权限等同授权账号在云效中的角色，不按 `scope` 缩小。
- 目标项目需要「项目协作」读写权限；缺少该权限时看板读取或写入会被云效拒绝。
- 同时只保存当前站点的一份授权；不支持多账号切换。
- 「退出登录」删除本地凭据记录，不调用远程吊销；服务端令牌到期前可能仍有效。
- Region 站点和真实写入接口的 OAuth 行为尚未做线上实测；本插件当前 E2E 覆盖中心站的读取流程。
- 外部浏览器是否自动打开取决于 DSH Host 所在系统；若未打开，设置页会显示可点击的授权链接。

## 测试

```bash
node --test test/oauth.test.js
node --test test/client.test.js
```

覆盖：PKCE、DCR、state 拒绝、回调换令牌、凭据 grant 写入、status 脱敏、退出登录、主动刷新、刷新令牌轮换/保留、刷新令牌过期但访问令牌仍有效、401 并发单飞、invalid_grant 回退 PAT、临时失败保留记录、组织列表 Bearer 鉴权、站点隔离和授权超时。

## 与独立探测脚本的关系

`scripts/oauth-probe.mjs` 仍保留，用于在隔离环境探测 OAuth 站点、scope 对照或原始响应；正式插件登录逻辑在 `server/oauth.js`，不依赖该脚本。
