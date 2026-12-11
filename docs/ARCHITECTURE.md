# Cuter 工作台 · 架构说明

> 以当前代码为准（as-built）。未实现的能力在文中明确标注，规划项集中列在文末。
> 接口明细见 [API.md](API.md)，部署与运维见 [OPERATIONS.md](OPERATIONS.md)。

## 1. 技术栈与形态

- **应用**：Next.js 15（App Router，React 19）+ TypeScript，前端页面与 API 路由同进程。
- **数据**：Drizzle ORM；默认 **PGlite**（嵌入式 Postgres，数据在 `DATA_DIR/pg/`），设置 `DATABASE_URL` 即切外部 PostgreSQL（代码含连接池 `PG_POOL_MAX`，默认 10）。
- **存储**：本地卷（`DATA_DIR`）或 S3/MinIO（`S3_BUCKET` 即启用）。
- **身份**：自建会话（Cookie + 服务端会话表），RBAC 四角色。
- **运行**：`next dev`（:3100）开发；生产 `next build && next start`（standalone Docker 镜像）；独立 worker 进程可选。

## 2. 源码结构

```
src/
├── app/
│   ├── (app)/                 # 登录后的页面（chat / experts / skills / knowledge /
│   │                          #   tasks / apps / connectors / settings）
│   ├── api/                   # REST API（见 API.md）与 /api/v1/* 服务端集成
│   ├── login/ register/       # 认证页
│   └── error.tsx / global-error.tsx / not-found.tsx
├── components/                # chat-view(2.1k 行)、app-shell、skills、tasks、settings…
├── lib/                       # chat-types、settings-types、utils
├── server/
│   ├── agent/                 # 运行时：runtime(1.4k)、loop/*（审批、委派、报告收口…）、
│   │                          #   tools/*（内置工具、技能、MCP 绑定）、prompt、history、
│   │                          #   run-manager（并发运行表）、recovery、validate
│   ├── llm/                   # 协议适配：openai-compatible / anthropic / ollama / mock、
│   │                          #   gateway（模型解析与路由）、embedding、sse
│   ├── mcp/manager.ts         # MCP 连接管理（传输、缓存、SSRF 校验）
│   ├── skills/                # 包校验（package/zip）、库种子（library）、安装（install/installs）
│   ├── knowledge/ + rag/      # 知识库服务与检索（extract/chunk/ingest/retrieve）
│   ├── tasks/                 # 任务运行器、cron、SSE 事件
│   ├── catalog/publish.ts     # 中台资产落地（/api/v1/catalog 的实现）
│   ├── auth/                  # session、api-key、password、rbac、ownership
│   ├── security/              # crypto（APP_SECRET 派生密钥）、ssrf、workspace 路径
│   ├── db/                    # schema（32 张表）、client（PGlite/PG + 迁移）
│   ├── http.ts                # json/readJson/requireApi/assertSameOrigin/rateLimit/getIp
│   ├── env.ts                 # 全部环境变量与安全开关
│   └── storage.ts / usage.ts / audit.ts / provision.ts / experts/ / connectors/
├── worker/index.ts            # 独立任务 worker 入口
drizzle/                       # 0000–0005 迁移
skills/                        # 内置技能包（10 个，随库种子）
services/quant/                # 行情辅助服务（独立 Python 服务）
deploy/                        # compose（prod/s3/search/quant）、k8s.yaml、searxng 配置
tests/                         # vitest 单元测试
```

## 3. 数据模型（32 张表，`src/server/db/schema.ts`）

| 域 | 表 |
|---|---|
| 身份与组织 | orgs, users, memberships（角色：owner/admin/member/viewer）, sessions（token 哈希）, invites |
| 模型 | model_providers（openai 兼容 / anthropic / ollama / mock；密钥加密存储） |
| 专家 | experts（systemPrompt、toolPolicy、默认模式、maxSteps）, expert_skills, expert_knowledge_bases, expert_connectors |
| 技能 | skills, skill_versions（发布快照）, skill_files（SKILL.md 与包内文件）, skill_installs（含来源标记 `sourceRef`，与中台资产关联） |
| 应用 | apps |
| 连接器 | connectors（MCP/HTTP 工具）, connector_tools |
| 知识 | knowledge_bases, documents, chunks（content + embedding） |
| 对话 | threads（mode、thinking、skill_ids）, messages（status、parts JSONB）, attachments（created_by 归属校验）, runs |
| 任务 | tasks（状态机）, task_steps, task_events（SSE 断线续传用） |
| 产出与治理 | artifacts, approvals（审批单）, api_keys, usage_daily（按组织/日/模型聚合）, audit_logs |

迁移：`drizzle/0000` 初始 → `0001` skill_files/apps → `0002` thread/task 的 skill_ids → `0003` 平台目录（skill_installs 等） → `0004` attachments.created_by → `0005` threads.thinking。启动时 `ensureMigrations` 按 `MIGRATE_ON_BOOT` 自动执行。

## 4. Agent 运行时（`src/server/agent/`）

### 4.1 模式与循环

- 模式：`ask`（问答，无工具）、`plan`（只做规划）、`agent`（自主执行）、任务模式 `task`（任务看板驱动，工具策略固定 `never`——任务以规划/交付为主）。
- 最大步数：`plan=1`、`ask=8`、`agent` 取专家 `maxSteps`（默认 8），硬上限收口。
- 循环（`runtime.ts`）：组装提示词 → 调模型 → 执行工具调用 → 追加结果 → 直到模型给出最终回答或步数用尽。内置防呆：重复工具调用检测（相同规范化输出的步骤不重复执行）、搜索预算（同一轮 `web_search` 有限次，见提示词规则）、空回复兜底、**报告收口**（步数耗尽时强制产出交付总结，而不是静默停止）。

### 4.2 上下文工程

- 上下文窗口按模型 `contextWindow` 取（默认 32768，Ollama 可用 `OLLAMA_NUM_CTX` 调整）；历史消息总字符预算 = clamp(窗口, 6000, 400000)，逐条按角色上限截断。
- 系统提示词（`prompt.ts`）：身份段（有专家=专家人设 + 产品与模型名；**无专家=「仅对话」，如实声明未被指定角色**）+ 工作准则（结构化输出、事实纪律、搜索预算、长附件处理、语言锁定、工具纪律、安全边界、不可信数据包裹、身份如实）+ 技能规则（仅在实际加载技能时注入）+ 知识引用规范（仅在有知识时）。

### 4.3 工具体系

| 类别 | 工具 | 说明 |
|---|---|---|
| 检索 | web_search（Tavily → SearXNG → Bing HTML → DuckDuckGo 降级链）, read_url | 联网检索与原文阅读；URL 经 SSRF 校验 |
| 本地 | calculator | 安全求值 |
| 附件 | attachment_list, attachment_read | 长附件分段读取 |
| 知识 | knowledge_search | 组织内知识库检索 |
| 记忆 | history_search, evidence_search, evidence_read | 历史会话与证据检索 |
| 工作区 | workspace_write | 产出文件（artifacts） |
| 技能 | skill_read_file, run_skill_script | 技能文件读取与脚本执行（后者受开关与审批约束，见 4.4） |
| 任务 | update_plan, complete_task | 任务模式的计划与收口 |
| 协作 | delegate_to_expert | 委派给组织内其他专家 |
| 外部 | MCP 工具（`mcp_<i>_<name>` 命名空间）、HTTP 工具技能 | 连接器与技能包自定义工具 |

**工具策略**（`ToolPolicy`）：`never`（禁用外部工具）/ `dangerous`（安全类可用，危险类审批）/ `always`（全部直接执行）。默认：专家 `dangerous`、任务模式 `never`。

### 4.4 审批（HITL）

危险动作（如 `run_skill_script`、按策略判定的工具）生成 `approvals` 记录并暂停；前端弹卡或任务页决策（`PATCH /api/approvals/{id}`，重复决策幂等）；`/api/chat/resume` 继续同一轮。发起者或 admin 可决策。

### 4.5 恢复

进程重启时 `recoverInterruptedMessages` 把未完成的生成消息标记失败并写明原因；任务由状态机与锁恢复（见 4.6）。

### 4.6 任务（`src/server/tasks/`）

- 状态机：`queued → planning → running → completed / failed / waiting_approval / cancelled`（claim 用条件 UPDATE 防并发双跑）。
- 步骤与事件分别落 `task_steps`、`task_events`；任务页通过 SSE 订阅事件，支持 Last-Event-ID 续传。
- 调度：进程内 tick + cron（`cron.ts`）；并发由 `TASK_CONCURRENCY`（默认 2）控制；`INPROCESS_WORKER=true` 时随应用内嵌，否则 `npm run worker` 独立进程。

## 5. LLM 网关（`src/server/llm/`）

- 协议：OpenAI 兼容（覆盖 vLLM/MLX 服务/聚合网关）、Anthropic 原生、Ollama 原生、mock（演示）。
- **思考过程**：`thinking` 参数三态——未传沿用部署级 `OLLAMA_THINK`（OpenAI 兼容走 `enable_thinking` / `chat_template_kwargs`，服务端 400 时自动去参重试）；Ollama 用 `think` 字段；流式产出 `reasoning` 事件。
- Ollama 专用：`OLLAMA_NUM_CTX`、`OLLAMA_KEEP_ALIVE`、`OLLAMA_IDLE_TIMEOUT_MS`（空闲连接回收）。
- 失败处理：状态码感知重试与降级；中止（用户停止）会向上游传播。
- 计量：token 用量按组织/日/模型聚合到 `usage_daily`（upsert），成本估算入 `usage` 事件。组织级月度配额（`tokenQuotaMonthly`）字段已建，**硬限制未强制执行**。

## 6. MCP 连接器（`src/server/mcp/manager.ts`）

- 传输：Streamable HTTP / SSE / **stdio**（`MCP_ALLOW_STDIO` 控制：开发默认开、生产默认关——等同允许服务器执行任意进程）。
- 安全：URL 经 `assertSafeUrl`（SSRF 防护），`MCP_PRIVATE_HOSTS` 可显式放行内网主机；用户凭据以 `APP_SECRET` 派生密钥加密存储。
- 连接缓存 TTL 5 分钟，空闲连接延迟关闭；工具列表按连接器缓存；工具名加 `mcp_<序号>_` 命名空间避免冲突。

## 7. 知识库（`src/server/knowledge/` + `rag/`）

- 解析（`extract.ts`）：pdf（unpdf）、docx（mammoth）、txt/md/html/csv/json。
- 切块（`chunk.ts`）：段落 + 句子感知；默认 `size=900`、`overlap=120`（≤ size/2）、`maxChunks=1200`。
- 向量（`llm/embedding.ts`）：配置了 embedding 供应商时用外部模型，否则**本地哈希向量**（512 维，`local-hash-512`）。
- 检索（`retrieve.ts`）：`score = 0.74 × 向量相似度 + 0.26 × 词法重合`（无向量时 `词法 × 0.6`），`minScore` 默认 0.06，来源去重后返回引用。

## 8. 技能体系（`src/server/skills/`）

- 包格式：Agent Skills 开放标准（SKILL.md 顶层白名单字段、name 规则；`references/`、`scripts/`、`assets/`）。
- 导入限制：整包 ≤10MB、单文件 ≤2MB、SKILL.md ≤200KB、reference ≤500KB、脚本 ≤200KB、条目 ≤200、解压比 ≤100×（`zip.ts`，防 zip 炸弹）。
- 库种子：新组织从 `SKILLS_DIR`（默认 `skills/`）导入内置技能（当前 10 个：深度调研、结构化写作、数据分析、周报、会议纪要、竞品研究、客服分级、RFP、股票分析、每日股价趋势）。
- **脚本执行**（`skill-package.ts`）：按扩展名选择解释器（python3 / bash / node），工作目录 `DATA_DIR/skill-runs/<org>/<skill>/<version>/`，超时 30s，环境变量最小化（PATH/NODE_ENV/LANG），输出截断；受 `SKILL_ALLOW_SCRIPTS` 开关与人工审批双重约束。**如实说明**：与主进程同权限，没有容器级沙箱。
- HTTP 工具技能：manifest 声明 `tools[].request` 模板，仅支持 `{{param}}` 占位符（`{{env.*}}` 已因安全移除），URL 经 SSRF 校验，响应体与耗时有限制。

## 9. 存储与目录

```
DATA_DIR/
├── pg/            # PGlite 数据（默认数据库）
├── uploads/       # 会话附件
├── workspaces/    # 工作区产物（artifacts）
└── skill-runs/    # 技能脚本运行目录
```

`storage.ts`：本地卷或 S3/MinIO（引用格式区分）；路径统一做根目录约束；线程删除时在**一个事务**里删除消息/分段/附件/运行/审批等六类记录并清理存储对象。

## 10. 安全基线

- 会话：随机 32 字节令牌，**库里只存 SHA-256 哈希**；Cookie HttpOnly + SameSite=Lax（`COOKIE_SECURE` 或 https 自动开启 Secure）。
- 密码：scrypt（N/r/p 参数随哈希存储，`maxmem` 64MB）。
- 加密：供应商密钥、MCP 凭据等用 `APP_SECRET` 派生密钥加密（AES-GCM）；生产必须显式配置 `APP_SECRET`（≥16 字符），缺失时拒绝启动（单机可用 `ALLOW_EPHEMERAL_SECRET=true` 豁免，密钥落 `DATA_DIR/.app-secret`）。
- SSRF：`security/ssrf.ts` 统一校验外发 URL（read_url、MCP、HTTP 工具技能）；`TOOL_ALLOWED_HOSTS` 可放行内网。
- 工作区路径：`security/workspace.ts` 做根目录约束，防穿越。
- 归属校验：附件按 `created_by`（迁移 0004）等做资源归属检查（`auth/ownership.ts`）。
- 审计：登录、注册、成员/密钥/供应商/技能等管理动作写 `audit_logs`。

## 11. 前端

- 页面：chat（会话）、experts（专家库 + 详情）、skills（技能市场 + 详情）、knowledge（库 + 详情）、tasks（看板 + 详情）、apps、connectors、settings（供应商 / API 密钥 / 成员邀请 / 审计 / 用量）。
- 关键组件：`chat-view.tsx`（2.1k 行：消息流、思考过程折叠、工具卡、审批卡、产物面板、Composer 的专家下拉含「仅对话」与思考开关）、`app-shell.tsx`（导航与设置入口）、`thread-manager.tsx`、`ui.tsx`（组件基座）。
- 体验：错误边界（app/error.tsx、global-error.tsx）、toast、主题切换、版本更新提示。

## 12. 测试与质量

- vitest 单元测试（`tests/`：agent-helpers、catalog、core、extract、library、skills、storage）。
- `npm run typecheck`（tsc --noEmit）；`scripts/check-skills.ts` 校验内置技能包合规。
- CI（`.github/workflows/ci.yml` + `scripts/ci.sh`）：typecheck + test + skills:check。
- 生产检查：`npm run production:check`（配置完整性校验：APP_SECRET、S3、搜索、worker 模式等）。

## 13. 明确未实现 / 规划

| 项 | 说明 |
|---|---|
| 容器级技能脚本沙箱 | 脚本与主进程同权限，靠开关 + 审批兜底 |
| pgvector 语义检索 | 现为哈希向量 + 词法混合 |
| OIDC/SSO、令牌吊销表 | 未实现 |
| 分布式限流 / 多实例安全的 `stop` | 限流与停止均为单实例语义 |
| `retentionDays` / `tokenQuotaMonthly` 强制执行 | 设置项已建，未接线 |
| 可视化工作流画布、DOCX/PPTX 导出 | 规划中 |
