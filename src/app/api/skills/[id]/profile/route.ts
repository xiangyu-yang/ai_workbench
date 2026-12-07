import { and, eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { skills } from '@/server/db/schema';
import { errorResponse, json, requireApi } from '@/server/http';
import { skillProfile } from '@/server/skills/profile';

/** 用户视角的技能档案：简介、版本、来源、安装状态、使用它的专家。不含文件内容。 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireApi('viewer');
    const { id } = await ctx.params;
    const db = await getDb();
    const rows = await db
      .select()
      .from(skills)
      .where(and(eq(skills.orgId, auth.org.id), eq(skills.id, id)))
      .limit(1);
    const skill = rows[0];
    if (!skill) return json({ error: '技能不存在', code: 'not_found' }, 404);
    return json({ skill: await skillProfile(auth.org.id, auth.user.id, skill) });
  } catch (err) {
    return errorResponse(err);
  }
}
