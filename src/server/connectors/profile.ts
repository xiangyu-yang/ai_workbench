import { asc, eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { connectors } from '@/server/db/schema';

/** 用户视角的连接器档案：是什么、是否已连接、要我填什么。不含传输方式 / 命令 / 地址。 */
export function connectorFilled(row: Pick<typeof connectors.$inferSelect, 'userFields' | 'envEnc' | 'headersEnc' | 'enabled'>) {
  const allFilled = (row.userFields || []).every((f) => (f.target === 'env' ? !!row.envEnc?.[f.name] : !!row.headersEnc?.[f.name]));
  return row.enabled && allFilled;
}

export async function listConnectorProfiles(orgId: string) {
  const db = await getDb();
  const rows = await db.select().from(connectors).where(eq(connectors.orgId, orgId)).orderBy(asc(connectors.createdAt));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    enabled: row.enabled,
    status: row.status,
    lastError: row.lastError,
    toolCount: row.toolCount,
    source: row.source,
    connected: connectorFilled(row),
    userFields: (row.userFields || []).map((f) => ({
      key: f.key,
      label: f.label,
      secret: f.secret,
      required: f.required,
      placeholder: f.placeholder || '',
      filled: f.target === 'env' ? !!row.envEnc?.[f.name] : !!row.headersEnc?.[f.name],
    })),
  }));
}
