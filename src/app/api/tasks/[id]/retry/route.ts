import { retryTask } from '@/server/tasks/runner';
import { ApiError, assertSameOrigin, errorResponse, json, requireApi } from '@/server/http';
import { assertOwner, ownsTask } from '@/server/auth/ownership';
import { audit } from '@/server/audit';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(req);
    const auth = await requireApi('member');
    const { id } = await ctx.params;
    assertOwner(await ownsTask(auth, id), '任务');
    const ok = await retryTask(id, auth.org.id);
    if (!ok) throw new ApiError(409, '当前状态不支持重试');
    await audit(
      { orgId: auth.org.id, actorId: auth.user.id, ip: auth.ip },
      'task.retry',
      { type: 'task', id },
    );
    return json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
