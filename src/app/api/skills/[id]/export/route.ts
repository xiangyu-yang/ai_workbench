import { and, eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { skillFiles, skills } from '@/server/db/schema';
import { ApiError, errorResponse, json, requireApi } from '@/server/http';
import { isAdmin } from '@/server/auth/rbac';
import { toPackageFile } from '@/server/skills/package';
import { buildSkillZip, zipBasename } from '@/server/skills/zip';

/** 导出技能包（zip）。仅管理员或上传者本人可用；外部平台发布的技能不在工作台导出。 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireApi('member');
    const { id } = await ctx.params;
    const db = await getDb();
    const skill = (await db.select().from(skills).where(and(eq(skills.orgId, auth.org.id), eq(skills.id, id))).limit(1))[0];
    if (!skill) throw new ApiError(404, '技能不存在');
    if (skill.source?.platform) throw new ApiError(403, '该技能由外部平台发布，请到发布方获取');
    if (!isAdmin(auth.role) && skill.createdBy !== auth.user.id) throw new ApiError(403, '只有管理员或上传者可以导出');
    const files = await db.select().from(skillFiles).where(and(eq(skillFiles.orgId, auth.org.id), eq(skillFiles.skillId, id)));
    const zip = buildSkillZip(files.map(toPackageFile));
    return new Response(Buffer.from(zip), {
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="${encodeURIComponent(zipBasename(skill.name))}"`,
        'cache-control': 'no-store',
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
