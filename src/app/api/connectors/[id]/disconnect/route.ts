import { and, eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { connectors } from '@/server/db/schema';
import { audit } from '@/server/audit';
import { ApiError, assertSameOrigin, errorResponse, json, requireApi } from '@/server/http';
import { closeConnector } from '@/server/mcp/manager';

/** 断开连接：清除用户填写的凭据并停用连接器（发布方的静态配置保留）。 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(req);
    const auth = await requireApi('member');
    const { id } = await ctx.params;
    const db = await getDb();
    const row = (await db.select().from(connectors).where(and(eq(connectors.orgId, auth.org.id), eq(connectors.id, id))).limit(1))[0];
    if (!row) throw new ApiError(404, '连接器不存在');
    const headersEnc = { ...(row.headersEnc || {}) };
    const envEnc = { ...(row.envEnc || {}) };
    for (const field of row.userFields || []) {
      if (field.target === 'env') delete envEnc[field.name];
      else delete headersEnc[field.name];
    }
    await closeConnector(id);
    await db
      .update(connectors)
      .set({ headersEnc, envEnc, enabled: (row.userFields || []).length ? false : row.enabled, status: 'unknown', lastError: '', updatedAt: new Date() })
      .where(eq(connectors.id, id));
    await audit({ orgId: auth.org.id, actorId: auth.user.id, ip: auth.ip }, 'connector.disconnect', { type: 'connector', id });
    return json({ ok: true, enabled: false, status: 'unknown' });
  } catch (err) {
    return errorResponse(err);
  }
}
