import { errorResponse, json, requireApi } from '@/server/http';
import { expertProfile } from '@/server/experts/profile';

/** 用户视角的专家档案：是谁、擅长什么、用了哪些技能与连接器。不含 system prompt、模型与工具策略。 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireApi('viewer');
    const { id } = await ctx.params;
    const expert = await expertProfile(auth, id);
    if (!expert) return json({ error: '专家不存在', code: 'not_found' }, 404);
    return json({ expert });
  } catch (err) {
    return errorResponse(err);
  }
}
