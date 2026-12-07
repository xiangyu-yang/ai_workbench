import type { DB } from '@/server/db/client';
import { messages } from '@/server/db/schema';
import { inArray } from 'drizzle-orm';

/**
 * 进程重启后，上一次运行中停留在「生成中」的消息不会再有人推进：线程会一直显示「生成中」，
 * 也无法删除（thread_busy），直到用户手动强制结束。启动时统一标记为失败并写明原因。
 * 「等待审批」的消息不处理——审批记录还在，仍可继续。
 */
export async function recoverInterruptedMessages(db: DB): Promise<void> {
  const rows = await db
    .update(messages)
    .set({ status: 'error', error: '服务重启导致回答中断，请重新发送' })
    .where(inArray(messages.status, ['streaming']))
    .returning({ id: messages.id });
  if (rows.length) {
    console.warn(`[cuter] 服务重启：已将 ${rows.length} 条停留在「生成中」的消息标记为失败`);
  }
}
