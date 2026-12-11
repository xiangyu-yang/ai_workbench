# Cuter 工作台 · API 文档

> 以当前代码为准（Next.js App Router，`src/app/api/**/route.ts`）。所有路径省略同源前缀（如 `http://localhost:3100`）。
> 鉴权矩阵由各路由文件的鉴权调用提取；角色最低要求：`viewer`（只读）< `member` < `admin` < `owner`。

## 1. 鉴权模型

| 凭据 | 形式 | 获取 | 适用 |
|---|---|---|---|
| 会话 Cookie | `cuter_session`（HttpOnly、SameSite=Lax、Secure 按部署，30 天） | 登录接口 | 浏览器与同源页面 |
| API Key | `Authorization: Bearer cw_xxx`（SHA-256 哈希存储，scope = read/write，可撤销/过期） | 「设置 → API 密钥」（owner/admin） | 服务端集成（中台能力工坊发布、外部调用 `/api/v1/*`） |
| 指标令牌 | `METRICS_TOKEN` 环境变量 | 运维配置 | `/api/metrics` |

通用规则（`src/server/http.ts`）：

- 请求体必须是 `application/json`（`readJson` 校验，否则 415）。
- **同源校验** `assertSameOrigin`：浏览器请求（带 `Origin` 头）必须同源或属于 `APP_URL` 配置的主机；不带 `Origin` 的服务端调用（API Key、curl）直接放行。写操作路由普遍启用。
- 错误响应统一 `{ "error": string, "code": string }` + 对应 HTTP 状态码；参数校验失败返回 `code=validation_error`；未处理异常为 500 `internal_error`（服务端记录堆栈）。
- **限流**（进程内实现）：登录按 `IP+邮箱` 10 次/10 分钟；API Key 按 Key 120 次/分钟。多实例部署时需外置限流（未实现，见 OPERATIONS）。
- 登录对不存在的账号保持恒定时间行为；注册开关见 [OPERATIONS · 环境变量](OPERATIONS.md)（`SIGNUP_ENABLED`/`DEMO_MODE`，生产默认关闭注册）。

## 2. 认证与组织

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | /api/auth/register | 公开（受开关控制） | 注册；有邀请码时加入对应组织，`SIGNUP_ENABLED=true` 时可自建组织并成为 owner |
| POST | /api/auth/login | 公开（限流） | 邮箱+密码；写审计 |
| POST | /api/auth/logout | 公开 | 清除会话 Cookie |
| GET | /api/members | viewer | 成员列表 |
| PATCH/DELETE | /api/members/{id} | admin（写需同源） | 角色调整 / 移除成员（最后一名 owner 不可移除） |
| GET/POST | /api/invites | admin | 邀请码管理 |
| DELETE | /api/invites/{id} | admin | 撤销邀请 |
| PATCH | /api/org | admin | 组织设置 |
| GET/POST | /api/api-keys | admin（写需同源） | 创建（仅返回一次明文）/ 列出 API Key |
| DELETE | /api/api-keys/{id} | admin | 撤销 |
| GET | /api/audit | admin | 审计日志查询 |
| GET | /api/usage | viewer | 用量统计（按日聚合） |
| GET | /api/metrics | `METRICS_TOKEN` | Prometheus 格式指标 |

## 3. 对话（SSE）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | /api/chat | member | 发起对话，SSE 流式返回（见事件表） |
| POST | /api/chat/resume | member | 审批通过/拒绝后继续同一轮 |
| POST | /api/chat/stop | member | 停止正在生成的回复 |

请求体（`/api/chat`）：`message`、`threadId`、`expertId`（**未传=沿用会话绑定；`null`=「仅对话」不指定专家；传 id=本次切换并记住**）、`thinking`（本轮显示思考过程）、附件等。`thinking` 未传时沿用部署级 `OLLAMA_THINK`。

**SSE 事件**（`src/server/agent/events.ts` 的 `RuntimeEvent`）：

| type | 载荷 | 说明 |
|---|---|---|
| meta | runId, messageId, threadId?, taskId?, mode?, thinking? | 首事件：运行与消息标识 |
| text | delta | 正文增量 |
| reasoning | delta | 思考过程增量（仅开启 thinking 时） |
| skill | part | 技能加载信息 |
| tool_start | id, name, title? | 工具开始执行 |
| tool_result | id, name, status(ok/error/denied/pending_approval), summary?, output?, durationMs?, approvalId? | 工具结果；`pending_approval` 表示等待人工审批 |
| artifact | artifact{id, name, mime, size, kind} | 产出工作区文件 |
| citation | citation | 知识库引用 |
| approval | approval{id, toolName, toolArgs, risk, messageId} | 需要审批（用 /api/approvals/{id} 或 /api/chat/resume 决策） |
| usage | inputTokens, outputTokens, costUsd | 本轮消耗 |
| parts | parts | 消息分段快照 |
| status | status | 消息状态变化 |
| error | message | 出错（消息状态标记 error，错误文本随消息持久化） |
| done | messageId, status, content | 结束 |

## 4. 会话与消息

| 方法 | 路径 | 鉴权 |
|---|---|---|
| GET | /api/threads | viewer |
| PATCH/DELETE | /api/threads/{id} | member（写需同源） |
| POST | /api/threads/batch | member（批量归档/删除等） |
| POST | /api/threads/{id}/stop | member |
| GET | /api/threads/{id}/messages | viewer（返回完整分段，含思考过程与出错信息） |

## 5. 专家与技能

| 方法 | 路径 | 鉴权 |
|---|---|---|
| GET/POST | /api/experts | viewer / member |
| GET | /api/experts/{id} | viewer |
| GET | /api/experts/{id}/profile | viewer |
| PATCH/DELETE | /api/experts/{id} | admin（写需同源） |
| GET/POST | /api/skills | viewer / admin（创建为管理动作） |
| GET | /api/skills/{id} | viewer |
| GET | /api/skills/{id}/profile | viewer |
| GET | /api/skills/{id}/export | member |
| PATCH/DELETE | /api/skills/{id} | admin |
| GET/PUT/DELETE | /api/skills/{id}/files | admin（技能文件编辑，写需同源） |
| POST | /api/skills/{id}/test | admin（技能测试运行） |
| POST/DELETE | /api/skills/{id}/install | member（安装到专家/会话 / 移除） |
| POST | /api/skills/{id}/upload | admin（单文件上传） |
| POST | /api/skills/{id}/publish | admin（发布版本快照） |
| POST | /api/skills/upload-package | member（整包导入；含脚本时受 `SKILL_ALLOW_SCRIPTS` 与管理员约束） |

> 技能的编辑/发布/测试为管理员动作：技能会注入所有人的提示词并被脚本执行，等同于代码分发，因此收紧到 admin（历史版本曾对 member 开放，已按安全基线调整）。

## 6. 知识库与附件

| 方法 | 路径 | 鉴权 |
|---|---|---|
| GET/POST | /api/knowledge | viewer / member |
| GET/PATCH/DELETE | /api/knowledge/{id} | viewer / member（写需同源） |
| POST | /api/knowledge/{id}/documents | member（上传解析入库） |
| DELETE | /api/knowledge/{id}/documents/{docId} | member |
| POST | /api/knowledge/{id}/search | viewer（检索测试） |
| POST | /api/uploads | member（会话附件；记录 `created_by`，读取按归属校验） |
| GET | /api/attachments/{id} | viewer |
| GET | /api/artifacts/{id} | viewer（工作区产出文件） |

## 7. 任务与审批

| 方法 | 路径 | 鉴权 |
|---|---|---|
| GET/POST | /api/tasks | viewer / member（任务模式运行） |
| GET/PATCH/DELETE | /api/tasks/{id} | viewer / member（写需同源） |
| POST | /api/tasks/{id}/cancel | member |
| POST | /api/tasks/{id}/retry | member |
| PATCH | /api/approvals/{id} | member（approve/reject；幂等，重复决策返回当前状态） |

## 8. 模型供应商与连接器

| 方法 | 路径 | 鉴权 |
|---|---|---|
| GET/POST | /api/providers | viewer / admin |
| PATCH/DELETE | /api/providers/{id} | admin |
| POST | /api/providers/{id}/test | admin（连通性测试） |
| GET/POST | /api/connectors | viewer / admin |
| GET/PATCH/DELETE | /api/connectors/{id} | viewer / admin（写需同源） |
| POST | /api/connectors/{id}/connect | member |
| POST | /api/connectors/{id}/disconnect | member |
| POST | /api/connectors/{id}/test | admin |
| GET | /api/connectors/{id}/tools | viewer |

## 9. 应用中心

| 方法 | 路径 | 鉴权 |
|---|---|---|
| GET | /api/apps | viewer |
| POST | /api/apps | admin |
| PATCH/DELETE | /api/apps/{id} | admin |
| POST | /api/apps/{id}/open | viewer |

## 10. 服务端集成（`/api/v1/*`，API Key）

供 AI 中台能力工坊发布资产、外部系统调用：

| 方法 | 路径 | Scope | 说明 |
|---|---|---|---|
| GET | /api/v1/catalog/manifest | read | 产物清单 |
| GET | /api/v1/catalog/inventory | read | 已安装资产清单 |
| PUT | /api/v1/catalog/{type}/{ref} | **write** | 写入技能/专家/连接器（幂等覆盖；发布主通道） |
| DELETE | /api/v1/catalog/{type}/{ref} | **write** | 移除资产 |
| GET | /api/v1/catalog/assets/skills/{id}/export | read | 导出标准技能包 |
| GET | /api/v1/catalog/assets/experts/{id} | read | 专家详情 |
| GET | /api/v1/catalog/assets/connectors/{id} | read | 连接器详情 |
| POST | /api/v1/catalog/link | **write** | 安装记录与来源资产关联（用量回流） |
| GET | /api/v1/experts | read | 专家列表 |
| POST | /api/v1/experts/{id}/run | **write** | 直接运行专家（服务端集成对话） |
| POST | /api/v1/knowledge/{id}/search | read | 知识库检索 |
| POST | /api/v1/tasks | **write** | 创建任务 |

## 11. 健康

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | /api/health | 进程与数据库状态 |
| GET | /api/health/search | 联网搜索链路状态 |

## 12. 稳定性说明

- 所有路由默认同源部署；`/api/chat` 为长连接 SSE，反向代理需关闭响应缓冲。
- 错误的消息会以 `status=error` 持久化，消息接口返回错误文本；进程重启时未完成的生成消息会被标记失败并写明原因（见 OPERATIONS「启动与恢复」）。
- 审计：写操作（登录、注册、关键管理动作）记录到 `audit_logs`，可在「设置 → 审计」查看。
