import fs from 'node:fs';
import path from 'node:path';

function bool(v: string | undefined, fallback = false): boolean {
  if (v == null || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

const root = process.cwd();
export const DATA_DIR = path.resolve(root, process.env.DATA_DIR || '.data');
export const APP_URL = process.env.APP_URL || 'http://localhost:3100';
export const IS_PROD = process.env.NODE_ENV === 'production';

let cachedSecret: string | null = null;

/**
 * 应用根密钥。生产必须通过环境变量注入；单机部署若缺失则在数据目录生成并持久化，
 * 以保证重启后已加密的凭据仍可解密。
 */
export function appSecret(): string {
  if (cachedSecret) return cachedSecret;
  const fromEnv = process.env.APP_SECRET;
  if (fromEnv && fromEnv.length >= 16) {
    cachedSecret = fromEnv;
    return cachedSecret;
  }
  if (IS_PROD && process.env.ALLOW_EPHEMERAL_SECRET !== 'true') {
    throw new Error('APP_SECRET is required in production (>=16 chars)');
  }
  const file = path.join(DATA_DIR, '.app-secret');
  try {
    if (fs.existsSync(file)) {
      cachedSecret = fs.readFileSync(file, 'utf8').trim();
      return cachedSecret;
    }
  } catch {
    /* ignore */
  }
  const generated = crypto.randomUUID() + crypto.randomUUID();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(file, generated, { mode: 0o600 });
  console.warn('[cuter] APP_SECRET 未配置，已在数据目录生成临时密钥（生产请显式配置）');
  cachedSecret = generated;
  return cachedSecret;
}

export const env = {
  APP_URL,
  IS_PROD,
  // 危险能力的默认值：开发（next dev）保持开启以便本地联调；生产构建默认全部关闭，需要时用环境变量显式打开。
  //   DEMO_MODE          开放注册、未配置模型时使用内置模拟模型
  //   MCP_ALLOW_STDIO    允许在服务器上启动本地进程作为 MCP 连接器（等同于允许执行任意命令）
  //   SKILL_ALLOW_SCRIPTS 允许执行技能包里的脚本（与主进程同权限，目前没有容器级沙箱）
  DEMO_MODE: bool(process.env.DEMO_MODE, !IS_PROD),
  MCP_ALLOW_STDIO: bool(process.env.MCP_ALLOW_STDIO, !IS_PROD),
  SKILL_ALLOW_SCRIPTS: bool(process.env.SKILL_ALLOW_SCRIPTS, !IS_PROD),
  // 是否允许无邀请码注册（自建组织并成为 owner）；生产默认关闭
  SIGNUP_ENABLED: bool(process.env.SIGNUP_ENABLED, false),
  // 是否部署在可信反向代理之后（决定能否信任 X-Forwarded-For / X-Real-IP）
  TRUST_PROXY: bool(process.env.TRUST_PROXY, false),
  // 允许 MCP 连接器指向的内网主机（逗号分隔，精确匹配），留空则一律拦截私网地址
  MCP_PRIVATE_HOSTS: (process.env.MCP_PRIVATE_HOSTS || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
  INPROCESS_WORKER: bool(process.env.INPROCESS_WORKER, true),
  TASK_CONCURRENCY: Math.max(1, Number(process.env.TASK_CONCURRENCY || 2)),
  MIGRATE_ON_BOOT: bool(process.env.MIGRATE_ON_BOOT, true),
  TAVILY_API_KEY: process.env.TAVILY_API_KEY || '',
  SEARXNG_URL: (process.env.SEARXNG_URL || '').replace(/\/+$/, ''),
  WEB_SEARCH_FALLBACK: bool(process.env.WEB_SEARCH_FALLBACK, true),
  WEB_SEARCH_CACHE_TTL_MS: Math.max(0, Number(process.env.WEB_SEARCH_CACHE_TTL_MS || 300_000)),
  TOOL_ALLOWED_HOSTS: (process.env.TOOL_ALLOWED_HOSTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  DATABASE_URL: process.env.DATABASE_URL || '',
  // 对象存储：设置 S3_BUCKET 即启用 S3/MinIO；否则使用 DATA_DIR 本地卷。
  S3_BUCKET: process.env.S3_BUCKET || '',
  S3_REGION: process.env.S3_REGION || 'us-east-1',
  S3_ENDPOINT: process.env.S3_ENDPOINT || '',
  S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID || '',
  S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY || '',
  S3_FORCE_PATH_STYLE: bool(process.env.S3_FORCE_PATH_STYLE, true),
};

export const VERSION = '1.0.0';
