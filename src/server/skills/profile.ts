import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { expertSkills, experts, skillFiles, skillInstalls, skills, type AssetSource, type Role } from '@/server/db/schema';
import { ApiError } from '@/server/http';
import type { AuthContext } from '@/server/auth/session';
import { isAdmin } from '@/server/auth/rbac';
import { isSkillAvailable, installedSkillIds } from './installs';

/**
 * 工作台只暴露「使用视角」的信息：名称、简介、分类、版本、来源、是否安装、哪些专家在用它。
 * SKILL.md、references / scripts / assets 的内容与清单不在这里出现。
 */
export type SkillProfile = {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  version: number;
  status: string;
  visibility: string;
  source: AssetSource | null;
  preinstalled: boolean;
  isOwner: boolean;
  installed: boolean;
  available: boolean;
  fileCount: number;
  createdAt: string | null;
  updatedAt: string | null;
  installs?: number;
  experts?: Array<{ id: string; name: string; icon: string }>;
};

function profileOf(
  row: typeof skills.$inferSelect,
  userId: string,
  installed: Set<string>,
  counts: Map<string, number>,
): SkillProfile {
  const available = isSkillAvailable(row, userId, installed);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    icon: row.icon,
    category: row.category,
    version: row.version,
    status: row.status,
    visibility: row.visibility,
    source: row.source,
    preinstalled: row.preinstalled,
    // 「我上传的」只对用户自己上传的技能成立；预装（内置库）与外部发布的资产不属于任何用户
    isOwner: !row.preinstalled && !row.source && !!row.createdBy && row.createdBy === userId,
    installed: installed.has(row.id),
    available,
    fileCount: counts.get(row.id) ?? 0,
    createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
  };
}

/** 技能市场列表：已发布的技能（未发布的草稿只对管理员和创建者可见） */
export async function listSkillProfiles(orgId: string, userId: string, role: Role): Promise<SkillProfile[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(skills)
    .where(and(eq(skills.orgId, orgId), eq(skills.status, 'published')))
    .orderBy(asc(skills.category), asc(skills.name));
  const [installed, fileRows, installRows] = await Promise.all([
    installedSkillIds(orgId, userId),
    db
      .select({ skillId: skillFiles.skillId, count: sql<number>`count(*)` })
      .from(skillFiles)
      .where(eq(skillFiles.orgId, orgId))
      .groupBy(skillFiles.skillId),
    db
      .select({ skillId: skillInstalls.skillId, count: sql<number>`count(*)` })
      .from(skillInstalls)
      .where(eq(skillInstalls.orgId, orgId))
      .groupBy(skillInstalls.skillId),
  ]);
  const counts = new Map(fileRows.map((row) => [row.skillId, Number(row.count) || 0]));
  const installs = new Map(installRows.map((row) => [row.skillId, Number(row.count) || 0]));
  return rows
    .filter((row) => isAdmin(role) || row.visibility === 'public' || row.createdBy === userId)
    .map((row) => ({ ...profileOf(row, userId, installed, counts), installs: installs.get(row.id) || 0 }));
}

export async function skillProfile(orgId: string, userId: string, row: typeof skills.$inferSelect): Promise<SkillProfile> {
  const db = await getDb();
  const [installed, fileRows, boundExperts] = await Promise.all([
    installedSkillIds(orgId, userId),
    db
      .select({ skillId: skillFiles.skillId, count: sql<number>`count(*)` })
      .from(skillFiles)
      .where(and(eq(skillFiles.orgId, orgId), eq(skillFiles.skillId, row.id)))
      .groupBy(skillFiles.skillId),
    db
      .select({ id: experts.id, name: experts.name, icon: experts.icon })
      .from(expertSkills)
      .innerJoin(experts, eq(experts.id, expertSkills.expertId))
      .where(and(eq(expertSkills.orgId, orgId), eq(expertSkills.skillId, row.id))),
  ]);
  const counts = new Map(fileRows.map((r) => [r.skillId, Number(r.count) || 0]));
  return { ...profileOf(row, userId, installed, counts), experts: boundExperts };
}

/** 发布到工作台的外部资产在工作台内只读；修改必须回到发布方 */
export function assertNotPlatformManaged(source: AssetSource | null, noun: string): void {
  if (source?.platform) {
    throw new ApiError(403, `该${noun}由「${source.platform}」发布，请在发布方修改后重新发布`, 'platform_managed');
  }
}

export function assertSkillEditable(auth: AuthContext, skill: typeof skills.$inferSelect): void {
  assertNotPlatformManaged(skill.source, '技能');
  if (isAdmin(auth.role)) return;
  if (skill.createdBy === auth.user.id) return;
  throw new ApiError(403, '只有管理员或创建者可以修改该技能');
}

export async function expertIdsForSkills(orgId: string, ids: string[]): Promise<Map<string, string[]>> {
  if (!ids.length) return new Map();
  const db = await getDb();
  const rows = await db
    .select({ skillId: expertSkills.skillId, expertId: expertSkills.expertId })
    .from(expertSkills)
    .where(and(eq(expertSkills.orgId, orgId), inArray(expertSkills.skillId, ids)));
  const map = new Map<string, string[]>();
  for (const row of rows) map.set(row.skillId, [...(map.get(row.skillId) || []), row.expertId]);
  return map;
}
