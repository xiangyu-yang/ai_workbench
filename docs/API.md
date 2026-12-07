# Cuter 公开 API（v1）

所有接口使用组织级 API Key：

```
Authorization: Bearer cw_<prefix>_<secret>
```

- 权限：`read`（查询/检索）或 `read + write`（运行专家、创建任务）
- 限流：120 请求/分钟/Key（单实例内存限流；集群建议网关层限流）
- 错误格式：`{ "error": "说明", "code": "machine_code" }`
- 生产地址示例：`https://cuter.example.com`

---

## 1. 列出专家

```http
GET /api/v1/experts
```

```json
{
  "experts": [
    { "id": "exp_...", "name": "深度研究员", "description": "...", "category": "研究", "defaultMode": "agent" }
  ]
}
```

## 2. 运行专家（非流式）

```http
POST /api/v1/experts/{expertId}/run
Content-Type: application/json

{
  "input": "写一份客户支持周报，包含高频问题与改进动作",
  "mode": "agent"
}
```

`mode`：`ask` | `plan` | `agent`（默认 `agent`）。请求会创建一个独立会话并同步等待执行完成（最长约 5 分钟）。

响应：

```json
{
  "ok": true,
  "status": "completed",
  "threadId": "thr_...",
  "messageId": "msg_...",
  "content": "……最终 Markdown 回答……",
  "usage": { "inputTokens": 3200, "outputTokens": 900 },
  "artifacts": [
    { "type": "artifact", "name": "客户支持周报.md", "artifactId": "art_...", "mime": "text/markdown", "size": 5120 }
  ],
  "approvals": [],
  "error": null
}
```

- `status=awaiting_approval` 表示专家调用了需审批的工具。API 调用方需在 Web 界面完成审批，或改用工具策略为 `never` 的专家。
- 交付物下载：`GET /api/artifacts/{artifactId}?download=1`（需登录会话，暂不支持 API Key）。
- Markdown 交付物的 PDF 导出在浏览器端完成：前端将渲染后的 Markdown 克隆为独立打印文档，按 A4 排版后打开打印预览，由用户选择“另存为 PDF”。服务端不生成 PDF 二进制文件。
- 如果自动选择的技能声明了 `requires-execution`，`ask/plan` 会被服务端升级为 `agent`；SSE `meta.mode` 返回实际执行模式，前端据此同步模式。

## 3. 知识检索

```http
POST /api/v1/knowledge/{knowledgeBaseId}/search
Content-Type: application/json

{ "query": "差旅住宿标准", "topK": 5 }
```

```json
{
  "results": [
    {
      "title": "差旅与费用报销制度.md",
      "snippet": "- 一线城市：住宿标准 600 元/晚……",
      "score": 0.4821,
      "documentId": "doc_...",
      "ordinal": 0
    }
  ]
}
```

## 4. 创建任务

```http
POST /api/v1/tasks
Content-Type: application/json

{
  "title": "每周竞品简报",
  "goal": "检索竞品公开动态，输出结构化简报，保存为 Markdown 交付物。",
  "expertId": "exp_..."
}
```

响应 `201`：

```json
{ "ok": true, "id": "tsk_...", "status": "queued" }
```

任务由 Worker 异步执行；结果可在任务中心查看，或通过内部接口查询：

```http
GET /api/tasks/{taskId}
```

（任务查询接口目前使用浏览器会话鉴权；如需 API Key 访问，可在 `/api/v1/tasks/{id}` 上按同一模式扩展。）

---

## 5. 内部 API（浏览器会话）

以下接口由 Web 前端使用，使用 HttpOnly 会话 Cookie 鉴权，变更请求需同源 Origin：

内置技能以仓库根目录 `skills/<slug>/` 为源文件，`src/server/skills/library.ts` 加载后写入数据库发布快照；运行时读取数据库，不在请求中直接读盘。部署可用 `SKILLS_DIR` 覆盖源目录，Next standalone 与 Docker 镜像默认复制 `skills/`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/auth/register` | 注册（可带邀请码） |
| POST | `/api/auth/login` | 登录 |
| POST | `/api/chat` | SSE 流式对话；body 支持 `expertId`、`mode`、`skillIds`（null=自动 / []=不使用 / 列表=手动）；需要脚本的技能可自动把 ask/plan 升级为 agent |
| POST | `/api/chat/stop` | 按 `messageId` 中断生成 |
| GET | `/api/threads/{id}/messages` | 消息、审批与交付物快照；用于离开页面后追平流式输出；返回前会自动对账失效的 `pending_approval` 工具 |
| GET | `/api/artifacts/{id}` | 读取交付物；`?download=1` 下载原文件（浏览器会话鉴权） |
| POST | `/api/chat/resume` | 审批后恢复 |
| PATCH | `/api/approvals/{id}` | 批准 / 拒绝 |
| GET/PATCH/DELETE | `/api/threads[/{id}]` | 会话；GET 支持 `q`、`archived=0/1`、`limit=1..100` |
| GET/POST | `/api/experts` | 专家（非管理员只返回用户视角字段） |
| GET/PATCH/DELETE | `/api/experts/{id}` | 专家完整配置（仅管理员；中台发布的专家不可改，403 `platform_managed`） |
| GET | `/api/experts/{id}/profile` | 专家档案（用户视角）：介绍、绑定的技能与连接器 |
| GET/POST | `/api/skills` | 技能市场列表（用户视角：来源、安装状态、安装数） |
| GET/PATCH/DELETE | `/api/skills/{id}` | 技能文件清单 / 版本（GET 仅管理员）；PATCH/DELETE（中台发布的技能 403） |
| GET | `/api/skills/{id}/profile` | 技能档案（用户视角） |
| POST/DELETE | `/api/skills/{id}/install` | 安装 / 卸载 |
| POST | `/api/skills/upload-package` | 上传技能包（multipart `file`，zip ≤10MB，自动安装） |
| GET | `/api/skills/{id}/export` | 导出 zip（上传者本人或管理员） |
| PUT/DELETE | `/api/skills/{id}/files` | 读写 / 删除包内文件（JSON） |
| GET | `/api/skills/{id}/files?path=` | 读取文件或下载资源 |
| POST | `/api/skills/{id}/upload` | 上传 assets 资源（multipart） |
| POST | `/api/skills/{id}/publish` | 校验并发布不可变版本 |
| POST | `/api/skills/{id}/test` | 工具试跑 |
| GET/POST | `/api/connectors` | MCP 连接器（非管理员只返回名称、状态、待填凭据字段；POST 仅管理员） |
| POST | `/api/connectors/{id}/test` | 拉取工具清单（管理员） |
| POST | `/api/connectors/{id}/connect` | 用户连接：body `{values: {字段键: 值}}`，凭据加密保存；填写完整后启用并同步工具 |
| POST | `/api/connectors/{id}/disconnect` | 断开：清除用户凭据并停用 |
| GET/POST | `/api/knowledge` | 知识库 |
| POST | `/api/knowledge/{id}/documents` | 上传并入库（multipart） |
| POST | `/api/knowledge/{id}/search` | 召回测试 |
| POST | `/api/threads/batch` | 批量归档/恢复/删除会话；body `{ids, action}` |
| POST | `/api/threads/{id}/stop` | 强制结束该会话当前执行/审批 |
| GET/POST | `/api/tasks` | 任务；创建时支持 `expertId` 与 `skillIds` |
| GET/POST | `/api/apps` | 应用中心 |
| POST | `/api/apps/{id}/open` | 记录最近使用并返回入口 |
| GET/PATCH/DELETE | `/api/apps/{id}` | 应用详情 / 更新 / 删除 |
| POST | `/api/tasks/{id}/cancel` / `retry` | 取消 / 重试 |
| GET/POST | `/api/providers` | 模型供应商 |
| POST | `/api/providers/{id}/test` | 测试连通与模型列表 |
| GET/PATCH | `/api/members[/{id}]` | 成员 |
| GET/POST | `/api/invites` | 邀请 |
| GET/POST/DELETE | `/api/api-keys[/{id}]` | 组织 API Key |
| GET | `/api/usage` | 用量与成本 |
| GET | `/api/audit` | 审计日志（管理员） |
| GET | `/api/health` | 健康检查（公开） |
| GET | `/api/metrics` | Prometheus 指标（可加 Token） |

### 会话管理接口

```http
GET /api/threads?q=小米&archived=0&limit=40
```

`archived`：`0` 仅进行中、`1` 仅已归档、省略为全部；只返回当前用户拥有的会话，并附带 `busyStatus`（`streaming` / `awaiting_approval`）。

```http
POST /api/threads/batch
Content-Type: application/json

{ "ids": ["thr_..."], "action": "archive" }
```

`action`：`archive` | `unarchive` | `delete`。删除会级联清理消息、附件、审批、交付物与运行记录；若会话仍在执行或等待审批，返回 `409 thread_busy`。

```http
POST /api/threads/{id}/stop
```

返回：

```json
{ "ok": true, "messageId": "msg_...", "active": true }
```

`active=false` 表示没有命中当前进程内的 Run，但服务端仍会把消息状态收敛为 `cancelled` 并清理待审批记录。

`GET /api/threads/{id}/messages` 返回：

```json
{
  "messages": [{ "id": "msg_...", "role": "assistant", "status": "completed", "parts": [] }],
  "approvals": [],
  "artifacts": []
}
```

`parts` 中的 `pending_approval` 会与当前消息状态、审批记录对账；消息已结束或审批不存在时，前端会显示为已失效而不是可点击审批。

### SSE 事件协议

`POST /api/chat` 返回 `text/event-stream`：

| event | data |
| --- | --- |
| `meta` | `{runId, messageId, threadId, taskId?, mode}`；`mode` 是服务端实际执行模式（ask/plan/agent/task） |
| `text` | `{delta}` |
| `reasoning` | `{delta}` |
| `skill` | `{part:{id,name,version,selection,fileCount,...}}` 本轮加载的技能 |
| `tool_start` | `{id, name}` |
| `tool_result` | `{id, name, status, summary, output?, durationMs?, approvalId?}` |
| `approval` | `{approval:{id, toolName, toolArgs, risk, messageId, taskId?}}` |
| `artifact` | `{artifact:{id, name, mime, size, kind}}` |
| `citation` | `{citation:{index, title, snippet, source?, score?}}` |
| `usage` | `{inputTokens, outputTokens, costUsd}` |
| `parts` | 最终消息分片快照（用于替换本地临时状态） |
| `status` | `{status}` |
| `error` | `{message}` |
| `done` | `{messageId, status, content}` |

流式实现建议：

1. 先渲染本地占位消息；
2. 按 `delta` 追加文本/推理；
3. 收到 `parts` 后用服务端快照覆盖；
4. `done` 后按 `messageId` 拉取最终数据。

## 6. 能力发布 API（供 AI 中台调用；API Key）

AI 中台「能力工坊」把技能 / 专家 / 连接器发布到工作台。按 `ref` 幂等：首次创建，再次发布替换内容并新增版本快照。发布进来的资产带 `source` 标记，在工作台内只读。完整数据关系见中台 `docs/architecture/03-与Cuter工作台整合.md`。

`ref` 建议格式 `ai-platform:{skill|expert|connector}:{租户}:{标识}`。错误码：422 校验失败（含具体原因）、403 Key 权限不足、401 Key 无效。

### 6.1 发布与撤回（write）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| PUT | `/api/v1/catalog/skills/{ref}` | 发布技能。body：`name, description(≤1024), category, icon, version, requiresExecution, preinstalled, type(instruction\|http, 默认 instruction), slug, tools[], frontmatter, instructions, files[{path, content, encoding}]`。必须含 `SKILL.md` 且符合 Agent Skills 开放标准（见下）；路径限 `references/ scripts/ assets/`（允许嵌套）；单文件 2MB、包 10MB |
| PUT | `/api/v1/catalog/experts/{ref}` | 发布专家。body：`name, description, icon, accent, category, systemPrompt, modelId, temperature, maxSteps, toolPolicy, defaultMode, visibility, skillRefs[], connectorRefs[]`；技能按 ref 解析并钉住到当前版本 |
| PUT | `/api/v1/catalog/connectors/{ref}` | 发布 MCP 连接器。body：`name, description, transport(http\|sse\|stdio), url, command, args[], headers{}, env{}, userFields[{key, label, target(header\|env), name, secret, required, placeholder}]`。**不要传 null**（如 stdio 不要带 `url`）；需要用户凭据时发布后 `enabled=false`，用户连接后启用 |
| DELETE | `/api/v1/catalog/{type}/{ref}` | 撤回（级联绑定） |

**HTTP 工具型技能**（中台「HTTP 工具」连接器落到这里）：`type: "http"`、`slug`（标准 name，小写字母 / 数字 / 连字符）、`tools: [{ name, description, parameters, request: { method, url, headers?, body? }, timeoutMs? }]`。工作台按标准补一个 `SKILL.md`（`name = slug`，显示名放 `metadata.display-name`），工具定义进 `manifest.tools`。

**SKILL.md 校验（开放标准）**：顶层只允许 `name / description / license / compatibility / metadata / allowed-tools`；`name` 为 `^[a-z0-9]+(-[a-z0-9]+)*$`、≤ 64；`description` 必填 ≤ 1024；`compatibility` ≤ 500；`metadata` 为 `string → string`（键 `^[a-z][a-z0-9_-]{0,63}$`、值 ≤ 500）。`version` 等自定义信息放 `metadata`。

### 6.2 同步与迁移（read）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/catalog/manifest` | 来自中台的资产清单与用量：`items[{type, ref, id, name, version, status, installs, usageCount, updatedAt}]` |
| GET | `/api/v1/catalog/inventory` | **全部**技能 / 专家 / 连接器（含非外部发布的），带 `ref`、`sourcePlatform`、`standardName`、`preinstalled`、`installs`、`userUploaded`。供发布方做迁移预览 |
| GET | `/api/v1/catalog/assets/skills/{id}/export` | 导出标准 zip（目录名 = name）；响应头 `x-skill-name` |
| GET | `/api/v1/catalog/assets/experts/{id}` | 专家完整配置：人格、模型、策略、绑定的技能 / 连接器 / 知识库 |
| GET | `/api/v1/catalog/assets/connectors/{id}` | 连接器定义（不含任何密钥值） |

### 6.3 关联（write）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/v1/catalog/link` | body `{ type, id, ref, publisher? }`。给工作台里已存在的资产打 `source` 标记，内容与绑定不动；之后的发布按 ref 原地更新。同一平台内允许重新关联，其它平台的发布不可覆盖（409） |

> 读取类接口放在 `/assets/` 前缀下：`/catalog/experts/{id}` 这样的静态路径会抢占 `/catalog/[type]/[ref]` 的 PUT / DELETE。
