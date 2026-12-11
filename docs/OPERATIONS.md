# Cuter 工作台 · 运维手册

> 以当前代码为准：环境变量见 `src/server/env.ts` 与各消费点，脚本见 `package.json` 与 `scripts/`。

## 1. 环境变量

### 1.1 核心

| 变量 | 默认（dev） | 默认（prod） | 说明 |
|---|---|---|---|
| `NODE_ENV` | development | production | 决定下表各安全开关的默认值 |
| `PORT` | 3100 | 3100 | 监听端口（`next start -p 3100`） |
| `APP_URL` | `http://localhost:3100` | 必填 | 对外地址：同源校验、Cookie Secure、邀请链接 |
| `APP_SECRET` | 未配置时自动生成并落盘 | **必填**（≥16 字符，否则拒绝启动） | 根密钥：派生加密密钥（供应商密钥、MCP 凭据） |
| `ALLOW_EPHEMERAL_SECRET` | — | `false` | 单机部署豁免 `APP_SECRET`（密钥落 `DATA_DIR/.app-secret`，谨慎使用） |
| `DATA_DIR` | `./.data` | 必须持久化卷 | 数据根目录：`pg/`、`uploads/`、`workspaces/`、`skill-runs/` |
| `DATABASE_URL` | 空（用 PGlite） | 外部 PostgreSQL | 设置即切换外部库 |
| `PG_POOL_MAX` | `10` | `10` | 外部 PostgreSQL 连接池上限 |
| `MIGRATE_ON_BOOT` | `true` | `true` | 启动时自动执行 Drizzle 迁移 |
| `INPROCESS_WORKER` | `true` | `true` | 任务 worker 随应用内嵌；`false` 时用 `npm run worker` 独立进程 |
| `TASK_CONCURRENCY` | `2` | `2` | 任务并发数（≥1） |
| `SKILLS_DIR` | `skills/` | `skills/` | 内置技能库目录（新组织种子来源） |

### 1.2 安全开关（开发默认开、生产默认关，必须显式决策）

| 变量 | dev 默认 | prod 默认 | 说明 |
|---|---|---|---|
| `DEMO_MODE` | `true` | `false` | 开放注册体验、未配置模型时用内置模拟模型 |
| `SIGNUP_ENABLED` | `false` | `false` | 无邀请码注册（自建组织并成为 owner）；生产建议保持关闭 |
| `MCP_ALLOW_STDIO` | `true` | `false` | 允许 stdio 连接器 = 允许服务器启动本地进程（等同执行任意命令），生产非必要不开 |
| `SKILL_ALLOW_SCRIPTS` | `true` | `false` | 允许执行技能包脚本（与主进程同权限，无容器沙箱） |
| `TRUST_PROXY` | `false` | 按部署 | 部署在可信反向代理之后时设 `true`（影响限流取到的客户端 IP） |
| `COOKIE_SECURE` | 自动（https 时 Secure） | 自动 | 显式覆盖 Cookie Secure 行为 |
| `MCP_PRIVATE_HOSTS` | 空 | 空 | 允许 MCP 连接器指向的内网主机（逗号分隔精确匹配） |
| `TOOL_ALLOWED_HOSTS` | 空 | 空 | `read_url` 等外发工具的放行主机 |
| `ADMIN_PASSWORD` | — | — | 种子脚本创建管理员时的口令（`npm run db:seed`） |

### 1.3 搜索与联网

| 变量 | 默认 | 说明 |
|---|---|---|
| `TAVILY_API_KEY` | 空 | Tavily 搜索（首选） |
| `SEARXNG_URL` / `SEARXNG_SECRET` | 空 | 自建 SearXNG（`deploy/docker-compose.search.yml`） |
| `WEB_SEARCH_FALLBACK` | `true` | 无 Tavily/SearXNG 时降级到 Bing HTML / DuckDuckGo |
| `WEB_SEARCH_CACHE_TTL_MS` | `300000` | 搜索结果缓存时长 |

### 1.4 模型与对象存储

| 变量 | 默认 | 说明 |
|---|---|---|
| `OLLAMA_NUM_CTX` | `32768` | Ollama 上下文窗口 |
| `OLLAMA_THINK` | `false` | 部署级思考过程默认值（对话可覆盖） |
| `OLLAMA_KEEP_ALIVE` | `30m` | 模型驻留时间 |
| `OLLAMA_IDLE_TIMEOUT_MS` | `180000` | 空闲连接回收 |
| `S3_BUCKET` | 空 | 设置即启用 S3/MinIO（附件、产物、技能包入库对象存储） |
| `S3_REGION` | `us-east-1` | S3 区域 |
| `S3_ENDPOINT` | 空 | 自定义端点（MinIO 等） |
| `S3_ACCESS_KEY_ID` | 空 | 访问凭据 |
| `S3_SECRET_ACCESS_KEY` | 空 | 访问凭据 |
| `S3_FORCE_PATH_STYLE` | `true` | 路径风格寻址（MinIO 需要） |
| `METRICS_TOKEN` | 空 | 保护 `/api/metrics` |

## 2. 启动顺序与恢复

1. `ensureMigrations`（`MIGRATE_ON_BOOT`）：执行 Drizzle 迁移（PGlite 本地锁保证单实例执行）。
2. `recoverInterruptedMessages`：把上次进程中断时未完成的生成消息标记 `error`，错误文本「服务重启导致回答中断」随消息保存。
3. 调度器启动（进程内 tick + cron）；`INPROCESS_WORKER=true` 时任务 worker 一并启动。
4. 技能库按需种子（新组织从 `SKILLS_DIR` 导入内置技能）。

## 3. 部署形态

| 方式 | 说明 |
|---|---|
| 本地开发 | `npm run dev`（:3100），PGlite + 内置模拟模型即可跑通 |
| 生产（compose） | `deploy/docker-compose.prod.yml`：standalone 镜像 + 持久卷；可选叠加 `docker-compose.s3.yml`（MinIO）、`docker-compose.search.yml`（SearXNG）、`docker-compose.quant.yml`（行情服务） |
| Kubernetes | `deploy/k8s.yaml`（Deployment + Service + PVC） |
| Dockerfile | standalone 输出、非 root 用户、预置技能目录 |

反向代理注意：`/api/chat` 等为 SSE，需关闭响应缓冲；信任代理头时设置 `TRUST_PROXY=true`，否则限流会按代理 IP 计数。

## 4. 初始化与种子

```bash
npm run setup          # = db:migrate + db:seed
npm run db:seed-skills # 把 skills/ 目录重新灌入各组织技能库
npm run db:backfill    # 历史数据补齐包结构
npm run db:seed-stock-expert  # 股票示例专家
```

种子账号：`npm run db:seed` 创建管理员（口令用 `ADMIN_PASSWORD`，未设置则生成随机值并打印）。

## 5. 备份与恢复

- **PGlite/本地卷**：备份整个 `DATA_DIR`（含 `pg/`、`uploads/`、`workspaces/`、`skill-runs/`）；恢复 = 停机还原目录后启动。
- **外部 PostgreSQL**：常规 `pg_dump`；对象（S3/本地卷）单独备份。
- **密钥**：`APP_SECRET` 丢失将无法解密已存凭据（供应商密钥、MCP 凭据），必须与数据一同备份。

## 6. 健康与监控

| 端点 | 用途 |
|---|---|
| `GET /api/health` | 进程与数据库状态（供负载均衡探针） |
| `GET /api/health/search` | 联网搜索链路状态 |
| `GET /api/metrics` | Prometheus 指标（需 `METRICS_TOKEN`） |

日志输出到 stdout（Next.js 服务端日志），关键错误带 `[cuter]` 前缀；无内置告警通道，建议接外部采集。

## 7. 上线前检查

```bash
npm run production:check   # 配置完整性：APP_SECRET、存储、搜索、worker 模式等
npm run ci                 # typecheck + test + skills:check
```

清单：

- [ ] `APP_SECRET` 已配置（≥16 字符）且已纳入备份
- [ ] `DATA_DIR` 为持久卷（或已配置 `S3_BUCKET` + 外部 `DATABASE_URL`）
- [ ] 危险开关逐一决策：`DEMO_MODE=false`、`SIGNUP_ENABLED=false`、`MCP_ALLOW_STDIO`、`SKILL_ALLOW_SCRIPTS`
- [ ] 至少配置一个真实模型供应商并测试连通（`/api/providers/{id}/test`）
- [ ] 搜索链路可用（Tavily 或自建 SearXNG），或接受 `WEB_SEARCH_FALLBACK` 的降级质量
- [ ] 反向代理：SSE 不缓冲；`TRUST_PROXY` 与实际部署一致
- [ ] 备份策略覆盖 `DATA_DIR`（或库 + 对象存储）与 `APP_SECRET`

## 8. 脚本一览

| 命令 | 说明 |
|---|---|
| `npm run dev` / `build` / `start` | 开发 / 构建 / 启动（:3100） |
| `npm run worker` | 独立任务 worker（`INPROCESS_WORKER=false` 时使用） |
| `npm run typecheck` / `test` | 类型检查 / vitest |
| `npm run skills:check` | 校验 skills/ 目录内技能包合规 |
| `npm run production:check` | 生产配置完整性检查 |
| `npm run db:generate / db:migrate` | 生成 / 执行迁移 |
| `npm run ci` | 本地跑与 CI 相同的检查（`scripts/ci.sh`） |

CI（`.github/workflows/ci.yml`）：typecheck + test + skills:check。
