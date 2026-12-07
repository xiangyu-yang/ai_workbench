import { and, eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { tasks, threads } from '@/server/db/schema';
import { ApiError } from '@/server/http';
import type { AuthContext } from '@/server/auth/session';

const PRIVILEGED = new Set(['owner', 'admin']);

/** 组织管理员（owner / admin）可以访问组织内的全部资源。 */
export function isPrivileged(role: string): boolean {
  return PRIVILEGED.has(role);
}

/**
 * 资源归属：会话（及其附件、交付物、审批）属于发起会话的用户，任务属于创建者。
 * 会话消息本身按用户隔离，挂在会话下的资源必须用同一口径——只按组织校验的话，
 * 任何成员都能通过「按 id 访问附件 / 交付物 / 审批」绕过隔离。
 */
export async function ownsThread(auth: AuthContext, threadId: string | null): Promise<boolean> {
  if (isPrivileged(auth.role)) return true;
  if (!threadId) return false;
  const db = await getDb();
  const rows = await db
    .select({ userId: threads.userId })
    .from(threads)
    .where(and(eq(threads.id, threadId), eq(threads.orgId, auth.org.id)))
    .limit(1);
  return rows[0]?.userId === auth.user.id;
}

export async function ownsTask(auth: AuthContext, taskId: string | null | undefined): Promise<boolean> {
  if (isPrivileged(auth.role)) return true;
  if (!taskId) return false;
  const db = await getDb();
  const rows = await db
    .select({ createdBy: tasks.createdBy })
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.orgId, auth.org.id)))
    .limit(1);
  return rows[0]?.createdBy === auth.user.id;
}

/** 附件 / 交付物：先看创建者，再看所属任务，最后看所属会话。 */
export async function canAccessOwned(
  auth: AuthContext,
  owner: { createdBy?: string | null; threadId?: string | null; taskId?: string | null },
): Promise<boolean> {
  if (isPrivileged(auth.role)) return true;
  if (owner.createdBy && owner.createdBy === auth.user.id) return true;
  if (owner.taskId && (await ownsTask(auth, owner.taskId))) return true;
  if (owner.threadId && (await ownsThread(auth, owner.threadId))) return true;
  return false;
}

export function assertOwner(ok: boolean, what = '资源'): void {
  if (!ok) throw new ApiError(403, `无权访问该${what}`, 'forbidden');
}
