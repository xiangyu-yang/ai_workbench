# Cuter · 集团级 AI 工作台

> 用自然语言下达目标，Cuter 自主规划、调用企业能力、在审批与审计之下执行，并交付可验收的成果。
> 对标 WorkBuddy / DeepSeek Harness / Dify，但以**对话与任务为中心**，把专家、技能、连接器、知识库沉淀为组织资产。

- 一套系统覆盖：对话 · 任务 · 应用中心 · 专家 · 技能 · 连接器（MCP）· 知识库 · 治理
- 单镜像可部署，默认零依赖（PGlite）；生产切 PostgreSQL + 独立 Worker
- 多模型网关：OpenAI 兼容（DeepSeek / Qwen / Moonshot / OpenRouter / vLLM）、Anthropic 原生、Ollama 原生（含上下文与思考控制）
- 深度投研：Atlas 首席策略官支持 A/H/美股个股、指数、大盘与跨市场；实时行情、量价、当日趋势、结构化基本面、估值情景、证据检索与可下载报告
- 企业治理：多租户、RBAC、逐动作审批、全量审计、配额与成本、API Key、健康与指标

详细设计见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)，运维手册见 [`docs/OPERATIONS.md`](docs/OPERATIONS.md)，公开 API 见 [`docs/API.md`](docs/API.md)。

---

## 快速开始（3 分钟）

要求：Node.js ≥ 22（推荐 22 LTS / 23），npm ≥ 10。

```bash
npm install
cp .env.example .env
npm run setup     # 建表 + 写入演示组织、专家、技能包、应用、知识库与 MCP 连接器
npm run dev       # http://localhost:3100
```

> 端口使用 **3100**，避免与常见本地服务（如 Grafana 的 3000）冲突。
> `npm run setup` 请在应用未运行时执行：内置 PGlite 是单进程数据库。
> 从旧版本升级时，执行 `npm run db:migrate && npm run db:backfill && npm run skills:check && npm run db:seed-skills && npm run db:seed-stock-expert` 补齐技能包、内置技能库、Atlas 股票专家与默认应用。`db:seed-skills -- --force` 会覆盖同名技能包文件，请谨慎使用。

演示账号：

```
邮箱：admin@cuter.ai
密码：Cuter2026
```

未配置任何模型接口时，平台使用内置**演示模型**，可完整体验流式输出、推理展示、知识检索、任务规划、交付物与审批链路。添加真实供应商后自动切换。

### 配置真实模型

进入「设置 → 模型供应商 → 添加供应商」：

| 供应商 | Base URL | 模型示例 |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| DeepSeek | `https://api.deepseek.com` | `deepseek-chat` |
| Anthropic | `https://api.anthropic.com` | `claude-sonnet-4-5` |
| 通义千问（兼容模式） | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |
| 本地 Ollama | `http://127.0.0.1:11434`（协议选 Ollama 原生） | `qwen3.6:35b-a3b-q8_0` |

保存后点击「测试」拉取在线模型列表，可一键导入。API Key 以 AES-256-GCM 加密存储，前端只回显掩码。

---

## 产品能力

### 对话工作台

- **专家与技能都是可选项**：对话框的专家下拉里可以选「仅对话」——不选择任何专家，只和模型对话，不加载任何专家技能；技能选择器里可以选「不使用」。新对话默认使用组织在「设置」里指定的默认专家，没有设置默认专家时不使用任何专家
- **思考过程开关**：对话框的模式按钮旁有「思考过程」开关（默认关闭，按会话保存）。打开后模型先输出思考过程、再输出最终答案：生成过程中思考过程展开并实时滚动，答案开始后自动收起，可再点开查看。Ollama 走原生 `think` 参数；OpenAI 兼容服务会附带常见的开启思考参数（`enable_thinking`、`chat_template_kwargs`），服务不识别时自动去掉参数重试。定时任务与对外 API 调用不输出思考过程
流式输出、推理过程折叠、实时生成状态与计时、滑动窗口 + 旧对话摘要 + 证据检索、截断提示、技能状态（已加载 / 已使用）、工具调用卡片、引用溯源、可拖拽交付物侧栏（Markdown 预览 / PDF 导出）、附件（图片 / PDF / DOCX / 文本）、停止生成、审批后恢复、失效审批自动对账、批量会话管理、成本用量展示。同一会话保留多轮上下文，并提供 Dark / Light 主题。

- **问答**：只读工具，不写文件、不执行技能脚本，适合事实问答与检索。
- **规划**：只输出执行计划，不调用工具；确认后手动切换到执行。
- **执行**：可写工作区、调用任务/MCP/技能脚本，敏感动作逐次审批，适合交付材料。
- 通用新对话默认「问答」；从专家或应用进入时使用专家的默认模式。问股票时如果自动加载了需要执行脚本的技能，服务端会把问答升级为执行，并通过 SSE `meta.mode` 同步界面。
- **生成不随页面卸载中断**：切换到任务/技能等模块后，服务端继续生成；返回会话自动追平最新文本、工具、技能与交付物。只有点击「停止」才会中断。
- 左侧会话历史支持批量管理：`进行中 / 已归档` 切换、全选、搜索、批量归档/恢复/删除；执行中/等待审批的会话用柔和青色/琥珀色标记，管理弹窗内可直接强制结束。
- 对话框底部可直接选择**专家**和**技能**：默认跟随专家绑定；手动选择最多 3 个技能会覆盖默认，按会话持久化。技能状态区分「已加载」（已注入上下文）和「已使用」（本轮调用了技能文件/脚本）。任务创建弹窗同样支持专家与技能选择。
- 选择需要脚本能力的数据型技能（如股票分析）时，会自动从问答/规划切换到执行模式，避免出现“未知工具”。

### 任务中心
把复杂目标转后台任务：自动生成 3-7 步计划、逐步推进、实时进度、事件时间线、交付物、等待审批、取消 / 重试、标准 5 段 cron 定时执行。可把任一轮对话一键转任务。

### 专家
用户视角的「数字同事」：在专家画廊找到合适的，一键 **召唤** 进入对话；专家绑定的技能自动加载，无需安装。专家的人格、模型、工具策略、技能与连接器绑定由 **AI 中台「能力工坊」** 配置并发布，工作台内不展示也不可编辑（详情页只显示介绍、绑定的技能与连接器）。运行时仍是人格 + 模型 + 技能 + 知识库 + 连接器 + 工具策略的组合，支持多专家委派（最多两级）与调用统计。

### 技能（标准技能包）
- **用户视角 = 技能市场**：浏览 → **安装** → 在对话框底部「选择技能」里使用；也可以 **上传自己的技能包（zip）**。SKILL.md、references / scripts / assets、版本与校验等技术细节不出现在界面里，由 **AI 中台「能力工坊」** 维护并通过发布 API 推送到工作台（带「AI 中台」标识，工作台内只读）。
- **严格遵循 Agent Skills 开放标准**：`SKILL.md` 顶层只允许 `name / description / license / compatibility / metadata / allowed-tools`；`name` 为小写字母 / 数字 / 连字符（≤64）且**必须等于目录名**；`description` ≤ 1024；`metadata` 为 `string → string`（显示名 `display-name`、分类、版本都放这里）。zip 根目录（或唯一子目录，目录名 = name）含 `SKILL.md`，可带 `references/`、`scripts/`、`assets/`（允许嵌套）。上传与发布都按此校验，不合规直接拒绝。内置包由 `npm run db:seed-skills` 写入数据库发布快照并标记为预装，运行时不直接读磁盘。
- **可用性规则**：对话选择器只列出「已安装 / 预装 / 自己上传 / 当前专家绑定」的技能；中台发布的技能默认需要用户安装，发布时可指定「全员预装」。
- **内置 10 个完整技能包**（每个都含 references/scripts/assets）：周报生成器、数据分析与洞察、竞品研究、会议纪要与行动项、客服工单分级与回复、深度调研方法论、结构化写作规范、RFP 投标响应、股票深度分析与预测、每日股价趋势分析。
- **Atlas 首席策略官**：预置股票专家，绑定股票深度分析、每日股价趋势、深度研究、数据分析四个技能；通用助手也绑定股票深度技能，股票问题会自动加载并切换到执行。覆盖 A/H/美股个股、指数、大盘、风格轮动、当日开盘/盘中趋势、估值与概率化情景。
- 股票技能内置 `fetch_market_data.py`、`live_market_scan.py`、`screen_stocks.py`、`market_overview.py`、`fetch_fundamentals.py`：实时行情、量价诊断、A 股 8 期基本面、A/H/US 主力/散户资金流、龙头观察池筛选、A/H/US 指数温度计；不依赖付费行情 API。每日趋势技能另含 `daily_trend_scan.py`，输出盘前/盘中的缺口、枢轴、R1/R2/S1/S2、ATR、量比与条件式情景。
- **深度投研工作流**：问“今天/开盘/盘中/未来1-5日怎么走”优先走 `daily_trend_scan`；长期个股深研走 `live_market_scan`；大盘走 `market_overview`；多标的先 `screen_stocks` 生成候选池，再对最多 3 只做量价与基本面核验；证据不足时标注“未获取/需核验”，不把网页抓取结果当财务事实。
- 股票技能按“当前用户消息”解析标的：支持代码或中文名称，中文名称通过公开搜索接口解析为代码，不把示例代码写死；港股/美股无结构化财务时明确标注缺口，禁止编造财务数字。
- **上下文与证据**：最近对话走滑动窗口，滑出窗口的旧对话生成抽取式摘要；完整历史与工具结果保存在消息/交付物中，通过 `history_search`、`evidence_search`、`evidence_read` 按需取回，避免 32k 上下文被旧报告或巨型工具结果挤爆。
- **报告质量契约**：深度报告要求数据质量、结论卡片、行情与量价、生意/行业、护城河、财务、估值、情景、催化剂/风险、技术面、反方观点与来源；完整正文写入 Markdown 交付物，聊天保留核心摘要。
- **PDF 导出**：打开 Markdown 交付物后点击 `PDF`，系统会把当前渲染结果克隆到独立打印文档，按 A4 排版并打开浏览器打印预览；选择“另存为 PDF”即可保存。支持表头重复、表格/代码块避免跨页、浅色主题，PDF 与阅读区版式一致。
- **渐进式加载**：按用户问题匹配 1-3 个技能加载完整 SKILL.md，其余只注入目录；参考文件通过 `skill_read_file` 按需读取，最多读取 4 个不同文件，避免上下文膨胀。
- **脚本执行**：`run_skill_script` 在隔离目录运行，支持 `inputPath` / `inputText`，自动复制脚本参数中引用的工作区文件；超时保护、强制人工审批，`SKILL_ALLOW_SCRIPTS=false` 可关闭。
- **发布与版本**：技能包校验后生成不可变快照，专家按版本绑定（专家发布即冻结）；中台每次发布为同一技能新增版本快照，用户的安装关系保留。HTTP 工具声明保留在 manifest 中。
- **对外发布 API**：`PUT /api/v1/catalog/skills|experts|connectors/{ref}`（API Key，write）供 AI 中台幂等发布（技能支持 `type: http` 的 HTTP 工具型技能）；`GET /api/v1/catalog/manifest` 回传安装数、召唤次数与状态；`GET /inventory` + `/assets/*` + `POST /link` 供中台做存量迁移（把工作台已有的技能 / 专家 / 连接器导入中台并建立关联）。详见 `docs/API.md` 与 `docs/ARCHITECTURE.md` §6.4（两边数据存哪、怎么交互）。

### 应用中心
统一纳管内部专家应用与外部 AI 工具：内部应用绑定专家，点击直接进入带应用标识的对话；外部应用登记 http(s) 地址后一键新开。支持分类、搜索、最近使用、启停与审计，是工作台的超级入口。默认应用包含 **Atlas 股票研究**、深度研究、文档工作室、数据分析、日常助手。

### 连接器（MCP）
用户视角只做一件事：**连接**——填写发布方要求的凭据（如个人令牌，加密保存、不回显），即可在专家里使用；传输方式、命令、地址由 AI 中台维护并在发布时下发，用户界面不出现。管理员仍可在「高级管理」里登记本地连接器（stdio / Streamable HTTP / SSE：登记 → 测试 → 拉取工具清单 → 绑定专家），`MCP_ALLOW_STDIO=false` 可关闭本地进程。工具级审计。

### 知识库
上传 PDF / DOCX / TXT / MD / CSV / JSON / HTML，自动解析、分块、嵌入。混合检索（向量余弦 + 词法覆盖），中文无需分词器；回答自动标注来源。支持召回测试与远程 Embedding。

### 企业治理
组织隔离、成员与邀请、四类角色、月度 token 配额、成本看板、审计日志、组织级 API Key、Prometheus 指标、健康检查。

---

## 架构一览

```
Next.js 15 (App Router / RSC / SSE)
 ├─ 领域模块：Threads / Experts / Skill Packages / Connectors / Knowledge / Tasks / Apps
 ├─ Agent Runtime：可替换 Loop · 工具注册 · 审批挂起/恢复 · 文件沙箱 · 子专家委派
 ├─ LLM Gateway：OpenAI 兼容 + Anthropic + Ollama 原生 + 演示模型
 ├─ RAG：解析 → 分块 → 嵌入 → 混合检索
 ├─ MCP Manager：三种传输 · 工具缓存 · 加密凭据
 └─ Kernel：RBAC · 审计 · 用量 · 加密 · SSRF 防护
PostgreSQL / PGlite（同一套 Drizzle schema 与迁移）
```

**为什么是模块化单体？** 一边界清晰、事务一致、部署简单；当任务并发或嵌入吞吐成为瓶颈时，可按 `docs/ARCHITECTURE.md` 的演进路径拆出 Worker / Gateway。

---

## 目录结构

```
skills/                   # 内置技能源文件（SKILL.md + references/scripts/assets）
src/
  app/                    # 页面与 API（App Router）
    (app)/chat|apps|tasks|experts|skills|connectors|knowledge|settings
    api/                  # 内部 API + 公开 v1
  components/             # 设计系统与业务组件
  server/
    agent/                # Runtime、工具、审批、上下文
    llm/                  # 多模型网关、流式解析、嵌入
    rag/                  # 解析、分块、检索
    mcp/                  # MCP 客户端管理
    tasks/                # Runner、调度器、cron、事件
    db/                   # Schema、连接、迁移
    auth/ security/ usage/
drizzle/                  # SQL 迁移
deploy/                   # 生产 Compose 与 K8s
docs/                     # 架构、运维、API
services/quant/            # 可选 Python 量化/指标/回测服务
scripts/                  # 迁移、种子、示例 MCP、协议测试
tests/                    # 单元测试
```

---

## 无 Key 联网搜索

没有稳定、免费、无需注册的通用搜索 API。当前支持三种方式：

```text
Tavily（可选，有免费额度，需要 Key）
SearXNG（推荐；自建，无需 Key）
Bing HTML 公共页面（无需 Key，best effort，当前环境下可返回结果）
DuckDuckGo 公共页面（无需 Key，best effort，可能被限流/网络限制）
```

推荐生产使用自建 SearXNG：

```bash
SEARXNG_SECRET=$(openssl rand -hex 32) \
docker compose \
  -f deploy/docker-compose.prod.yml \
  -f deploy/docker-compose.search.yml \
  up -d --build
```

无 SearXNG 时默认走 Bing HTML 公共页面；DuckDuckGo 作为最后回退。SearXNG 默认启用百度、必应、搜狗引擎；Web/Worker 使用 `SEARXNG_URL=http://searxng:8080`，并关闭 DuckDuckGo 回退。搜索页端口默认只绑定 `127.0.0.1:8080`；健康检查见 `GET /api/health/search`。结果在进程内缓存 5 分钟（`WEB_SEARCH_CACHE_TTL_MS`）。

## 部署

### 单机 / 私有化
```bash
APP_SECRET=$(openssl rand -hex 32) docker compose up -d --build
# http://localhost:3100
```
数据持久化在 `cuter_data` 卷，内置 PGlite，无需外部数据库。容器内不预置演示账号：首次访问点击「创建组织」即可，平台会自动生成默认专家与技能。若需要演示账号、示例知识库与工单连接器，先在本地运行 `npm run setup`（或进入容器执行等价脚本）再构建数据卷。

### 生产集群（PostgreSQL + Web + Worker）
```bash
APP_SECRET=$(openssl rand -hex 32) docker compose -f deploy/docker-compose.prod.yml -f deploy/docker-compose.s3.yml up -d --build
```
包含一次性迁移 Job、Web 与独立 Worker，可水平扩展。S3 overlay 会额外启动 MinIO，并把交付物/聊天附件切换到 S3 兼容存储；K8s 参考清单见 `deploy/k8s.yaml`。使用外部 S3 时不要启动 MinIO，直接注入 `S3_*` 环境变量即可。

量化/指标/回测可单独启动可选的 Python 服务：

```bash
cd services/quant
pip install -r requirements-dev.txt
uvicorn app.main:app --host 0.0.0.0 --port 8100
```

或使用 `deploy/docker-compose.quant.yml` 叠加到生产 compose。

### 构建产物
```bash
npm run build
npm run production:check   # 生产环境变量/拓扑预检
node .next/standalone/server.js   # 需先复制 .next/static、drizzle 与 skills
```

---

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `APP_SECRET` | 自动生成 | 会话与密钥加密根密钥；**生产必须显式配置** |
| `DATABASE_URL` | 空 | 留空使用 PGlite；生产填 PostgreSQL |
| `DATA_DIR` | `./.data` | PGlite、Agent workspace、知识库原始文件；本地对象存储回退目录 |
| `APP_URL` | `http://localhost:3100` | 邀请链接与绝对地址 |
| `DEMO_MODE` | 开发 `true` / 生产 `false` | 无供应商时使用内置模拟模型，并允许无邀请码注册 |
| `OLLAMA_NUM_CTX` | `32768` | 本地 Ollama 上下文窗口；股票深研建议不低于 32k |
| `OLLAMA_THINK` | `false` | 本地 Ollama 是否输出思考过程的**默认值**；用户在对话框点「思考过程」开关时按会话覆盖并保存 |
| `OLLAMA_KEEP_ALIVE` | `30m` | 模型驻留时间 |
| `OLLAMA_IDLE_TIMEOUT_MS` | `180000` | 连续无输出多久中断，避免界面无限等待 |
| `MCP_ALLOW_STDIO` | 开发 `true` / 生产 `false` | 是否允许在服务器上启动本地进程作为 MCP 连接器（等同于允许管理员执行任意命令） |
| `SKILL_ALLOW_SCRIPTS` | 开发 `true` / 生产 `false` | 是否执行技能包里的脚本（与服务平台同权限，目前没有容器级沙箱） |
| `SIGNUP_ENABLED` | `false` | 是否允许无邀请码注册并自建组织；生产默认关闭 |
| `TRUST_PROXY` | `false` | 部署在可信反向代理之后时设为 `true`，按 IP 的限流才生效 |
| `MCP_PRIVATE_HOSTS` | 空 | 允许 MCP 连接器指向的内网主机，逗号分隔，例如 `mcp.corp.local,10.0.0.8` |
| `ADMIN_PASSWORD` | 空 | 首次 `npm run db:seed` 时管理员账号的初始口令；留空则随机生成并打印一次 |
| `INPROCESS_WORKER` | `true` | 进程内任务执行器；多副本部署时关闭 |
| `TASK_CONCURRENCY` | `2` | 单进程任务并发 |
| `MIGRATE_ON_BOOT` | `true` | 启动时自动迁移 |
| `TAVILY_API_KEY` | 空 | 启用受控联网搜索；未配置时股票研究隐藏该工具 |
| `S3_BUCKET` | 空 | 设置后启用 S3/MinIO 对象存储，用于交付物与聊天附件 |
| `S3_REGION` | `us-east-1` | S3 区域 |
| `S3_ENDPOINT` | 空 | MinIO/兼容 S3 的 endpoint，例如 `http://minio:9000` |
| `S3_ACCESS_KEY_ID` | 空 | S3 access key；生产建议由 Secrets Manager 注入 |
| `S3_SECRET_ACCESS_KEY` | 空 | S3 secret key；生产建议由 Secrets Manager 注入 |
| `S3_FORCE_PATH_STYLE` | `true` | MinIO 需要 path-style；AWS S3 可设为 false |
| `SEARXNG_URL` | 空 | 自建 SearXNG 地址，例如 `http://searxng:8080`；无需 API Key |
| `SEARXNG_SECRET` | 空 | SearXNG 实例密钥；由 compose 注入，不要提交 |
| `WEB_SEARCH_CACHE_TTL_MS` | `300000` | 搜索结果进程内缓存 TTL |
| `WEB_SEARCH_FALLBACK` | `true` | 无 Tavily/SearXNG 时是否允许 DuckDuckGo 公共页面回退 |
| `SKILLS_DIR` | `./skills` | 内置技能源目录；standalone/Docker 已显式复制 |
| `TOOL_ALLOWED_HOSTS` | 空 | 工具出口域名白名单（允许内网时显式列出） |

---

## 演示路径（建议依次体验）

1. **对话与 PDF**：新建对话 → 输入「帮我写一份 Q4 增长复盘报告」→ 查看流式输出与工具卡片 → 打开右侧交付物预览 → 点 `PDF`，在打印预览中选择「另存为 PDF」。
2. **审批**：切换到「文档工程师」专家 → 再发一次文档需求 → 审批卡出现 → 批准后继续执行。
3. **知识库**：切换到「深度研究员」→ 问「差旅住宿标准和报销时效是什么？」→ 查看引用来源；在知识库详情页试召回。
4. **深度投研**：切换到「Atlas 首席策略官」→ 问「分析当前 A 股大盘和风格」「马上开盘，智谱 02513 今天怎么走」或「深度分析小米集团-W」→ 查看跨市场指数、当日关键位、量价诊断、证据检索与交付物。
5. **任务**：任务中心 → 新建任务并开启定时 → 查看计划、进度、事件与交付物。
6. **连接器**：连接器 → 测试「示例工单系统」→ 对「数据分析师」说「查一下未关闭工单」→ 审批后查看 MCP 实时结果。
7. **治理**：设置 → 用量 / 审计 / 成员 / API Key。

---

## 公开 API

创建 API Key（设置 → API 密钥）后：

```bash
# 列出专家
curl http://localhost:3100/api/v1/experts \
  -H "Authorization: Bearer cw_xxx"

# 知识检索
curl -X POST http://localhost:3100/api/v1/knowledge/<kbId>/search \
  -H "Authorization: Bearer cw_xxx" -H 'content-type: application/json' \
  -d '{"query":"差旅标准","topK":5}'

# 运行专家（非流式，返回最终结果与交付物）
curl -X POST http://localhost:3100/api/v1/experts/<expertId>/run \
  -H "Authorization: Bearer cw_xxx" -H 'content-type: application/json' \
  -d '{"input":"写一份客户支持周报","mode":"agent"}'
```

登录态下还可使用会话管理接口：

```bash
# 批量归档 / 恢复 / 删除
curl -X POST http://localhost:3100/api/threads/batch \
  -H 'content-type: application/json' \
  -d '{"ids":["thr_xxx"],"action":"archive"}'

# 强制结束正在执行或等待审批的会话
curl -X POST http://localhost:3100/api/threads/<threadId>/stop

# 获取消息快照（含审批对账后的 parts）
curl http://localhost:3100/api/threads/<threadId>/messages
```

完整说明见 [`docs/API.md`](docs/API.md)。

---

## 质量与安全

```bash
scripts/ci.sh       # 本地一键：类型检查 → 单元测试 → 生产构建（与 CI 相同）
npm run typecheck   # TypeScript 严格模式
npm test            # Vitest：cron / 分块 / 计算器 / 参数校验 / SSRF / 沙箱 / RBAC / 加密 / zip 防炸弹
npm run build       # 生产构建
```

推送到 GitHub 时 `.github/workflows/ci.yml` 自动执行同样的检查。页面渲染异常由 `app/error.tsx`（路由级）和 `app/global-error.tsx`（根布局级）兜底，显示可重试的提示而不是白屏。

- 密码 scrypt 加盐；会话令牌仅存哈希；Cookie HttpOnly + SameSite=Lax + Origin 校验
- 所有业务表强制 `org_id` 隔离；RBAC 四级角色
- **危险能力默认关闭**：`next dev` 下保持开启便于联调；生产构建默认关闭开放注册、stdio 连接器、技能脚本执行，需要时用环境变量显式打开
- **资源归属**：会话下的附件、交付物、审批和任务按发起人隔离，普通成员只能访问自己的；组织管理员可见全部
- **审批**：只有发起人或组织管理员能审批；含脚本的技能包只允许管理员上传；HTTP 工具模板不能引用服务器环境变量
- **技能与连接器的技术接口**（创建、文件读写、试跑、连接器详情）仅管理员可用；普通成员只看到技能市场、专家画廊和连接流程
- **登录**：账号不存在时也执行等价的口令运算，无法用响应时间枚举邮箱；组织始终至少保留一个所有者
- 工具出口 SSRF 防护（私网/回环/元数据地址拦截，重定向逐跳校验）
- 文件沙箱：路径穿越与绝对路径拦截、realpath 复核
- 提示注入：外部内容包裹为 `untrusted_data`，工具策略独立于模型输出
- 审批对账：消息已结束、审批已处理或审批记录不存在时，残留的 `pending_approval` 工具会自动收敛，避免切换会话出现幽灵审批卡片
- 循环保护：相同工具和参数重复调用会去重、提示并强制收口；重复参考文件和重复文本有独立保护
- 股票研究数据纪律：默认禁用 `read_url` / `http_request` 抓取财经网页；联网搜索受 `TAVILY_API_KEY` 控制，财务数字只使用结构化脚本
- 上下文安全：最近对话滑动窗口 + 旧对话抽取式摘要 + `history_search` / `evidence_search` / `evidence_read` 按需检索完整原文
- 审计：登录、资产变更、密钥、审批、危险工具调用全量落库

---

## 已知边界（v1）

- PGlite 仅支持单进程；多副本请使用 PostgreSQL。
- 交付物与聊天附件支持本地共享卷和 S3/MinIO；Agent workspace 仍需要共享卷（NFS/CephFS）或后续 workspace 对象存储适配。
- 未内置 OIDC/SAML 与行级权限；私有化可先在网关层接入 SSO。
- 向量检索为应用层混合检索，超大数据集建议迁移 pgvector（接口已隔离）。
- 代码执行沙箱、DOCX/PPTX 原生导出在后续版本提供；Markdown 的 PDF 导出使用浏览器打印预览，需要允许弹出窗口并由用户选择“另存为 PDF”，服务端不生成 PDF 文件。
- 本地 Ollama 默认 32k 上下文；长对话通过滑动窗口、摘要和外部证据检索保持局部记忆。超长历史无法全部同时驻留模型窗口，智能体需要主动调用检索工具。
- 股票行情来自公开接口，可能存在延迟或口径差异；港股/美股没有完整结构化财务数据时会明确标注“未获取”，不构成投资建议。
- 输出质量取决于数据源、模型能力和网络状况；报告中的概率化情景不是收益承诺。

---

## License

MIT（见 `LICENSE`）。
