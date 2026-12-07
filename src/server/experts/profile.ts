import { and, eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { expertConnectors, expertKnowledgeBases, expertSkills, experts, connectors, skills } from '@/server/db/schema';
import { ApiError } from '@/server/http';
import type { AuthContext } from '@/server/auth/session';
import { canViewExpert } from './service';

/** 用户视角的专家档案：是谁、擅长什么、用了哪些技能与连接器。不含 system prompt、模型与工具策略。 */
export async function expertProfile(auth: AuthContext, expertId: string) {
  const db = await getDb();
  const expert = (await db.select().from(experts).where(and(eq(experts.orgId, auth.org.id), eq(experts.id, expertId))).limit(1))[0];
  if (!expert) return null;
  if (!canViewExpert(auth, expert)) throw new ApiError(403, '无权查看该专家');
  const skillRows = await db
    .select({ id: skills.id, name: skills.name, icon: skills.icon, description: skills.description, version: skills.version })
    .from(expertSkills)
    .innerJoin(skills, eq(skills.id, expertSkills.skillId))
    .where(and(eq(expertSkills.orgId, auth.org.id), eq(expertSkills.expertId, expertId), eq(expertSkills.enabled, true)));
  const connectorRows = await db
    .select({ id: connectors.id, name: connectors.name, status: connectors.status, enabled: connectors.enabled, userFields: connectors.userFields, envEnc: connectors.envEnc, headersEnc: connectors.headersEnc })
    .from(expertConnectors)
    .innerJoin(connectors, eq(connectors.id, expertConnectors.connectorId))
    .where(and(eq(expertConnectors.orgId, auth.org.id), eq(expertConnectors.expertId, expertId), eq(expertConnectors.enabled, true)));
  const kb = await db
    .select({ id: expertKnowledgeBases.id })
    .from(expertKnowledgeBases)
    .where(and(eq(expertKnowledgeBases.orgId, auth.org.id), eq(expertKnowledgeBases.expertId, expertId)));
  const ready = (row: Pick<typeof connectors.$inferSelect, 'enabled' | 'userFields' | 'envEnc' | 'headersEnc'>) =>
    row.enabled && (row.userFields || []).every((f) => (f.target === 'env' ? !!row.envEnc?.[f.name] : !!row.headersEnc?.[f.name]));
  return {
    id: expert.id,
    name: expert.name,
    description: expert.description,
    icon: expert.icon,
    accent: expert.accent,
    category: expert.category,
    defaultMode: expert.defaultMode,
    visibility: expert.visibility,
    version: expert.version,
    usageCount: expert.usageCount,
    source: expert.source,
    isOwner: expert.createdBy === auth.user.id,
    skills: skillRows,
    connectors: connectorRows.map((row) => ({ id: row.id, name: row.name, status: row.status, enabled: row.enabled, ready: ready(row) })),
    knowledgeBaseCount: kb.length,
  };
}
