import { requireApiKey } from '@/server/auth/api-key';
import { getExpertConfig } from '@/server/catalog/publish';
import { ApiError, errorResponse, json } from '@/server/http';

/** GET /api/v1/catalog/assets/experts/{id} —— 专家完整配置（人格、模型、策略、绑定），供发布方迁移（API Key，read）。
 *  读取类接口统一放在 /assets 下：静态段 experts/[id] 不能直接放在 /catalog 下，否则会抢占 /[type]/[ref] 的 PUT / DELETE。 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const key = await requireApiKey(req, 'read');
    const { id } = await ctx.params;
    const expert = await getExpertConfig(key.orgId, id);
    if (!expert) throw new ApiError(404, '专家不存在');
    return json({ expert });
  } catch (err) {
    return errorResponse(err);
  }
}
