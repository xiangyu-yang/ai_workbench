/**
 * 能力发布 API：外部平台（AI 中台）把技能包 / 专家 / 连接器发布到工作台。
 *
 * 语义：按 `ref` 幂等 upsert。首次发布创建资产；再次发布替换内容并新增版本快照。
 * 发布进来的资产带 `source` 标记，在工作台内只读，修改必须回到发布方。
 * 鉴权由路由层完成（API Key，需要 write 权限）。
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/server/db/client';
import {
  connectorTools,
  connectors,
  expertConnectors,
  expertKnowledgeBases,
  expertSkills,
  experts,
  skillFiles,
  skillInstalls,
  skillVersions,
  skills,
  type AssetSource,
  type ConnectorUserField,
  type SkillFileKind,
  type SkillManifest,
  type SkillPackageFile,
} from '@/server/db/schema';
import { newId } from '@/server/ids';
import { ApiError } from '@/server/http';
import { audit } from '@/server/audit';
import { encryptSecret } from '@/server/security/crypto';
import { closeConnector, syncConnectorTools } from '@/server/mcp/manager';
import {
  MAX_FILE_BYTES,
  MAX_PACKAGE_BYTES,
  classifyPath,
  composeSkillMarkdown,
  mimeOf,
  normalizePackagePath,
  parseSkillMarkdown,
  toPackageFile,
  validateSkillPackage,
} from '@/server/skills/package';
import { buildSkillZip } from '@/server/skills/zip';

export type CatalogType = 'skills' | 'experts' | 'connectors';

const Ref = z.string().trim().min(3).max(200).regex(/^[A-Za-z0-9:._-]+$/, 'ref 只能包含字母、数字、:._-');

const File = z.object({
  path: z.string().min(1).max(160),
  content: z.string(),
  encoding: z.enum(['utf8', 'base64']).default('utf8'),
});

// HTTP 工具型技能：中台把「HTTP 工具」并入连接器后，发布到工作台落到这里（工作台里 HTTP 工具就是 http 类型的技能）
const HttpTool = z.object({
  name: z.string().trim().min(1).max(40).regex(/^[a-zA-Z0-9_-]+$/),
  description: z.string().trim().min(1).max(500),
  parameters: z.record(z.unknown()).default({}),
  request: z.object({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
    url: z.string().trim().min(1).max(1000),
    headers: z.record(z.string()).optional(),
    body: z.string().max(20_000).optional(),
  }),
  timeoutMs: z.number().int().min(1000).max(60_000).optional(),
});

export const PublishSkillBody = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(1024).default(''),
  category: z.string().max(40).default('通用'),
  icon: z.string().max(40).default('spark'),
  version: z.number().int().min(1).default(1),
  requiresExecution: z.boolean().default(false),
  preinstalled: z.boolean().default(false),
  type: z.enum(['instruction', 'http']).default('instruction'),
  /** HTTP 工具型技能的标准 name（slug）；缺省由第一个工具名推导 */
  slug: z.string().trim().max(64).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).optional(),
  tools: z.array(HttpTool).max(8).default([]),
  frontmatter: z.record(z.unknown()).optional(),
  instructions: z.string().max(200_000).optional(),
  files: z.array(File).max(200).default([]),
  publisher: z.string().max(80).optional(),
  assetId: z.union([z.string().max(64), z.number()]).optional(),
});

export const PublishExpertBody = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(600).default(''),
  icon: z.string().max(40).default('spark'),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#7c6cff'),
  category: z.string().max(40).default('通用'),
  systemPrompt: z.string().max(60_000).default(''),
  modelId: z.string().max(160).default(''),
  temperature: z.number().min(0).max(2).default(0.4),
  maxSteps: z.number().int().min(1).max(24).default(8),
  toolPolicy: z.enum(['never', 'dangerous', 'always']).default('dangerous'),
  defaultMode: z.enum(['ask', 'plan', 'agent']).default('agent'),
  visibility: z.enum(['private', 'team', 'public']).default('public'),
  skillRefs: z.array(Ref).max(24).default([]),
  connectorRefs: z.array(Ref).max(12).default([]),
  publisher: z.string().max(80).optional(),
  assetId: z.union([z.string().max(64), z.number()]).optional(),
});

const UserField = z.object({
  key: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_]+$/),
  label: z.string().trim().min(1).max(60),
  target: z.enum(['header', 'env']).default('header'),
  name: z.string().trim().min(1).max(80),
  secret: z.boolean().default(true),
  required: z.boolean().default(true),
  placeholder: z.string().max(120).optional(),
});

export const PublishConnectorBody = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).default(''),
  transport: z.enum(['stdio', 'http', 'sse']).default('http'),
  command: z.string().max(300).optional(),
  args: z.array(z.string().max(300)).max(30).optional(),
  env: z.record(z.string()).optional(),
  url: z.string().max(1000).optional(),
  headers: z.record(z.string()).optional(),
  userFields: z.array(UserField).max(10).default([]),
  publisher: z.string().max(80).optional(),
  assetId: z.union([z.string().max(64), z.number()]).optional(),
});

export type PublishSkillInput = z.infer<typeof PublishSkillBody>;
export type PublishExpertInput = z.infer<typeof PublishExpertBody>;
export type PublishConnectorInput = z.infer<typeof PublishConnectorBody>;

export const PLATFORM_NAME = 'AI 中台';

type Actor = { orgId: string; actorId: string | null };

function sourceOf(ref: string, input: { publisher?: string; assetId?: string | number }, platform?: string): AssetSource {
  return {
    platform: platform || PLATFORM_NAME,
    ref,
    assetId: input.assetId,
    publisher: input.publisher || null,
    publishedAt: new Date().toISOString(),
  };
}

/** 把发布方传来的文件清单转成工作台的包文件，并复用工作台的路径 / 大小 / 类型校验 */
function toPackageFiles(inputFiles: Array<z.infer<typeof File>>): SkillPackageFile[] {
  let total = 0;
  const files = inputFiles.map((file) => {
    const path = normalizePackagePath(file.path);
    const size = file.encoding === 'base64' ? Buffer.from(file.content, 'base64').length : Buffer.byteLength(file.content, 'utf8');
    total += size;
    if (size > MAX_FILE_BYTES) throw new ApiError(422, `${path} 超过单文件 2MB 限制`);
    return { path, kind: classifyPath(path), mime: mimeOf(path), size, encoding: file.encoding, content: file.content };
  });
  if (total > MAX_PACKAGE_BYTES) throw new ApiError(422, '技能包超过 10MB 限制');
  return files;
}

/* ─────────────────────────── 技能 ─────────────────────────── */

export async function upsertPublishedSkill(orgId: string, ref: string, raw: unknown, actor: Actor) {
  const input = PublishSkillBody.parse(raw);
  if (input.type === 'http' && !input.tools.length) throw new ApiError(422, 'HTTP 工具型技能至少需要一个工具定义');
  let files = toPackageFiles(input.files);
  if (input.type === 'http') {
    // HTTP 工具型技能：按标准补一个 SKILL.md（说明何时调用这些工具），工具定义放 manifest.tools
    const slug = input.slug || (input.tools[0]?.name || '').toLowerCase().replace(/_/g, '-');
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) throw new ApiError(422, 'HTTP 工具型技能需要一个合规的 name（小写字母、数字、连字符）');
    const entryMd = composeSkillMarkdown({
      name: slug,
      displayName: input.name,
      description: input.description || `${input.name} 工具`,
      body: `# ${input.name}\n\n## 何时使用\n\n需要调用以下外部接口时使用：\n${input.tools.map((tool) => `- ${tool.name}：${tool.description}`).join('\n')}\n`,
    });
    const size = Buffer.byteLength(entryMd, 'utf8');
    files = [{ path: 'SKILL.md', kind: 'skill', mime: 'text/markdown', size, encoding: 'utf8', content: entryMd }];
  }
  const entry = files.find((file) => file.path === 'SKILL.md');
  if (!entry || entry.encoding !== 'utf8') throw new ApiError(422, '技能包必须包含文本格式的 SKILL.md');
  const parsed = parseSkillMarkdown(entry.content);
  if (parsed.errors.length) throw new ApiError(422, `SKILL.md 校验失败：${parsed.errors.join('；')}`);
  const body = input.instructions || parsed.body;
  if (!body.trim()) throw new ApiError(422, 'SKILL.md 正文不能为空');

  const db = await getDb();
  const existing = await db
    .select()
    .from(skills)
    .where(and(eq(skills.orgId, orgId), sql`${skills.source}->>'ref' = ${ref}`))
    .limit(1);
  const prev = existing[0];
  const skillId = prev?.id || newId('skl');
  const version = (prev?.version || 0) + 1;
  const manifest: SkillManifest = {
    tools: input.tools as unknown as SkillManifest['tools'],
    entry: 'SKILL.md',
    fileCount: files.length,
    packageSize: files.reduce((sum, file) => sum + file.size, 0),
    frontmatter: { ...(input.frontmatter as SkillManifest['frontmatter']), ...parsed.frontmatter },
    requiresExecution: input.requiresExecution || input.type === 'http' || files.some((file) => file.kind === 'script'),
  };
  const source = sourceOf(ref, input);
  const validation = await validateSkillPackage(orgId, { name: input.name } as never, files);
  if (validation.errors.length) throw new ApiError(422, `技能包校验失败：${validation.errors.join('；')}`);

  if (prev) {
    await db.delete(skillFiles).where(and(eq(skillFiles.orgId, orgId), eq(skillFiles.skillId, skillId)));
    await db
      .update(skills)
      .set({
        name: input.name,
        description: input.description,
        icon: input.icon,
        category: input.category,
        instructions: body,
        manifest,
        status: 'published',
        visibility: 'public',
        preinstalled: input.preinstalled,
        source,
        version,
        type: input.type,
        createdBy: null,
        updatedAt: new Date(),
      })
      .where(eq(skills.id, skillId));
  } else {
    await db.insert(skills).values({
      id: skillId,
      orgId,
      name: input.name,
      description: input.description,
      type: input.type,
      icon: input.icon,
      category: input.category,
      instructions: body,
      manifest,
      status: 'published',
      visibility: 'public',
      preinstalled: input.preinstalled,
      source,
      version: 1,
      createdBy: null,
    });
  }
  await db.insert(skillFiles).values(
    files.map((file) => ({
      id: newId('skf'),
      orgId,
      skillId,
      path: file.path,
      kind: file.kind as SkillFileKind,
      mime: file.mime,
      size: file.size,
      encoding: file.encoding,
      content: file.content,
    })),
  );
  await db.insert(skillVersions).values({
    id: newId('skv'),
    orgId,
    skillId,
    version,
    snapshot: { name: input.name, description: input.description, type: input.type, instructions: body, manifest, entry: 'SKILL.md', files, publishedAt: source.publishedAt },
    createdBy: actor.actorId,
  });
  await audit({ orgId, actorId: actor.actorId }, prev ? 'catalog.skill.update' : 'catalog.skill.publish', { type: 'skill', id: skillId }, { ref, version, files: files.length });
  return { id: skillId, ref, version, name: input.name, status: 'published', created: !prev };
}

/* ─────────────────────────── 专家 ─────────────────────────── */

async function resolveSkillRefs(orgId: string, refs: string[]) {
  if (!refs.length) return [];
  const db = await getDb();
  const rows = await db
    .select({ id: skills.id, version: skills.version, source: skills.source, name: skills.name })
    .from(skills)
    .where(and(eq(skills.orgId, orgId), inArray(sql`${skills.source}->>'ref'`, refs)));
  const byRef = new Map(rows.map((row) => [row.source?.ref, row]));
  const missing = refs.filter((ref) => !byRef.has(ref));
  if (missing.length) throw new ApiError(422, `技能尚未发布到工作台：${missing.join(', ')}`);
  return refs.map((ref) => byRef.get(ref)!);
}

async function resolveConnectorRefs(orgId: string, refs: string[]) {
  if (!refs.length) return [];
  const db = await getDb();
  const rows = await db
    .select({ id: connectors.id, source: connectors.source })
    .from(connectors)
    .where(and(eq(connectors.orgId, orgId), inArray(sql`${connectors.source}->>'ref'`, refs)));
  const byRef = new Map(rows.map((row) => [row.source?.ref, row]));
  const missing = refs.filter((ref) => !byRef.has(ref));
  if (missing.length) throw new ApiError(422, `连接器尚未发布到工作台：${missing.join(', ')}`);
  return refs.map((ref) => byRef.get(ref)!);
}

export async function upsertPublishedExpert(orgId: string, ref: string, raw: unknown, actor: Actor) {
  const input = PublishExpertBody.parse(raw);
  const db = await getDb();
  const skillRefs = await resolveSkillRefs(orgId, input.skillRefs);
  const connectorRefs = await resolveConnectorRefs(orgId, input.connectorRefs);
  const existing = await db
    .select()
    .from(experts)
    .where(and(eq(experts.orgId, orgId), sql`${experts.source}->>'ref' = ${ref}`))
    .limit(1);
  const prev = existing[0];
  const expertId = prev?.id || newId('exp');
  const source = sourceOf(ref, input);
  const values = {
    name: input.name,
    description: input.description,
    icon: input.icon,
    accent: input.accent,
    category: input.category,
    systemPrompt: input.systemPrompt,
    modelId: input.modelId,
    temperature: input.temperature,
    maxSteps: input.maxSteps,
    toolPolicy: input.toolPolicy,
    defaultMode: input.defaultMode,
    visibility: input.visibility,
    version: (prev?.version || 0) + 1,
    source,
  };
  if (prev) {
    await db.update(experts).set({ ...values, createdBy: null, updatedAt: new Date() }).where(eq(experts.id, expertId));
  } else {
    await db.insert(experts).values({ id: expertId, orgId, ...values, version: 1, createdBy: null });
  }
  // 绑定：技能钉住到当前发布的版本（专家发布即冻结），连接器按 ref 绑定
  await db.delete(expertSkills).where(and(eq(expertSkills.orgId, orgId), eq(expertSkills.expertId, expertId)));
  if (skillRefs.length) {
    await db.insert(expertSkills).values(
      skillRefs.map((row) => ({ id: newId('esk'), orgId, expertId, skillId: row.id, version: row.version, enabled: true })),
    );
  }
  await db.delete(expertConnectors).where(and(eq(expertConnectors.orgId, orgId), eq(expertConnectors.expertId, expertId)));
  if (connectorRefs.length) {
    await db.insert(expertConnectors).values(connectorRefs.map((row) => ({ id: newId('ecn'), orgId, expertId, connectorId: row.id, enabled: true })));
  }
  await audit({ orgId, actorId: actor.actorId }, prev ? 'catalog.expert.update' : 'catalog.expert.publish', { type: 'expert', id: expertId }, { ref, skills: skillRefs.length });
  return {
    id: expertId,
    ref,
    name: input.name,
    version: values.version,
    skills: skillRefs.map((row) => ({ id: row.id, name: row.name, version: row.version })),
    connectors: connectorRefs.map((row) => ({ id: row.id })),
    created: !prev,
  };
}

/* ─────────────────────────── 连接器 ─────────────────────────── */

function encryptMap(input?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(input || {})) {
    if (key && value) out[key] = encryptSecret(value);
  }
  return out;
}

export async function upsertPublishedConnector(orgId: string, ref: string, raw: unknown, actor: Actor) {
  const input = PublishConnectorBody.parse(raw);
  if (input.transport === 'stdio') {
    if (!input.command) throw new ApiError(422, 'stdio 连接器需要启动命令');
  } else if (!input.url || !/^https?:\/\//.test(input.url)) {
    throw new ApiError(422, 'HTTP/SSE 连接器需要合法的 URL');
  }
  const db = await getDb();
  const existing = await db
    .select()
    .from(connectors)
    .where(and(eq(connectors.orgId, orgId), sql`${connectors.source}->>'ref' = ${ref}`))
    .limit(1);
  const prev = existing[0];
  const id = prev?.id || newId('con');
  const userFields: ConnectorUserField[] = input.userFields;
  // 需要用户凭据的连接器，发布后保持未启用，直到用户「连接」填写凭据
  const needsUser = userFields.some((field) => field.required);
  const values = {
    name: input.name,
    description: input.description,
    transport: input.transport,
    command: input.command || '',
    args: input.args || [],
    url: input.url || '',
    // 保留用户已填写的凭据，只覆盖发布方的静态值
    envEnc: { ...(prev?.envEnc || {}), ...encryptMap(input.env) },
    headersEnc: { ...(prev?.headersEnc || {}), ...encryptMap(input.headers) },
    userFields,
    source: sourceOf(ref, input),
    enabled: prev ? prev.enabled && !needsUser : !needsUser,
    status: 'unknown' as const,
    lastError: '',
  };
  if (prev) {
    if (prev.enabled) await closeConnector(id);
    await db.update(connectors).set({ ...values, createdBy: null, updatedAt: new Date() }).where(eq(connectors.id, id));
  } else {
    await db.insert(connectors).values({ id, orgId, ...values, createdBy: null });
  }
  await audit({ orgId, actorId: actor.actorId }, prev ? 'catalog.connector.update' : 'catalog.connector.publish', { type: 'connector', id }, { ref, userFields: userFields.length });
  let status = 'pending';
  if (!needsUser) {
    try {
      const tools = await syncConnectorTools((await db.select().from(connectors).where(eq(connectors.id, id)))[0]);
      status = tools.length ? 'healthy' : 'healthy';
    } catch {
      status = 'error';
    }
  }
  return { id, ref, name: input.name, userFields: userFields.length, status, created: !prev };
}

/* ─────────────────────────── 清单 / 撤回 ─────────────────────────── */

export async function catalogManifest(orgId: string) {
  const db = await getDb();
  const skillRows = await db
    .select({ id: skills.id, name: skills.name, version: skills.version, status: skills.status, source: skills.source, updatedAt: skills.updatedAt, preinstalled: skills.preinstalled })
    .from(skills)
    .where(and(eq(skills.orgId, orgId), sql`${skills.source} is not null`));
  const installs = await db
    .select({ skillId: skillInstalls.skillId, count: sql<number>`count(*)` })
    .from(skillInstalls)
    .where(eq(skillInstalls.orgId, orgId))
    .groupBy(skillInstalls.skillId);
  const installMap = new Map(installs.map((row) => [row.skillId, Number(row.count) || 0]));
  const expertRows = await db
    .select({ id: experts.id, name: experts.name, version: experts.version, status: experts.visibility, source: experts.source, updatedAt: experts.updatedAt, usageCount: experts.usageCount })
    .from(experts)
    .where(and(eq(experts.orgId, orgId), sql`${experts.source} is not null`));
  const connectorRows = await db
    .select({ id: connectors.id, name: connectors.name, status: connectors.status, source: connectors.source, updatedAt: connectors.updatedAt, enabled: connectors.enabled, toolCount: connectors.toolCount })
    .from(connectors)
    .where(and(eq(connectors.orgId, orgId), sql`${connectors.source} is not null`));
  return {
    platform: PLATFORM_NAME,
    items: [
      ...skillRows.map((row) => ({ type: 'skills', ref: row.source?.ref, id: row.id, name: row.name, version: row.version, status: row.status, preinstalled: row.preinstalled, installs: installMap.get(row.id) || 0, updatedAt: row.updatedAt, publishedAt: row.source?.publishedAt })),
      ...expertRows.map((row) => ({ type: 'experts', ref: row.source?.ref, id: row.id, name: row.name, version: row.version, status: row.status, usageCount: row.usageCount, updatedAt: row.updatedAt, publishedAt: row.source?.publishedAt })),
      ...connectorRows.map((row) => ({ type: 'connectors', ref: row.source?.ref, id: row.id, name: row.name, status: row.enabled ? row.status : 'pending', toolCount: row.toolCount, updatedAt: row.updatedAt, publishedAt: row.source?.publishedAt })),
    ],
  };
}

/**
 * 全量清单（不限于外部发布的）：供发布方做「存量迁移」——把工作台里已有的技能 / 专家导入发布方，
 * 再用 linkExistingAsset 建立关联，之后的发布就会原地更新而不是重复创建。
 */
export async function catalogInventory(orgId: string) {
  const db = await getDb();
  const skillRows = await db
    .select({
      id: skills.id, name: skills.name, description: skills.description, type: skills.type, version: skills.version, status: skills.status,
      source: skills.source, preinstalled: skills.preinstalled, category: skills.category, icon: skills.icon, updatedAt: skills.updatedAt,
      manifest: skills.manifest, createdBy: skills.createdBy,
    })
    .from(skills)
    .where(eq(skills.orgId, orgId));
  const expertRows = await db
    .select({ id: experts.id, name: experts.name, description: experts.description, version: experts.version, source: experts.source, category: experts.category, icon: experts.icon, usageCount: experts.usageCount, updatedAt: experts.updatedAt })
    .from(experts)
    .where(eq(experts.orgId, orgId));
  const connectorRows = await db
    .select({ id: connectors.id, name: connectors.name, description: connectors.description, status: connectors.status, source: connectors.source, enabled: connectors.enabled, transport: connectors.transport, toolCount: connectors.toolCount, updatedAt: connectors.updatedAt })
    .from(connectors)
    .where(eq(connectors.orgId, orgId));
  const skillIds = skillRows.map((row) => row.id);
  const installRows = skillIds.length
    ? await db.select({ skillId: skillInstalls.skillId, count: sql<number>`count(*)` }).from(skillInstalls).where(and(eq(skillInstalls.orgId, orgId), inArray(skillInstalls.skillId, skillIds))).groupBy(skillInstalls.skillId)
    : [];
  const installs = new Map(installRows.map((row) => [row.skillId, Number(row.count) || 0]));
  const fileCounts = skillIds.length
    ? await db.select({ skillId: skillFiles.skillId, count: sql<number>`count(*)` }).from(skillFiles).where(and(eq(skillFiles.orgId, orgId), inArray(skillFiles.skillId, skillIds))).groupBy(skillFiles.skillId)
    : [];
  const filesOf = new Map(fileCounts.map((row) => [row.skillId, Number(row.count) || 0]));
  return {
    platform: PLATFORM_NAME,
    skills: skillRows.map((row) => ({
      id: row.id, name: row.name, description: row.description, type: row.type, version: row.version, status: row.status,
      ref: row.source?.ref || null, sourcePlatform: row.source?.platform || null, preinstalled: row.preinstalled, category: row.category, icon: row.icon,
      fileCount: filesOf.get(row.id) || 0, toolCount: (row.manifest?.tools || []).length, installs: installs.get(row.id) || 0,
      standardName: row.manifest?.frontmatter?.name || '', updatedAt: row.updatedAt,
      // 用户自己上传的技能是个人资产，不属于组织能力，迁移时跳过
      userUploaded: !row.source && !row.preinstalled && !!row.createdBy,
    })),
    experts: expertRows.map((row) => ({ id: row.id, name: row.name, description: row.description, version: row.version, ref: row.source?.ref || null, sourcePlatform: row.source?.platform || null, category: row.category, icon: row.icon, usageCount: row.usageCount, updatedAt: row.updatedAt })),
    connectors: connectorRows.map((row) => ({ id: row.id, name: row.name, description: row.description, ref: row.source?.ref || null, sourcePlatform: row.source?.platform || null, status: row.enabled ? row.status : 'pending', transport: row.transport, toolCount: row.toolCount, updatedAt: row.updatedAt })),
  };
}

/** 导出某个技能的标准包（目录名 = name）。 */
export async function exportSkillPackage(orgId: string, skillId: string): Promise<{ zip: Uint8Array; name: string } | null> {
  const db = await getDb();
  const skill = (await db.select().from(skills).where(and(eq(skills.orgId, orgId), eq(skills.id, skillId))).limit(1))[0];
  if (!skill || skill.type === 'http') return null;
  const rows = await db.select().from(skillFiles).where(and(eq(skillFiles.orgId, orgId), eq(skillFiles.skillId, skillId)));
  if (!rows.length) return null;
  const standardName = skill.manifest?.frontmatter?.name || skill.name;
  return { zip: buildSkillZip(rows.map(toPackageFile), standardName), name: standardName };
}

/** 专家的完整配置（供发布方迁移）：人格、模型、策略、绑定的技能 / 连接器 / 知识库。 */
export async function getExpertConfig(orgId: string, expertId: string) {
  const db = await getDb();
  const expert = (await db.select().from(experts).where(and(eq(experts.orgId, orgId), eq(experts.id, expertId))).limit(1))[0];
  if (!expert) return null;
  const skillRows = await db
    .select({ id: skills.id, name: skills.name, standardName: sql<string | null>`${skills.manifest}->'frontmatter'->>'name'`, enabled: expertSkills.enabled, version: expertSkills.version })
    .from(expertSkills)
    .innerJoin(skills, eq(skills.id, expertSkills.skillId))
    .where(and(eq(expertSkills.orgId, orgId), eq(expertSkills.expertId, expertId)));
  const connectorRows = await db
    .select({ id: connectors.id, name: connectors.name, ref: sql<string | null>`${connectors.source}->>'ref'`, enabled: expertConnectors.enabled })
    .from(expertConnectors)
    .innerJoin(connectors, eq(connectors.id, expertConnectors.connectorId))
    .where(and(eq(expertConnectors.orgId, orgId), eq(expertConnectors.expertId, expertId)));
  const kbRows = await db.select({ id: expertKnowledgeBases.knowledgeBaseId }).from(expertKnowledgeBases).where(and(eq(expertKnowledgeBases.orgId, orgId), eq(expertKnowledgeBases.expertId, expertId)));
  return {
    id: expert.id, name: expert.name, description: expert.description, icon: expert.icon, accent: expert.accent, category: expert.category,
    systemPrompt: expert.systemPrompt, modelId: expert.modelId, temperature: expert.temperature, maxSteps: expert.maxSteps, toolPolicy: expert.toolPolicy,
    defaultMode: expert.defaultMode, visibility: expert.visibility, usageCount: expert.usageCount, version: expert.version, ref: expert.source?.ref || null,
    skills: skillRows.map((row) => ({ id: row.id, name: row.name, standardName: row.standardName || '', enabled: row.enabled, version: row.version })),
    connectors: connectorRows.map((row) => ({ id: row.id, name: row.name, ref: row.ref, enabled: row.enabled })),
    knowledgeBaseIds: kbRows.map((row) => row.id),
  };
}

/** 连接器定义（供发布方迁移）：传输方式、地址或启动命令、需要用户填写的凭据字段（不含任何密钥值）。 */
export async function getConnectorConfig(orgId: string, connectorId: string) {
  const db = await getDb();
  const row = (await db.select().from(connectors).where(and(eq(connectors.orgId, orgId), eq(connectors.id, connectorId))).limit(1))[0];
  if (!row) return null;
  return {
    id: row.id, name: row.name, description: row.description, transport: row.transport, url: row.url, command: row.command, args: row.args,
    userFields: (row.userFields || []).map((field) => ({ key: field.key, label: field.label, target: field.target, name: field.name, secret: field.secret, required: field.required, placeholder: field.placeholder || '' })),
    ref: row.source?.ref || null,
  };
}

/**
 * 把工作台里已存在的资产「认领」为某个 ref 的发布物：只写 source 标记，内容与绑定不动。
 * 用于存量迁移——导入发布方后建立关联，之后的发布按 ref 原地更新，不会产生重复资产。
 */
export async function linkExistingAsset(orgId: string, type: CatalogType, id: string, ref: string, actor: Actor, publisher?: string) {
  const db = await getDb();
  const table = type === 'skills' ? skills : type === 'experts' ? experts : connectors;
  const row = (await db.select().from(table).where(and(eq(table.orgId, orgId), eq(table.id, id))).limit(1))[0] as
    | { id: string; source: AssetSource | null; name: string }
    | undefined;
  if (!row) throw new ApiError(404, '资产不存在');
  // 同一平台内允许重新关联（例如发布方迁移中断后重跑、标识规范化）；只拒绝覆盖「其它平台」的发布
  if (row.source?.ref && row.source.ref !== ref && row.source.platform !== PLATFORM_NAME) {
    throw new ApiError(409, `该资产已关联到其它发布来源（${row.source.platform} / ${row.source.ref}）`);
  }
  const source: AssetSource = { platform: PLATFORM_NAME, ref, publisher: publisher || null, publishedAt: row.source?.publishedAt || new Date().toISOString() };
  await db.update(table).set({ source, updatedAt: new Date() } as never).where(eq(table.id, id) as never);
  await audit({ orgId, actorId: actor.actorId }, `catalog.${type}.link`, { type: type.slice(0, -1), id }, { ref });
  return { id, ref, name: row.name, linked: true };
}

export async function removePublished(orgId: string, type: CatalogType, ref: string, actor: Actor) {
  const db = await getDb();
  if (type === 'skills') {
    const rows = await db.select({ id: skills.id }).from(skills).where(and(eq(skills.orgId, orgId), sql`${skills.source}->>'ref' = ${ref}`)).limit(1);
    const id = rows[0]?.id;
    if (!id) return { removed: false };
    await db.delete(expertSkills).where(and(eq(expertSkills.orgId, orgId), eq(expertSkills.skillId, id)));
    await db.delete(skillFiles).where(and(eq(skillFiles.orgId, orgId), eq(skillFiles.skillId, id)));
    await db.delete(skillVersions).where(and(eq(skillVersions.orgId, orgId), eq(skillVersions.skillId, id)));
    await db.delete(skillInstalls).where(and(eq(skillInstalls.orgId, orgId), eq(skillInstalls.skillId, id)));
    await db.delete(skills).where(eq(skills.id, id));
  } else if (type === 'experts') {
    const rows = await db.select({ id: experts.id }).from(experts).where(and(eq(experts.orgId, orgId), sql`${experts.source}->>'ref' = ${ref}`)).limit(1);
    const id = rows[0]?.id;
    if (!id) return { removed: false };
    await db.delete(expertSkills).where(and(eq(expertSkills.orgId, orgId), eq(expertSkills.expertId, id)));
    await db.delete(expertConnectors).where(and(eq(expertConnectors.orgId, orgId), eq(expertConnectors.expertId, id)));
    await db.delete(experts).where(eq(experts.id, id));
  } else {
    const rows = await db.select({ id: connectors.id }).from(connectors).where(and(eq(connectors.orgId, orgId), sql`${connectors.source}->>'ref' = ${ref}`)).limit(1);
    const id = rows[0]?.id;
    if (!id) return { removed: false };
    await closeConnector(id);
    await db.delete(connectorTools).where(and(eq(connectorTools.orgId, orgId), eq(connectorTools.connectorId, id)));
    await db.delete(expertConnectors).where(and(eq(expertConnectors.orgId, orgId), eq(expertConnectors.connectorId, id)));
    await db.delete(connectors).where(eq(connectors.id, id));
  }
  await audit({ orgId, actorId: actor.actorId }, `catalog.${type}.remove`, undefined, { ref });
  return { removed: true };
}
