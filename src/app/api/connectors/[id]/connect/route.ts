import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/server/db/client';
import { connectors } from '@/server/db/schema';
import { audit } from '@/server/audit';
import { ApiError, assertSameOrigin, errorResponse, json, readJson, requireApi } from '@/server/http';
import { encryptSecret } from '@/server/security/crypto';
import { syncConnectorTools } from '@/server/mcp/manager';

const Body = z.object({ values: z.record(z.string()).default({}) });

/**
 * 用户「连接」连接器：只填写发布方定义的凭据字段（如个人 API Key），值加密保存。
 * 填写完整后启用并同步工具清单。传输方式、命令、地址等技术参数不经过用户。
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(req);
    const auth = await requireApi('member');
    const { id } = await ctx.params;
    const input = Body.parse(await readJson(req));
    const db = await getDb();
    const row = (await db.select().from(connectors).where(and(eq(connectors.orgId, auth.org.id), eq(connectors.id, id))).limit(1))[0];
    if (!row) throw new ApiError(404, '连接器不存在');
    const fields = row.userFields || [];
    const headersEnc = { ...(row.headersEnc || {}) };
    const envEnc = { ...(row.envEnc || {}) };
    for (const field of fields) {
      const value = (input.values[field.key] || '').trim();
      if (!value && field.required && !(field.target === 'env' ? envEnc[field.name] : headersEnc[field.name])) {
        throw new ApiError(422, `请填写「${field.label}」`);
      }
      if (value.length > 4000) throw new ApiError(422, `「${field.label}」内容过长`);
      if (value) {
        // 放进 Authorization 头的令牌自动补 Bearer 前缀，用户不必知道格式
        const normalized = field.target === 'header' && field.secret && field.name.toLowerCase() === 'authorization' && !/^(bearer|basic|token)\s/i.test(value) ? `Bearer ${value}` : value;
        if (field.target === 'env') envEnc[field.name] = encryptSecret(normalized);
        else headersEnc[field.name] = encryptSecret(normalized);
      }
    }
    const pending = fields.some((field) => (field.target === 'env' ? !envEnc[field.name] : !headersEnc[field.name]));
    await db
      .update(connectors)
      .set({ headersEnc, envEnc, enabled: !pending, status: 'unknown', lastError: '', updatedAt: new Date() })
      .where(eq(connectors.id, id));
    await audit({ orgId: auth.org.id, actorId: auth.user.id, ip: auth.ip }, 'connector.connect', { type: 'connector', id }, { fields: fields.map((f) => f.key) });
    if (pending) return json({ ok: true, enabled: false, status: 'pending', toolCount: 0 });
    const fresh = (await db.select().from(connectors).where(eq(connectors.id, id)).limit(1))[0];
    try {
      const tools = await syncConnectorTools(fresh);
      return json({ ok: true, enabled: true, status: 'healthy', toolCount: tools.length });
    } catch (err) {
      // 凭据已保存但连通失败：返回可读原因，用户可修正后重试
      const message = err instanceof Error ? err.message : '连接失败';
      return json({ ok: false, enabled: true, status: 'error', toolCount: 0, error: message }, 502);
    }
  } catch (err) {
    return errorResponse(err);
  }
}
