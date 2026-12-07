import { requireApiKey } from '@/server/auth/api-key';
import { exportSkillPackage } from '@/server/catalog/publish';
import { ApiError, errorResponse } from '@/server/http';

/** GET /api/v1/catalog/assets/skills/{id}/export —— 导出标准技能包（目录名 = name），供发布方迁移（API Key，read） */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const key = await requireApiKey(req, 'read');
    const { id } = await ctx.params;
    const pkg = await exportSkillPackage(key.orgId, id);
    if (!pkg) throw new ApiError(404, '技能不存在或不支持导出');
    return new Response(Buffer.from(pkg.zip), {
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${pkg.name}.zip`)}`,
        'cache-control': 'no-store',
        'x-skill-name': encodeURIComponent(pkg.name),
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
