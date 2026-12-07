import { requireApiKey } from '@/server/auth/api-key';
import { getConnectorConfig } from '@/server/catalog/publish';
import { ApiError, errorResponse, json } from '@/server/http';

/** GET /api/v1/catalog/assets/connectors/{id} —— 连接器定义（不含密钥），供发布方迁移（API Key，read） */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const key = await requireApiKey(req, 'read');
    const { id } = await ctx.params;
    const connector = await getConnectorConfig(key.orgId, id);
    if (!connector) throw new ApiError(404, '连接器不存在');
    return json({ connector });
  } catch (err) {
    return errorResponse(err);
  }
}
