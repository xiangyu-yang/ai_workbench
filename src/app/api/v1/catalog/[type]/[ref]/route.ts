import { requireApiKey } from '@/server/auth/api-key';
import { ApiError, errorResponse, json } from '@/server/http';
import {
  removePublished,
  upsertPublishedConnector,
  upsertPublishedExpert,
  upsertPublishedSkill,
  type CatalogType,
} from '@/server/catalog/publish';

/**
 * PUT /api/v1/catalog/{type}/{ref}  发布（幂等 upsert）
 * DELETE /api/v1/catalog/{type}/{ref} 撤回
 * type: skills | experts | connectors
 */
const TYPES: CatalogType[] = ['skills', 'experts', 'connectors'];

/** 发布技能包时请求体可达 10MB，超过通用 readJson 的 2MB 上限 */
async function readPublishBody(req: Request): Promise<unknown> {
  if (!(req.headers.get('content-type') || '').includes('application/json')) {
    throw new ApiError(415, '请求必须为 application/json', 'unsupported_media_type');
  }
  const text = await req.text();
  if (text.length > 12 * 1024 * 1024) throw new ApiError(413, '请求体过大', 'too_large');
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, 'JSON 解析失败', 'invalid_json');
  }
}

async function authenticate(req: Request, scope: 'read' | 'write') {
  const key = await requireApiKey(req, scope);
  return { orgId: key.orgId, actorId: key.createdBy };
}

export async function PUT(req: Request, ctx: { params: Promise<{ type: string; ref: string }> }) {
  try {
    const actor = await authenticate(req, 'write');
    const { type, ref } = await ctx.params;
    if (!TYPES.includes(type as CatalogType)) {
      return json({ error: '不支持的能力类型', code: 'invalid_type' }, 404);
    }
    const body = await readPublishBody(req);
    if (type === 'skills') {
      const skill = await upsertPublishedSkill(actor.orgId, ref, body, actor);
      return json({ skill }, skill.created ? 201 : 200);
    }
    if (type === 'experts') {
      const expert = await upsertPublishedExpert(actor.orgId, ref, body, actor);
      return json({ expert }, expert.created ? 201 : 200);
    }
    const connector = await upsertPublishedConnector(actor.orgId, ref, body, actor);
    return json({ connector }, connector.created ? 201 : 200);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: Request, ctx: { params: Promise<{ type: string; ref: string }> }) {
  try {
    const actor = await authenticate(req, 'write');
    const { type, ref } = await ctx.params;
    if (!TYPES.includes(type as CatalogType)) {
      return json({ error: '不支持的能力类型', code: 'invalid_type' }, 404);
    }
    return json(await removePublished(actor.orgId, type as CatalogType, ref, actor));
  } catch (err) {
    return errorResponse(err);
  }
}
