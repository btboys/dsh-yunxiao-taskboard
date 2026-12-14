# 云效流水线查看与运行

插件通过云效 Flow OpenAPI 提供流水线查看与运行入口。只有当前凭据能成功读取流水线列表时，顶部才会出现「看板 / 流水线」Tab；云效账号或令牌没有流水线权限时不会显示流水线 Tab。

## 接口

| 能力 | 中心版 | Region 版 |
| --- | --- | --- |
| 流水线列表 | `GET /oapi/v1/flow/organizations/{orgId}/pipelines` | `GET /oapi/v1/flow/pipelines` |
| 运行记录 | `GET .../pipelines/{pipelineId}/runs` | `GET .../pipelines/{pipelineId}/runs` |
| 运行详情 | `GET .../pipelines/{pipelineId}/runs/{pipelineRunId}` | `GET .../pipelines/{pipelineId}/runs/{pipelineRunId}` |
| 触发运行 | `POST .../pipelines/{pipelineId}/runs` | `POST .../pipelines/{pipelineId}/runs` |

- 列表接口支持 `page`、`perPage`（最大 30）和 `pipelineName` 查询。
- 运行列表接口的文档响应不含状态，插件会对缺状态的运行逐个读取详情补齐状态、开始/结束时间和触发方式。
- 触发运行的可选 body 为 `{ "params": "<JSON 字符串>" }`；界面接受 JSON 对象输入并在 Host 侧序列化。
- 请求统一复用了 OAuth Bearer / PAT 授权，以及 401 单次刷新重试逻辑。

## 权限

- 查看流水线与运行记录：流水线只读权限。
- 触发运行：流水线读写权限。
- OAuth 返回的 `flow:read` / `flow:read_write` 会显示在设置页授权范围中；按云效当前文档，OAuth scope 不实际限权，最终仍由账号在云效中的角色决定。
- PAT 没有可读取的 scope 元数据，因此通过实际调用流水线列表接口判断是否显示流水线 Tab。
- 只有明确的 401/403 才隐藏流水线 Tab；网络错误、5xx 等临时探测失败会保留 Tab 并提示“流水线权限暂时无法确认”，可进入流水线页重试。
- 触发运行被云效拒绝（403）时，界面显示“没有运行流水线的权限，请确认云效账号或令牌具备流水线读写权限”。

## 界面

- 与看板处于同一页面，通过顶部「看板 / 流水线」Tab 来回切换；流水线 Tab 显示列表与当前选中的流水线。
- 可搜索流水线名称，查看最近运行记录、状态、触发方式、开始时间与耗时。
- 选中运行后展示阶段与任务状态，支持运行中的自动刷新（每 5 秒）。
- 「运行流水线」展开可选 JSON 参数输入；确认运行后刷新运行记录并选中新运行。
- 界面当前加载前 30 条流水线和最近 10 条运行；更多数据可通过原生工具分页查询。

## 原生工具

```js
yunxiao_pipelines({ action: 'list', page: 1, perPage: 30 })
yunxiao_pipelines({ action: 'runs', pipelineId: '5446602', page: 1, perPage: 10 })
yunxiao_pipelines({ action: 'detail', pipelineId: '5446602', pipelineRunId: '68' })
yunxiao_run_pipeline({
  pipelineId: '5446602',
  params: { envs: { ENV: 'test' }, comment: '由 DSH 触发' },
})
```

`yunxiao_run_pipeline` 会触发真实运行，请先确认目标流水线和参数。当前版本不包含取消运行、查看原始日志或自定义分支选择器，这些可后续通过 Flow 的终止/日志接口补充。

## 测试与限制

- 单元测试覆盖中心/Region 路径、流水线列表、运行列表状态补齐、阶段/任务归一化、参数校验、POST body 和 403 状态保留。
- 真实 E2E 已验证：有权限时入口出现，真实组织加载 9 条流水线，切换流水线刷新运行记录，运行详情显示阶段任务状态，名称搜索和运行参数 JSON 校验可用。
- 未在真实环境中触发生产流水线，以免造成发布或计算资源副作用；触发接口通过本地模拟测试验证。
