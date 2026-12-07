import { requireApiKey } from '@/server/auth/api-key';
import { linkExistingAsset, type CatalogType } from '@/server/catalog/publish';
import { ApiError, errorResponse, json, readJson } from '@/server/http';

const TYPES: CatalogType[] = ['skills', 'experts', 'connectors'];

/**
 * POST /api/v1/catalog/link —— 把工作台里已存在的资产关联到某个发布 ref（内容不动）。
 * body: { type, id, ref, publisher? }。用于存量迁移：导入发布方后建立关联，之后的发布按 ref 原地更新。（API Key，write）
 */
export async function POST(req: Request) {
  try {
    const key = await requireApiKey(req, 'write');
    const body = (await readJson(req)) as { type?: string; id?: string; ref?: string; publisher?: string };
    if (!TYPES.includes(body.type as CatalogType) || !body.id || !body.ref) {
      throw new ApiError(422, '需要 type（skills | experts | connectors）、id、ref', 'validation_failed');
    }
    return json(await linkExistingAsset(key.orgId, body.type as CatalogType, String(body.id), String(body.ref), { orgId: key.orgId, actorId: key.createdBy }, body.publisher));
  } catch (err) {
    return errorResponse(err);
  }
}
