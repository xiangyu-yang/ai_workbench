import { requireApiKey } from '@/server/auth/api-key';
import { catalogInventory } from '@/server/catalog/publish';
import { errorResponse, json } from '@/server/http';

/** GET /api/v1/catalog/inventory —— 工作台内全部技能 / 专家 / 连接器（含非外部发布的），供发布方做存量迁移（API Key，read） */
export async function GET(req: Request) {
  try {
    const key = await requireApiKey(req, 'read');
    return json(await catalogInventory(key.orgId));
  } catch (err) {
    return errorResponse(err);
  }
}
