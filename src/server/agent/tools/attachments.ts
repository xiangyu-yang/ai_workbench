import { and, desc, eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { attachments } from '@/server/db/schema';
import { extractText } from '@/server/rag/extract';
import { getObject } from '@/server/storage';
import type { RuntimeTool, ToolContext } from './types';

const READ_LIMIT = 12_000;
const CACHE_TTL = 10 * 60_000;
const textCache = new Map<string, { text: string; expiresAt: number }>();

async function rowsForThread(ctx: ToolContext, id?: string) {
  if (!ctx.threadId) return [];
  const db = await getDb();
  return db
    .select()
    .from(attachments)
    .where(
      id
        ? and(
            eq(attachments.orgId, ctx.orgId),
            eq(attachments.threadId, ctx.threadId),
            eq(attachments.id, id),
          )
        : and(eq(attachments.orgId, ctx.orgId), eq(attachments.threadId, ctx.threadId)),
    )
    .orderBy(desc(attachments.createdAt))
    .limit(id ? 1 : 20);
}

async function fullText(id: string, path: string, mime: string, name: string): Promise<string> {
  const hit = textCache.get(id);
  if (hit && hit.expiresAt > Date.now()) return hit.text;
  const buffer = await getObject(path);
  const text = await extractText({ buffer, mime, name });
  if (textCache.size > 30) textCache.clear();
  textCache.set(id, { text, expiresAt: Date.now() + CACHE_TTL });
  return text;
}

function safeInt(value: unknown, fallback: number): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

export function buildAttachmentTools(): RuntimeTool[] {
  return [
    {
      name: 'attachment_list',
      title: '附件目录',
      description:
        '列出当前会话中的附件及其 ID、字符数。长文档先调用此工具，再用 attachment_read 分段读取。',
      readonly: true,
      parameters: { type: 'object', properties: {} },
      async execute(_args, ctx) {
        const rows = await rowsForThread(ctx);
        const files = rows.filter((row) => row.kind === 'file');
        if (!files.length) return { content: '当前会话没有可读取的文件附件。' };
        return {
          content: files
            .map(
              (row) =>
                `- id=${row.id}；名称=${row.name}；MIME=${row.mime}；大小=${row.size} 字节`,
            )
            .join('\n'),
          summary: `${files.length} 个附件`,
        };
      },
    },
    {
      name: 'attachment_read',
      title: '分段读取附件',
      description:
        '按字符范围读取当前会话附件全文。长转写不要要求用户分段；从这里每次读 8k-12k 字符，直到读完。',
      readonly: true,
      parameters: {
        type: 'object',
        properties: {
          attachment_id: { type: 'string', description: 'attachment_list 返回的附件 ID' },
          offset: { type: 'integer', description: '起始字符位置，从 0 开始' },
          limit: { type: 'integer', description: '本次读取字符数，建议 8000-12000，最大 12000' },
        },
        required: ['attachment_id'],
      },
      async execute(args, ctx) {
        const id = String(args.attachment_id || '');
        const rows = await rowsForThread(ctx, id);
        const row = rows[0];
        if (!row || row.kind !== 'file') return { content: '附件不存在或不是文本文件', isError: true };
        try {
          const text = await fullText(row.id, row.path, row.mime, row.name);
          const offset = Math.max(0, safeInt(args.offset, 0));
          const limit = Math.min(READ_LIMIT, Math.max(1_000, safeInt(args.limit, READ_LIMIT)));
          const end = Math.min(text.length, offset + limit);
          const body = text.slice(offset, end);
          return {
            content:
              `[附件 ${row.name}；ID=${row.id}；总字符=${text.length}；本次范围=${offset}-${end}]` +
              `\n\n${body}` +
              (end < text.length
                ? `\n\n[还有 ${text.length - end} 字符；下一次 offset=${end}]`
                : '\n\n[已到文件末尾]'),
            summary: `${row.name} ${offset}-${end}/${text.length}`,
          };
        } catch (error) {
          return { content: `附件读取失败：${(error as Error).message}`, isError: true };
        }
      },
    },
    {
      name: 'attachment_search',
      title: '检索附件',
      description:
        '在当前会话附件全文中检索关键词，返回命中位置和上下文；适合跨全文查找行动项、负责人、截止时间。',
      readonly: true,
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词，如 行动项、负责人、截止、决定' },
          attachment_id: { type: 'string', description: '可选：只搜索某个附件' },
        },
        required: ['query'],
      },
      async execute(args, ctx) {
        const query = String(args.query || '').trim();
        if (!query) return { content: '检索关键词为空', isError: true };
        const rows = await rowsForThread(
          ctx,
          args.attachment_id ? String(args.attachment_id) : undefined,
        );
        const files = rows.filter((row) => row.kind === 'file');
        if (!files.length) return { content: '当前会话没有可检索的文本附件。' };
        const hits: string[] = [];
        for (const row of files) {
          try {
            const text = await fullText(row.id, row.path, row.mime, row.name);
            let from = 0;
            while (hits.length < 8) {
              const index = text.indexOf(query, from);
              if (index < 0) break;
              hits.push(
                `[${row.name}｜位置 ${index}]\n${text.slice(Math.max(0, index - 180), Math.min(text.length, index + query.length + 220))}`,
              );
              from = index + query.length;
            }
          } catch {
            /* skip unreadable */
          }
        }
        return hits.length
          ? { content: hits.join('\n\n---\n\n'), summary: `命中 ${hits.length} 处` }
          : { content: `未找到“${query}”的匹配内容。` };
      },
    },
  ];
}

/** 测试或后台清理使用。 */
export function clearAttachmentTextCache(): void {
  textCache.clear();
}
