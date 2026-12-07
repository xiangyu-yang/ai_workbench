import { and, asc, eq, inArray } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { expertSkills, skills, type Role, type SkillManifest } from '@/server/db/schema';
import { ApiError } from '@/server/http';
import { isAdmin } from '@/server/auth/rbac';
import { installedSkillIds, isSkillAvailable } from './installs';

export type SelectableSkill = {
  id: string;
  name: string;
  description: string;
  category: string;
  icon: string;
  version: number;
  visibility: string;
  createdBy: string | null;
  manifest: SkillManifest;
};

/**
 * 对话选择器里可选的技能：已安装 / 预装 / 自己上传的已发布技能。
 * 管理员能看到组织内全部已发布技能（便于验证）。
 */
export async function listSelectableSkills(
  orgId: string,
  userId: string,
  role: Role,
): Promise<SelectableSkill[]> {
  const db = await getDb();
  const rows = await db
    .select({
      id: skills.id,
      name: skills.name,
      description: skills.description,
      category: skills.category,
      icon: skills.icon,
      version: skills.version,
      visibility: skills.visibility,
      createdBy: skills.createdBy,
      status: skills.status,
      preinstalled: skills.preinstalled,
      manifest: skills.manifest,
    })
    .from(skills)
    .where(and(eq(skills.orgId, orgId), eq(skills.status, 'published')))
    .orderBy(asc(skills.category), asc(skills.name));
  const installed = await installedSkillIds(orgId, userId);
  return rows
    .filter((row) => isAdmin(role) || isSkillAvailable(row, userId, installed))
    .map(({ status: _status, preinstalled: _preinstalled, ...rest }) => rest);
}

/** 某专家绑定的、已启用的技能 id 集合（专家被召唤时自动加载，无需用户安装） */
export async function expertSkillIds(orgId: string, expertId: string | null | undefined): Promise<Set<string>> {
  if (!expertId) return new Set();
  const db = await getDb();
  const rows = await db
    .select({ skillId: expertSkills.skillId })
    .from(expertSkills)
    .where(and(eq(expertSkills.orgId, orgId), eq(expertSkills.expertId, expertId), eq(expertSkills.enabled, true)));
  return new Set(rows.map((row) => row.skillId));
}

/**
 * 校验用户显式选择的技能：必须是可用技能，或当前专家绑定的技能。
 * 返回去重后的 id 列表（最多 5 个）。
 */
export async function assertSelectableSkills(
  orgId: string,
  userId: string,
  role: Role,
  ids: string[] | null | undefined,
  expertId?: string | null,
): Promise<string[] | null | undefined> {
  if (ids === null || ids === undefined) return ids;
  const unique = [...new Set(ids.filter(Boolean))].slice(0, 5);
  if (!unique.length) return [];
  const db = await getDb();
  const rows = await db
    .select({
      id: skills.id,
      createdBy: skills.createdBy,
      preinstalled: skills.preinstalled,
      status: skills.status,
      manifest: skills.manifest,
    })
    .from(skills)
    .where(and(eq(skills.orgId, orgId), eq(skills.status, 'published'), inArray(skills.id, unique)));
  const installed = await installedSkillIds(orgId, userId);
  const bound = await expertSkillIds(orgId, expertId);
  const allowed = new Set(
    rows
      .filter((row) => isAdmin(role) || bound.has(row.id) || isSkillAvailable(row, userId, installed))
      .map((row) => row.id),
  );
  const missing = unique.filter((id) => !allowed.has(id));
  if (missing.length) throw new ApiError(400, '部分技能不存在、未发布或尚未安装', 'invalid_skills');
  return unique;
}
