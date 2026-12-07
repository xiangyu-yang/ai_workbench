import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { skillInstalls, skills } from '@/server/db/schema';
import { newId } from '@/server/ids';
import { ApiError } from '@/server/http';

export type SkillAvailability = Pick<
  typeof skills.$inferSelect,
  'id' | 'createdBy' | 'preinstalled' | 'status'
>;

/** 某个用户已安装的技能 id 集合 */
export async function installedSkillIds(orgId: string, userId: string): Promise<Set<string>> {
  const db = await getDb();
  const rows = await db
    .select({ skillId: skillInstalls.skillId })
    .from(skillInstalls)
    .where(and(eq(skillInstalls.orgId, orgId), eq(skillInstalls.userId, userId)));
  return new Set(rows.map((row) => row.skillId));
}

/**
 * 技能对用户是否「可用」（出现在对话选择器中）：
 * 预装 → 全员可用；自己上传的 → 可用；已安装 → 可用。
 * 专家绑定的技能不走这里：专家被召唤时由运行时按绑定自动加载。
 */
export function isSkillAvailable(
  skill: SkillAvailability,
  userId: string,
  installed: Set<string>,
): boolean {
  if (skill.status !== 'published') return false;
  if (skill.preinstalled) return true;
  if (skill.createdBy && skill.createdBy === userId) return true; // 自己上传的技能自动可用
  return installed.has(skill.id);
}

export async function assertInstalledSkillIds(
  orgId: string,
  userId: string,
  ids: string[],
): Promise<Set<string>> {
  const db = await getDb();
  const rows = await db
    .select({ skillId: skillInstalls.skillId })
    .from(skillInstalls)
    .where(and(eq(skillInstalls.orgId, orgId), eq(skillInstalls.userId, userId), inArray(skillInstalls.skillId, ids)));
  return new Set(rows.map((row) => row.skillId));
}

/** 安装技能市场里的技能。只有已发布、同组织的技能可安装。 */
export async function installSkill(orgId: string, userId: string, skillId: string): Promise<'installed' | 'already'> {
  const db = await getDb();
  const rows = await db
    .select({ id: skills.id, status: skills.status })
    .from(skills)
    .where(and(eq(skills.orgId, orgId), eq(skills.id, skillId)))
    .limit(1);
  const skill = rows[0];
  if (!skill) throw new ApiError(404, '技能不存在');
  if (skill.status !== 'published') throw new ApiError(400, '技能尚未发布，暂不能安装');
  const existing = await db
    .select({ id: skillInstalls.id })
    .from(skillInstalls)
    .where(and(eq(skillInstalls.orgId, orgId), eq(skillInstalls.userId, userId), eq(skillInstalls.skillId, skillId)))
    .limit(1);
  if (existing.length) return 'already';
  await db.insert(skillInstalls).values({ id: newId('ski'), orgId, userId, skillId });
  return 'installed';
}

export async function uninstallSkill(orgId: string, userId: string, skillId: string): Promise<void> {
  const db = await getDb();
  await db
    .delete(skillInstalls)
    .where(and(eq(skillInstalls.orgId, orgId), eq(skillInstalls.userId, userId), eq(skillInstalls.skillId, skillId)));
}

/** 组织内各技能的安装数（技能市场展示热度、发布方同步统计） */
export async function installCounts(orgId: string): Promise<Map<string, number>> {
  const db = await getDb();
  const rows = await db
    .select({ skillId: skillInstalls.skillId, count: sql<number>`count(*)` })
    .from(skillInstalls)
    .where(eq(skillInstalls.orgId, orgId))
    .groupBy(skillInstalls.skillId);
  return new Map(rows.map((row) => [row.skillId, Number(row.count) || 0]));
}

